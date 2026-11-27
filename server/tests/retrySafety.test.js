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
import { createPaymentRequest } from "../controllers/paymentController.js";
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

// SYNTHETIC SLICE EMAIL FIXTURE BUILDER
const buildSyntheticSliceEmail = ({
  to,
  amount,
  rrn,
  accountLast4 = "2345",
  date = new Date(),
}) =>
  [
    "From: noreply@slice.bank.in",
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

describe("Part 5.1 — Transaction Retry Safety & Idempotency (Synthetic Slice Fixtures)", () => {
  let photographer;
  let event;
  let photo;
  let inboxEmail;
  let prevDkimMode;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();
    await Transaction.init();

    prevDkimMode = process.env.DKIM_MODE;
    process.env.DKIM_MODE = "off";

    const alias = "retry_" + crypto.randomBytes(4).toString("hex");
    photographer = await Photographer.create({
      name: "Retry Studio",
      upiId: "retrystudio@slice",
      inboxAlias: alias,
      bankDomains: ["slice.bank.in"],
      accountLast4: "2345",
    });
    inboxEmail = `${alias}@${process.env.INBOX_DOMAIN || "example.com"}`;

    event = await Event.create({
      photographerId: photographer._id,
      name: "Retry Event",
      pricePerPhoto: 250,
    });

    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/retry-orig.jpg",
      watermarkedUrl: "https://example.com/retry-wm.jpg",
    });
  });

  after(async () => {
    process.env.DKIM_MODE = prevDkimMode;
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

  const makeReq = async (guestId) => {
    const res = mockRes();
    await createPaymentRequest(
      {
        body: {
          eventId: event._id.toString(),
          guestId,
          photoIds: [photo._id.toString()],
        },
      },
      res
    );
    assert.equal(res.statusCode, 201);
    return res.body;
  };

  it("Case 1, 2, 8 & 9: Normal matching, duplicate matched UTR rejection, 5-min expiry & Part 2 unique amount intact", async () => {
    const req1 = await makeReq("retry-guest-1");
    const req2 = await makeReq("retry-guest-2");

    // Case 9: Part 2 unique amount protection still assigns distinct paise
    assert.notEqual(req1.amount, req2.amount);

    // Case 8: 5-minute expiry still 300,000 ms
    const doc1 = await PaymentRequest.findById(req1.paymentRequestId).lean();
    assert.ok(Math.abs(doc1.expiresAt.getTime() - doc1.createdAt.getTime() - 300_000) < 2000);

    const rrn = nextRrn();
    const raw1 = buildSyntheticSliceEmail({ to: inboxEmail, amount: req1.amount, rrn });

    // Case 1: Normal payment matching
    const res1 = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: raw1 } }, res1);
    assert.equal(res1.statusCode, 200);
    assert.equal(res1.body.result, "matched");
    assert.equal(res1.body.paymentRequestId.toString(), req1.paymentRequestId.toString());

    const tx = await Transaction.findOne({ utr: rrn }).lean();
    assert.equal(tx.result, "matched");

    // Case 2: Duplicate successfully matched UTR
    const resDup = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: raw1 } }, resDup);
    assert.equal(resDup.body.result, "rejected");
    assert.equal(resDup.body.reason, "duplicate utr");

    // Clean up req2
    await PaymentRequest.updateOne({ _id: req2.paymentRequestId }, { $set: { status: "expired" } });
  });

  it("Case 3 & 4: Transient DB failure after Transaction insertion marks tx failed and retry matches successfully", async () => {
    const req = await makeReq("retry-guest-3");
    const rrn = nextRrn();
    const raw = buildSyntheticSliceEmail({ to: inboxEmail, amount: req.amount, rrn });

    const origFindOneAndUpdate = PaymentRequest.findOneAndUpdate.bind(PaymentRequest);
    PaymentRequest.findOneAndUpdate = async () => {
      throw new Error("Simulated transient DB write failure");
    };

    const failRes = mockRes();
    try {
      await handleInboundEmail({ body: { to: inboxEmail, raw } }, failRes);
    } finally {
      PaymentRequest.findOneAndUpdate = origFindOneAndUpdate;
    }

    // Case 3: Transient failure returns 500, Transaction is retained as "failed", request stays pending
    assert.equal(failRes.statusCode, 500);
    assert.match(failRes.body.error, /Simulated transient DB write failure/);

    const failedTx = await Transaction.findOne({ utr: rrn }).lean();
    assert.ok(failedTx, "Transaction record must be preserved");
    assert.equal(failedTx.result, "failed");

    const stillPending = await PaymentRequest.findById(req.paymentRequestId).lean();
    assert.equal(stillPending.status, "pending");

    // Case 4: Retry of the same UTR after transient failure succeeds
    const retryRes = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw } }, retryRes);
    assert.equal(retryRes.statusCode, 200);
    assert.equal(retryRes.body.result, "matched");
    assert.equal(retryRes.body.paymentRequestId.toString(), req.paymentRequestId.toString());

    const matchedTx = await Transaction.findOne({ utr: rrn }).lean();
    assert.equal(matchedTx.result, "matched");
    assert.equal(matchedTx.paymentRequestId.toString(), req.paymentRequestId.toString());

    const paidReq = await PaymentRequest.findById(req.paymentRequestId).lean();
    assert.equal(paidReq.status, "paid");
    assert.equal(paidReq.utr, rrn);
  });

  it("Case 5 & 6: Concurrent retries using same UTR match at most once and never pay two requests", async () => {
    const req1 = await makeReq("retry-guest-5a");
    const req2 = await makeReq("retry-guest-5b");
    const rrn = nextRrn();
    const rawForReq1 = buildSyntheticSliceEmail({ to: inboxEmail, amount: req1.amount, rrn });
    const rawForReq2 = buildSyntheticSliceEmail({ to: inboxEmail, amount: req2.amount, rrn });

    // Force an initial transient failure so Transaction is in "failed" state
    const origFindOneAndUpdate = PaymentRequest.findOneAndUpdate.bind(PaymentRequest);
    PaymentRequest.findOneAndUpdate = async () => {
      throw new Error("Transient failure before concurrent retry");
    };
    try {
      const failRes = mockRes();
      await handleInboundEmail({ body: { to: inboxEmail, raw: rawForReq1 } }, failRes);
      assert.equal(failRes.statusCode, 500);
    } finally {
      PaymentRequest.findOneAndUpdate = origFindOneAndUpdate;
    }

    // Fire 3 concurrent retries simultaneously with the SAME UTR
    const [r1, r2, r3] = await Promise.all([
      (async () => {
        const res = mockRes();
        await handleInboundEmail({ body: { to: inboxEmail, raw: rawForReq1 } }, res);
        return res.body;
      })(),
      (async () => {
        const res = mockRes();
        await handleInboundEmail({ body: { to: inboxEmail, raw: rawForReq1 } }, res);
        return res.body;
      })(),
      (async () => {
        const res = mockRes();
        await handleInboundEmail({ body: { to: inboxEmail, raw: rawForReq2 } }, res);
        return res.body;
      })(),
    ]);

    const outcomes = [r1, r2, r3];
    const matched = outcomes.filter((o) => o.result === "matched");
    const dupes = outcomes.filter((o) => o.result === "rejected" && o.reason === "duplicate utr");

    assert.equal(matched.length, 1, `Expected 1 match across concurrent retries, got ${JSON.stringify(outcomes)}`);
    assert.equal(dupes.length, 2, `Expected 2 duplicate rejections, got ${JSON.stringify(outcomes)}`);

    // Case 6: Replaying same UTR against req2 must never pay a second request
    const replayRes = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: rawForReq2 } }, replayRes);
    assert.equal(replayRes.body.result, "rejected");
    assert.equal(replayRes.body.reason, "duplicate utr");

    const [doc1, doc2] = await Promise.all([
      PaymentRequest.findById(req1.paymentRequestId).lean(),
      PaymentRequest.findById(req2.paymentRequestId).lean(),
    ]);
    assert.equal([doc1, doc2].filter((d) => d.status === "paid").length, 1);
  });

  it("Case 6 (partial-update recovery): If PaymentRequest already saved UTR before Transaction finalize failed, retry reconciles without paying a second request", async () => {
    const req1 = await makeReq("retry-guest-reconcile-1");
    const req2 = await makeReq("retry-guest-reconcile-2");
    const rrn = nextRrn();

    // Simulate PaymentRequest already marked paid with rrn while Transaction stayed "failed"
    await PaymentRequest.updateOne(
      { _id: req1.paymentRequestId },
      { $set: { status: "paid", paidAt: new Date(), utr: rrn } }
    );
    await Transaction.create({
      utr: rrn,
      photographerId: photographer._id,
      amount: req1.amount,
      receivedAt: new Date(),
      result: "failed",
      reason: "transient error finalizing tx",
      rawEmailHash: "abc",
    });

    const raw = buildSyntheticSliceEmail({ to: inboxEmail, amount: req1.amount, rrn });
    const retryRes = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw } }, retryRes);

    assert.equal(retryRes.body.result, "rejected");
    assert.equal(retryRes.body.reason, "duplicate utr");

    const tx = await Transaction.findOne({ utr: rrn }).lean();
    assert.equal(tx.result, "matched");
    assert.equal(tx.paymentRequestId.toString(), req1.paymentRequestId.toString());

    const doc2 = await PaymentRequest.findById(req2.paymentRequestId).lean();
    assert.equal(doc2.status, "pending");
  });

  it("Case 7: Existing late_paid behavior and download lock preserved after retry", async () => {
    const req = await makeReq("retry-guest-late");
    const pastExpiry = new Date(Date.now() - 10_000);
    await PaymentRequest.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(req.paymentRequestId) },
      {
        $set: {
          status: "expired",
          createdAt: new Date(pastExpiry.getTime() - 300_000),
          expiresAt: pastExpiry,
        },
      }
    );

    const rrn = nextRrn();
    const raw = buildSyntheticSliceEmail({ to: inboxEmail, amount: req.amount, rrn });

    const origFindOneAndUpdate = PaymentRequest.findOneAndUpdate.bind(PaymentRequest);
    PaymentRequest.findOneAndUpdate = async () => {
      throw new Error("Transient failure on late match");
    };
    try {
      const failRes = mockRes();
      await handleInboundEmail({ body: { to: inboxEmail, raw } }, failRes);
      assert.equal(failRes.statusCode, 500);
    } finally {
      PaymentRequest.findOneAndUpdate = origFindOneAndUpdate;
    }

    const retryRes = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw } }, retryRes);
    assert.equal(retryRes.statusCode, 200);
    assert.equal(retryRes.body.result, "late");

    const dlRes = mockRes();
    await getUnlockedPhotos(
      { params: { paymentRequestId: req.paymentRequestId.toString() }, query: { guestId: "retry-guest-late" } },
      dlRes
    );
    assert.equal(dlRes.statusCode, 402);
    assert.equal(dlRes.body.status, "late_paid");
  });
});
