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
import { handleInboundEmail } from "../controllers/inboundController.js";
import {
  createPaymentRequest,
  getPaymentStatus,
} from "../controllers/paymentController.js";
import { getUnlockedPhotos } from "../controllers/downloadController.js";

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

// SYNTHETIC SLICE EMAIL FIXTURE BUILDER (does not prove real Slice DKIM compatibility)
const buildSyntheticSliceEmail = ({
  from = "noreply@slice.bank.in",
  to,
  amount,
  rrn,
  accountLast4 = "2345",
  date = new Date(),
}) =>
  [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: Received ₹${amount.toFixed(2)} in your slice account`,
    `Date: ${date.toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    `You have received ₹${amount.toFixed(2)} via UPI in your slice bank account xx${accountLast4}. Avl. Bal. ₹5000.00`,
    "Transaction date:",
    "27-Nov-26",
    "From:",
    "NAINA DEVI",
    "RRN:",
    rrn,
  ].join("\r\n");

const nextRrn = () => "767730" + crypto.randomInt(100000, 999999);

describe("Automatic Payment Matching — 12 Test Cases (Synthetic Slice Fixtures)", () => {
  let photographerA;
  let photographerB;
  let eventA;
  let eventB;
  let photoA;
  let photoB;
  let inboxA;
  let inboxB;
  let prevDkimMode;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();
    await Transaction.init();

    prevDkimMode = process.env.DKIM_MODE;
    process.env.DKIM_MODE = "off";

    const domain = process.env.INBOX_DOMAIN || "example.com";
    const aliasA = "match_a_" + crypto.randomBytes(4).toString("hex");
    const aliasB = "match_b_" + crypto.randomBytes(4).toString("hex");

    photographerA = await Photographer.create({
      name: "Studio A",
      upiId: "studioa@slice",
      inboxAlias: aliasA,
      bankDomains: ["slice.bank.in"],
      accountLast4: "2345",
    });
    inboxA = `${aliasA}@${domain}`;

    photographerB = await Photographer.create({
      name: "Studio B",
      upiId: "studiob@slice",
      inboxAlias: aliasB,
      bankDomains: ["slice.bank.in"],
      accountLast4: "6789",
    });
    inboxB = `${aliasB}@${domain}`;

    eventA = await Event.create({
      photographerId: photographerA._id,
      name: "Event A",
      pricePerPhoto: 100,
    });
    eventB = await Event.create({
      photographerId: photographerB._id,
      name: "Event B",
      pricePerPhoto: 100,
    });

    photoA = await Photo.create({
      eventId: eventA._id,
      url: "https://example.com/a-orig.jpg",
      watermarkedUrl: "https://example.com/a-wm.jpg",
    });
    photoB = await Photo.create({
      eventId: eventB._id,
      url: "https://example.com/b-orig.jpg",
      watermarkedUrl: "https://example.com/b-wm.jpg",
    });
  });

  after(async () => {
    process.env.DKIM_MODE = prevDkimMode;
    const ids = [photographerA?._id, photographerB?._id].filter(Boolean);
    if (ids.length) {
      await Transaction.deleteMany({ photographerId: { $in: ids } });
      await PaymentRequest.deleteMany({ photographerId: { $in: ids } });
      await Photo.deleteMany({ eventId: { $in: [eventA._id, eventB._id] } });
      await Event.deleteMany({ _id: { $in: [eventA._id, eventB._id] } });
      await Photographer.deleteMany({ _id: { $in: ids } });
    }
    await mongoose.disconnect();
  });

  const makeReq = async (eventId, photoId, guestId) => {
    const res = mockRes();
    await createPaymentRequest(
      { body: { eventId: eventId.toString(), guestId, photoIds: [photoId.toString()] } },
      res
    );
    assert.equal(res.statusCode, 201);
    return res.body;
  };

  it("Case 1 & 6 & 12: Exact amount & photographer matches on-time -> paid, unlocks download, 5-min expiry unchanged", async () => {
    const created = await makeReq(eventA._id, photoA._id, "guest-1");
    const FIVE_MIN = 300_000;
    const doc = await PaymentRequest.findById(created.paymentRequestId).lean();
    const expiryDelta = doc.expiresAt.getTime() - doc.createdAt.getTime();
    assert.ok(Math.abs(expiryDelta - FIVE_MIN) < 2000, `Expected 5-min expiry, got ${expiryDelta}`);

    const rrn = nextRrn();
    const raw = buildSyntheticSliceEmail({
      to: inboxA,
      amount: created.amount,
      rrn,
      accountLast4: "2345",
      date: new Date(),
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw } }, res);
    assert.equal(res.body.result, "matched");
    assert.equal(res.body.paymentRequestId.toString(), created.paymentRequestId.toString());

    const updated = await PaymentRequest.findById(created.paymentRequestId).lean();
    assert.equal(updated.status, "paid");
    assert.equal(updated.utr, rrn);

    const dlRes = mockRes();
    await getUnlockedPhotos(
      { params: { paymentRequestId: created.paymentRequestId.toString() }, query: { guestId: "guest-1" } },
      dlRes
    );
    assert.equal(dlRes.statusCode, 200);
    assert.equal(dlRes.body.count, 1);
  });

  it("Case 2: Wrong amount does not match", async () => {
    const created = await makeReq(eventA._id, photoA._id, "guest-2");
    const wrongAmount = Number((created.amount + 0.01).toFixed(2)) === created.amount
      ? created.amount + 1
      : created.amount + 1;

    const raw = buildSyntheticSliceEmail({
      to: inboxA,
      amount: wrongAmount,
      rrn: nextRrn(),
      accountLast4: "2345",
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw } }, res);
    assert.equal(res.body.result, "no_match");

    const doc = await PaymentRequest.findById(created.paymentRequestId).lean();
    assert.equal(doc.status, "pending");
  });

  it("Case 3: Wrong photographer does not match even with exact same amount", async () => {
    const createdA = await makeReq(eventA._id, photoA._id, "guest-3");

    // Email sent to Photographer B's inbox with Photographer A's exact amount
    const raw = buildSyntheticSliceEmail({
      to: inboxB,
      amount: createdA.amount,
      rrn: nextRrn(),
      accountLast4: "6789",
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxB, raw } }, res);
    assert.equal(res.body.result, "no_match");

    const docA = await PaymentRequest.findById(createdA.paymentRequestId).lean();
    assert.equal(docA.status, "pending");
  });

  it("Case 4: Wrong accountLast4 does not match when both values are available", async () => {
    const created = await makeReq(eventA._id, photoA._id, "guest-4");
    const raw = buildSyntheticSliceEmail({
      to: inboxA,
      amount: created.amount,
      rrn: nextRrn(),
      accountLast4: "9999", // Photographer A expects 2345
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw } }, res);
    assert.equal(res.body.result, "rejected");
    assert.equal(res.body.reason, "account last4 mismatch");

    const doc = await PaymentRequest.findById(created.paymentRequestId).lean();
    assert.equal(doc.status, "pending");
  });

  it("Case 5: Whole-second email timestamp (12:00:00.000) matches payment created at 12:00:00.800, while email 1 min earlier does not", async () => {
    const created = await makeReq(eventA._id, photoA._id, "guest-5");
    // Set createdAt to have .800 milliseconds at an exact whole second boundary
    const baseSecMs = Math.floor(Date.now() / 1000) * 1000;
    const createdAtWithMs = new Date(baseSecMs + 800);
    const expiresAtWithMs = new Date(baseSecMs + 800 + 300_000);

    await PaymentRequest.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(created.paymentRequestId) },
      { $set: { createdAt: createdAtWithMs, expiresAt: expiresAtWithMs } }
    );

    // First send an email 60 seconds BEFORE createdAt (outside 10s skew) -> must NOT match
    const tooEarlyEmail = buildSyntheticSliceEmail({
      to: inboxA,
      amount: created.amount,
      rrn: nextRrn(),
      accountLast4: "2345",
      date: new Date(baseSecMs - 60_000),
    });
    const resEarly = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw: tooEarlyEmail } }, resEarly);
    assert.equal(resEarly.body.result, "no_match");

    // Now send whole-second truncated email date (baseSecMs + 000ms vs createdAt baseSecMs + 800ms) -> MUST match
    const wholeSecondEmail = buildSyntheticSliceEmail({
      to: inboxA,
      amount: created.amount,
      rrn: nextRrn(),
      accountLast4: "2345",
      date: new Date(baseSecMs),
    });
    const resMatched = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw: wholeSecondEmail } }, resMatched);
    assert.equal(resMatched.body.result, "matched");

    const doc = await PaymentRequest.findById(created.paymentRequestId).lean();
    assert.equal(doc.status, "paid");
  });

  it("Case 7 & 11: Payment after expiry becomes late_paid and does NOT unlock photo downloads", async () => {
    const created = await makeReq(eventA._id, photoA._id, "guest-7");
    const pastExpiry = new Date(Date.now() - 10_000);
    const pastCreated = new Date(pastExpiry.getTime() - 300_000);

    await PaymentRequest.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(created.paymentRequestId) },
      { $set: { createdAt: pastCreated, expiresAt: pastExpiry } }
    );

    // Verify status endpoint marks it expired first
    const statusRes = mockRes();
    await getPaymentStatus({ params: { id: created.paymentRequestId.toString() } }, statusRes);
    assert.equal(statusRes.body.status, "expired");

    const raw = buildSyntheticSliceEmail({
      to: inboxA,
      amount: created.amount,
      rrn: nextRrn(),
      accountLast4: "2345",
      date: new Date(),
    });
    const inboundRes = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw } }, inboundRes);
    assert.equal(inboundRes.body.result, "late");
    assert.equal(inboundRes.body.paymentRequestId.toString(), created.paymentRequestId.toString());

    const doc = await PaymentRequest.findById(created.paymentRequestId).lean();
    assert.equal(doc.status, "late_paid");

    // Case 11: Late payment must NOT unlock photo downloads
    const dlRes = mockRes();
    await getUnlockedPhotos(
      { params: { paymentRequestId: created.paymentRequestId.toString() }, query: { guestId: "guest-7" } },
      dlRes
    );
    assert.equal(dlRes.statusCode, 402);
    assert.equal(dlRes.body.status, "late_paid");
  });

  it("Case 8: Very old email and multi-day expired request do not match", async () => {
    const reqOldExpired = await makeReq(eventA._id, photoA._id, "guest-8a");
    const threeDaysAgo = new Date(Date.now() - 72 * 60 * 60 * 1000);

    await PaymentRequest.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(reqOldExpired.paymentRequestId) },
      {
        $set: {
          status: "expired",
          createdAt: new Date(threeDaysAgo.getTime() - 300_000),
          expiresAt: threeDaysAgo,
        },
      }
    );

    // Fresh email arriving today for an expired request from 3 days ago -> must not match
    const freshEmail = buildSyntheticSliceEmail({
      to: inboxA,
      amount: reqOldExpired.amount,
      rrn: nextRrn(),
      accountLast4: "2345",
      date: new Date(),
    });
    const resFresh = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw: freshEmail } }, resFresh);
    assert.equal(resFresh.body.result, "no_match");

    // Very old email (3 days old) arriving today for a request expired 71h ago -> must not match
    const veryOldEmail = buildSyntheticSliceEmail({
      to: inboxA,
      amount: reqOldExpired.amount,
      rrn: nextRrn(),
      accountLast4: "2345",
      date: new Date(threeDaysAgo.getTime() + 60_000),
    });
    const resOldEmail = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw: veryOldEmail } }, resOldEmail);
    assert.equal(resOldEmail.body.result, "no_match");

    const doc = await PaymentRequest.findById(reqOldExpired.paymentRequestId).lean();
    assert.equal(doc.status, "expired");
  });

  it("Case 9 & 10: Duplicate RRN and concurrent webhook calls cannot pay multiple requests", async () => {
    const req1 = await makeReq(eventA._id, photoA._id, "guest-9a");
    const req2 = await makeReq(eventA._id, photoA._id, "guest-9b");
    const sharedRrn = nextRrn();

    const rawForReq1 = buildSyntheticSliceEmail({
      to: inboxA,
      amount: req1.amount,
      rrn: sharedRrn,
      accountLast4: "2345",
      date: new Date(),
    });
    const rawForReq2SameRrn = buildSyntheticSliceEmail({
      to: inboxA,
      amount: req2.amount,
      rrn: sharedRrn,
      accountLast4: "2345",
      date: new Date(),
    });

    // Case 10: Fire concurrent webhook requests simultaneously with the SAME RRN
    const [r1, r2, r3] = await Promise.all([
      (async () => {
        const res = mockRes();
        await handleInboundEmail({ body: { to: inboxA, raw: rawForReq1 } }, res);
        return res.body;
      })(),
      (async () => {
        const res = mockRes();
        await handleInboundEmail({ body: { to: inboxA, raw: rawForReq2SameRrn } }, res);
        return res.body;
      })(),
      (async () => {
        const res = mockRes();
        await handleInboundEmail({ body: { to: inboxA, raw: rawForReq1 } }, res);
        return res.body;
      })(),
    ]);

    const results = [r1, r2, r3];
    const matched = results.filter((r) => r.result === "matched");
    const dupRejected = results.filter(
      (r) => r.result === "rejected" && r.reason === "duplicate utr"
    );

    assert.equal(matched.length, 1, `Expected exactly 1 match, got ${JSON.stringify(results)}`);
    assert.equal(dupRejected.length, 2, `Expected 2 duplicate rejections, got ${JSON.stringify(results)}`);

    // Case 9: Sequential replay of same RRN against remaining pending request is also rejected
    const resSeqDup = mockRes();
    await handleInboundEmail({ body: { to: inboxA, raw: rawForReq2SameRrn } }, resSeqDup);
    assert.equal(resSeqDup.body.result, "rejected");
    assert.equal(resSeqDup.body.reason, "duplicate utr");

    const [doc1, doc2] = await Promise.all([
      PaymentRequest.findById(req1.paymentRequestId).lean(),
      PaymentRequest.findById(req2.paymentRequestId).lean(),
    ]);
    const paidDocs = [doc1, doc2].filter((d) => d.status === "paid");
    assert.equal(paidDocs.length, 1);
  });
});
