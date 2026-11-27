import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import dotenv from "dotenv";
import crypto from "node:crypto";

import Photographer from "../models/Photographer.js";
import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import PaymentRequest from "../models/PaymentRequest.js";
import Transaction from "../models/Transaction.js";
import {
  createPaymentRequest,
  getPaymentStatus,
} from "../controllers/paymentController.js";
import { handleInboundEmail } from "../controllers/inboundController.js";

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

const buildRawBankEmail = ({ from, to, subject, body, date }) =>
  [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${date.toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
  ].join("\r\n");

describe("Payment Expiry Verification (Part 3)", () => {
  let photographer;
  let event;
  let photo;
  let inboxEmail;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();

    const alias = "exptest_" + crypto.randomBytes(4).toString("hex");
    photographer = await Photographer.create({
      name: "Expiry Studio",
      upiId: "expirystudio@okhdfc",
      inboxAlias: alias,
      bankDomains: ["hdfcbank.net"],
    });
    inboxEmail = `${alias}@${process.env.INBOX_DOMAIN || "example.com"}`;

    event = await Event.create({
      photographerId: photographer._id,
      name: "Expiry Event",
      pricePerPhoto: 300,
    });

    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/orig.jpg",
      watermarkedUrl: "https://example.com/wm.jpg",
    });
  });

  after(async () => {
    if (photographer?._id) {
      await Transaction.deleteMany({ photographerId: photographer._id });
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

  it("Case 1 & 2: New payment expires 300,000 ms after creation and remains pending before expiry", async () => {
    const beforeMs = Date.now();
    const createRes = mockRes();
    await createPaymentRequest(
      {
        body: {
          eventId: event._id.toString(),
          guestId: "guest-exp-1",
          photoIds: [photo._id.toString()],
        },
      },
      createRes
    );
    const afterMs = Date.now();

    assert.equal(createRes.statusCode, 201);
    assert.equal(createRes.body.status, "pending");

    const expiresMs = new Date(createRes.body.expiresAt).getTime();
    const FIVE_MIN = 300_000;
    assert.ok(
      expiresMs >= beforeMs + FIVE_MIN && expiresMs <= afterMs + FIVE_MIN,
      `Expected expiresAt = creation + 300,000ms, got diff=${expiresMs - beforeMs}`
    );

    // Case 2: Check status immediately -> still pending
    const statusRes = mockRes();
    await getPaymentStatus({ params: { id: createRes.body.paymentRequestId.toString() } }, statusRes);
    assert.equal(statusRes.statusCode, 200);
    assert.equal(statusRes.body.status, "pending");
    assert.equal(new Date(statusRes.body.expiresAt).getTime(), expiresMs);
  });

  it("Case 3 & 5: Payment becomes expired when expiresAt is reached and server restart does not extend expiry", async () => {
    const createRes = mockRes();
    await createPaymentRequest(
      {
        body: {
          eventId: event._id.toString(),
          guestId: "guest-exp-3",
          photoIds: [photo._id.toString()],
        },
      },
      createRes
    );
    assert.equal(createRes.statusCode, 201);
    const id = createRes.body.paymentRequestId.toString();
    const originalExpiresAt = new Date(createRes.body.expiresAt).getTime();

    // Simulate server restart (disconnect + reconnect Mongoose)
    await mongoose.disconnect();
    await mongoose.connect(process.env.MONGO_URI);

    const statusBeforeExpiry = mockRes();
    await getPaymentStatus({ params: { id } }, statusBeforeExpiry);
    assert.equal(statusBeforeExpiry.body.status, "pending");
    assert.equal(new Date(statusBeforeExpiry.body.expiresAt).getTime(), originalExpiresAt);

    // Move expiresAt to current instant (reached) to verify Case 3
    await PaymentRequest.updateOne(
      { _id: id },
      { $set: { expiresAt: new Date(Date.now() - 1) } }
    );

    const statusAfterExpiry = mockRes();
    await getPaymentStatus({ params: { id } }, statusAfterExpiry);
    assert.equal(statusAfterExpiry.statusCode, 200);
    assert.equal(statusAfterExpiry.body.status, "expired");

    const persisted = await PaymentRequest.findById(id).lean();
    assert.equal(persisted.status, "expired");
  });

  it("Case 7 & 8: Expired request is not marked paid by normal match, and late_paid still works", async () => {
    const createRes = mockRes();
    await createPaymentRequest(
      {
        body: {
          eventId: event._id.toString(),
          guestId: "guest-exp-7",
          photoIds: [photo._id.toString()],
        },
      },
      createRes
    );
    assert.equal(createRes.statusCode, 201);
    const id = createRes.body.paymentRequestId.toString();
    const amount = createRes.body.amount;

    // Expire the request (Case 7)
    const expiredAt = new Date(Date.now() - 10_000);
    await PaymentRequest.updateOne(
      { _id: id },
      { $set: { status: "expired", expiresAt: expiredAt } }
    );

    // Case 7a: Even if an email has a date BEFORE expiresAt, an already-expired request must NOT become paid
    const earlyUtr = "UTR" + crypto.randomBytes(5).toString("hex").toUpperCase();
    const onTimeEmailRaw = buildRawBankEmail({
      from: "alerts@hdfcbank.net",
      to: inboxEmail,
      subject: "Credit Alert",
      date: new Date(expiredAt.getTime() - 2000),
      body: `Rs.${amount.toFixed(2)} credited to your a/c. UTR ${earlyUtr}`,
    });

    const resEarly = mockRes();
    const prevDkim = process.env.DKIM_MODE;
    process.env.DKIM_MODE = "off";
    try {
      await handleInboundEmail({ body: { to: inboxEmail, raw: onTimeEmailRaw } }, resEarly);
      assert.notEqual(resEarly.body.result, "matched");

      const stillExpired = await PaymentRequest.findById(id).lean();
      assert.equal(stillExpired.status, "expired");

      // Case 8: Email arriving after expiresAt transitions expired request to late_paid
      const lateUtr = "UTR" + crypto.randomBytes(5).toString("hex").toUpperCase();
      const lateEmailRaw = buildRawBankEmail({
        from: "alerts@hdfcbank.net",
        to: inboxEmail,
        subject: "Credit Alert",
        date: new Date(expiredAt.getTime() + 5000),
        body: `Rs.${amount.toFixed(2)} credited to your a/c. UTR ${lateUtr}`,
      });

      const resLate = mockRes();
      await handleInboundEmail({ body: { to: inboxEmail, raw: lateEmailRaw } }, resLate);
      assert.equal(resLate.body.result, "late");
      assert.equal(resLate.body.paymentRequestId.toString(), id);

      const lateDoc = await PaymentRequest.findById(id).lean();
      assert.equal(lateDoc.status, "late_paid");
      assert.equal(lateDoc.utr, lateUtr);
    } finally {
      process.env.DKIM_MODE = prevDkim;
    }
  });
});
