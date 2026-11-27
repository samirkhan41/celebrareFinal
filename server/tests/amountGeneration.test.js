import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import dotenv from "dotenv";
import crypto from "node:crypto";

import Photographer from "../models/Photographer.js";
import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import PaymentRequest from "../models/PaymentRequest.js";
import { createPaymentRequest } from "../controllers/paymentController.js";

dotenv.config();

const mockRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (data) => {
    res.body = data;
    return res;
  };
  return res;
};

const callCreatePayment = async ({ eventId, guestId, photoIds }) => {
  const req = { body: { eventId, guestId, photoIds } };
  const res = mockRes();
  await createPaymentRequest(req, res);
  return res;
};

describe("Random Unique Payment Amount Generation (Part 2)", () => {
  let photographer;
  let event;
  let photo;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();

    photographer = await Photographer.create({
      name: "Test Studio",
      upiId: "teststudio@okhdfc",
      inboxAlias: "test_" + crypto.randomBytes(4).toString("hex"),
    });

    event = await Event.create({
      photographerId: photographer._id,
      name: "Test Wedding",
      pricePerPhoto: 500,
    });

    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/orig.jpg",
      watermarkedUrl: "https://example.com/wm.jpg",
    });
  });

  after(async () => {
    if (photographer?._id) {
      await PaymentRequest.deleteMany({ photographerId: photographer._id });
    }
    if (event?._id) {
      await Photo.deleteMany({ eventId: event._id });
      await Event.deleteMany({ _id: event._id });
    }
    if (photographer?._id) {
      await Photographer.deleteMany({ _id: photographer._id });
    }
    await mongoose.disconnect();
  });

  it("Database enforces partial unique index on active pending (photographerId, amount)", async () => {
    const indexes = await PaymentRequest.collection.indexes();
    const idx = indexes.find((i) => i.name === "unique_pending_photographer_amount");
    assert.ok(idx, "Partial unique index unique_pending_photographer_amount must exist");
    assert.equal(idx.unique, true);
    assert.deepEqual(idx.partialFilterExpression, { status: "pending" });

    // Direct duplicate pending insert at same amount must throw E11000
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const doc1 = await PaymentRequest.create({
      photographerId: photographer._id,
      eventId: event._id,
      guestId: "idx-test-1",
      photoIds: [photo._id],
      amount: 123.45,
      expiresAt,
    });

    await assert.rejects(
      () =>
        PaymentRequest.create({
          photographerId: photographer._id,
          eventId: event._id,
          guestId: "idx-test-2",
          photoIds: [photo._id],
          amount: 123.45,
          expiresAt,
        }),
      (err) => err.code === 11000
    );

    await PaymentRequest.deleteOne({ _id: doc1._id });
  });

  it("Case 1, 7 & 8: Single request gets random 1-99 paise, valid UPI link, and 5-minute expiry", async () => {
    const beforeMs = Date.now();
    const res = await callCreatePayment({
      eventId: event._id.toString(),
      guestId: "guest-case-1",
      photoIds: [photo._id.toString()],
    });
    const afterMs = Date.now();

    assert.equal(res.statusCode, 201);
    assert.ok(res.body.paymentRequestId);
    assert.equal(res.body.status, "pending");

    const paise = Math.round(res.body.amount * 100) - 50000;
    assert.ok(paise >= 1 && paise <= 99, `Expected paise in 1..99, got ${paise}`);

    // Case 7: UPI link format
    assert.ok(res.body.upiLink.startsWith("upi://pay?"));
    const parsed = new URL(res.body.upiLink);
    assert.equal(parsed.searchParams.get("pa"), "teststudio@okhdfc");
    assert.equal(parsed.searchParams.get("am"), res.body.amount.toFixed(2));
    assert.equal(parsed.searchParams.get("cu"), "INR");
    assert.ok(parsed.searchParams.get("tn")?.startsWith("REQ"));

    // Case 8: Expiry remains exactly 5 minutes (300,000 ms)
    const expiresMs = new Date(res.body.expiresAt).getTime();
    const fiveMin = 5 * 60 * 1000;
    assert.ok(
      expiresMs >= beforeMs + fiveMin - 50 && expiresMs <= afterMs + fiveMin + 50,
      `Expected ~5 min expiry, delta=${expiresMs - beforeMs}`
    );
  });

  it("Case 2: Multiple sequential pending requests get distinct amounts", async () => {
    const results = [];
    for (let i = 0; i < 10; i++) {
      const res = await callCreatePayment({
        eventId: event._id.toString(),
        guestId: `guest-seq-${i}`,
        photoIds: [photo._id.toString()],
      });
      assert.equal(res.statusCode, 201);
      results.push(res.body.amount);
    }
    const unique = new Set(results);
    assert.equal(unique.size, 10);
  });

  it("Case 3: Multiple simultaneous requests never get duplicate amounts", async () => {
    const concurrentCalls = Array.from({ length: 25 }, (_, i) =>
      callCreatePayment({
        eventId: event._id.toString(),
        guestId: `guest-conc-${i}`,
        photoIds: [photo._id.toString()],
      })
    );

    const responses = await Promise.all(concurrentCalls);
    for (const r of responses) {
      assert.equal(r.statusCode, 201, `Unexpected error: ${JSON.stringify(r.body)}`);
    }

    const amounts = responses.map((r) => r.body.amount);
    assert.equal(new Set(amounts).size, 25);

    const allPending = await PaymentRequest.find({
      photographerId: photographer._id,
      status: "pending",
    }).lean();
    const allAmounts = allPending.map((d) => d.amount);
    assert.equal(new Set(allAmounts).size, allAmounts.length);
  });

  it("Case 4, 5 & 6: All 99 occupied returns clear error; expired and paid requests do not block new requests", async () => {
    // Fill remaining slots up to 99 pending requests for baseAmount 500
    const currentPendingCount = await PaymentRequest.countDocuments({
      photographerId: photographer._id,
      status: "pending",
      amount: { $gte: 500.01, $lte: 500.99 },
    });

    const remaining = 99 - currentPendingCount;
    assert.ok(remaining > 0);

    const fillCalls = Array.from({ length: remaining }, (_, i) =>
      callCreatePayment({
        eventId: event._id.toString(),
        guestId: `guest-fill-${i}`,
        photoIds: [photo._id.toString()],
      })
    );
    const fillResponses = await Promise.all(fillCalls);
    for (const r of fillResponses) {
      assert.equal(r.statusCode, 201);
    }

    // Case 6: 100th request must fail clearly with 409
    const fullRes = await callCreatePayment({
      eventId: event._id.toString(),
      guestId: "guest-overflow",
      photoIds: [photo._id.toString()],
    });
    assert.equal(fullRes.statusCode, 409);
    assert.match(fullRes.body.error, /All 99 payment amount slots/i);

    // Case 4: Expire one pending request (stale expiresAt in past while status is still "pending")
    const targetForExpiry = await PaymentRequest.findOne({
      photographerId: photographer._id,
      status: "pending",
      amount: { $gte: 500.01, $lte: 500.99 },
    });
    await PaymentRequest.updateOne(
      { _id: targetForExpiry._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );

    const afterExpiryRes = await callCreatePayment({
      eventId: event._id.toString(),
      guestId: "guest-after-expiry",
      photoIds: [photo._id.toString()],
    });
    assert.equal(afterExpiryRes.statusCode, 201);
    assert.equal(afterExpiryRes.body.amount, targetForExpiry.amount);

    const expiredDoc = await PaymentRequest.findById(targetForExpiry._id).lean();
    assert.equal(expiredDoc.status, "expired");

    // Case 5: Mark the newly created request as "paid", then verify its slot is reusable
    await PaymentRequest.updateOne(
      { _id: afterExpiryRes.body.paymentRequestId },
      { $set: { status: "paid", paidAt: new Date(), utr: "TESTUTR123456" } }
    );

    const afterPaidRes = await callCreatePayment({
      eventId: event._id.toString(),
      guestId: "guest-after-paid",
      photoIds: [photo._id.toString()],
    });
    assert.equal(afterPaidRes.statusCode, 201);
    assert.equal(afterPaidRes.body.amount, targetForExpiry.amount);
  });
});
