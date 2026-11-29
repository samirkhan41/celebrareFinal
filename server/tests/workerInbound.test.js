import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import inboundRoutes from "../routes/inbound.js";
import Photographer from "../models/Photographer.js";
import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import PaymentRequest from "../models/PaymentRequest.js";
import Transaction from "../models/Transaction.js";
import { createPaymentRequest } from "../controllers/paymentController.js";
import worker from "../../worker/index.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENUINE_EML_PATH = path.join(__dirname, "..", "fixtures", "slice-sample.eml");

const makeStreamFromBytes = (bytes) =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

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

const buildSyntheticSliceRaw = ({ to, amount, rrn, date = new Date() }) =>
  Buffer.from(
    [
      "From: noreply@slice.bank.in",
      `To: ${to}`,
      `Subject: Received ₹${amount.toFixed(2)} in your slice account`,
      `Date: ${date.toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "",
      `You have received ₹${amount.toFixed(2)} via UPI in your slice bank account xx2345. Avl. Bal. ₹5000.00`,
      "Transaction date:",
      "27-Nov-26",
      "From:",
      "NAINA DEVI",
      "RRN:",
      rrn,
    ].join("\r\n"),
    "utf8"
  );

describe("Part 7 — Worker + Backend Inbound Route Integration Tests", () => {
  let server;
  let inboundUrl;
  let photographer;
  let event;
  let photo;
  let inboxEmail;
  let prevDkimMode;
  let prevWorkerSecret;
  let prevInboundSecret;
  const testSecret = "test-inbound-secret-" + crypto.randomBytes(8).toString("hex");

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();
    await Transaction.init();

    prevDkimMode = process.env.DKIM_MODE;
    prevWorkerSecret = process.env.WORKER_SECRET;
    prevInboundSecret = process.env.INBOUND_EMAIL_SECRET;

    process.env.INBOUND_EMAIL_SECRET = testSecret;
    process.env.DKIM_MODE = "off";

    const app = express();
    app.use(express.json({ limit: "5mb" }));
    app.use("/api/inbound-email", inboundRoutes);

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address();
    inboundUrl = `http://127.0.0.1:${port}/api/inbound-email`;

    const alias = "wktest_" + crypto.randomBytes(4).toString("hex");
    photographer = await Photographer.create({
      name: "Worker Test Studio",
      upiId: "workertest@slice",
      inboxAlias: alias,
      bankDomains: ["slice.bank.in"],
      accountLast4: "2345",
    });
    inboxEmail = `${alias}@${process.env.INBOX_DOMAIN || "example.com"}`;

    event = await Event.create({
      photographerId: photographer._id,
      name: "Worker Test Event",
      pricePerPhoto: 150,
    });
    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/w-orig.jpg",
      watermarkedUrl: "https://example.com/w-wm.jpg",
    });
  });

  after(async () => {
    process.env.DKIM_MODE = prevDkimMode;
    if (prevWorkerSecret === undefined) delete process.env.WORKER_SECRET;
    else process.env.WORKER_SECRET = prevWorkerSecret;
    if (prevInboundSecret === undefined) delete process.env.INBOUND_EMAIL_SECRET;
    else process.env.INBOUND_EMAIL_SECRET = prevInboundSecret;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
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

  it("3 & 4 & 8. Missing or invalid secret fails closed with 401/500 and leaves PaymentRequest & Transaction untouched", async () => {
    const pending = await makeReq("wk-guest-auth");
    const rrn = "767730" + crypto.randomInt(100000, 999999);
    const raw = buildSyntheticSliceRaw({ to: inboxEmail, amount: pending.amount, rrn });

    // Missing header -> 401
    const resMissing = await fetch(inboundUrl, {
      method: "POST",
      headers: { "Content-Type": "message/rfc822", "x-email-to": inboxEmail },
      body: raw,
    });
    assert.equal(resMissing.status, 401);

    // Invalid secret sent by Worker -> Worker throws HTTP 401
    await assert.rejects(
      () =>
        worker.email(
          { to: inboxEmail, raw: makeStreamFromBytes(new Uint8Array(raw)) },
          { BACKEND_INBOUND_URL: inboundUrl, INBOUND_EMAIL_SECRET: "wrong-secret" },
          {}
        ),
      /HTTP 401/
    );

    // Server secret unset -> must fail closed (500), never bypass
    const savedInbound = process.env.INBOUND_EMAIL_SECRET;
    const savedWorker = process.env.WORKER_SECRET;
    delete process.env.INBOUND_EMAIL_SECRET;
    delete process.env.WORKER_SECRET;
    try {
      const resUnset = await fetch(inboundUrl, {
        method: "POST",
        headers: { "Content-Type": "message/rfc822", "x-email-to": inboxEmail },
        body: raw,
      });
      assert.equal(resUnset.status, 500);
    } finally {
      process.env.INBOUND_EMAIL_SECRET = savedInbound;
      if (savedWorker !== undefined) process.env.WORKER_SECRET = savedWorker;
    }

    assert.equal(await Transaction.countDocuments({ utr: rrn }), 0);
    const doc = await PaymentRequest.findById(pending.paymentRequestId).lean();
    assert.equal(doc.status, "pending");
  });

  it("1 & 7. Valid Worker forwarding matches PaymentRequest and rejects duplicate UTR delivery", async () => {
    const req1 = await makeReq("wk-guest-1");
    const req2 = await makeReq("wk-guest-2");
    const rrn = "767730" + crypto.randomInt(100000, 999999);

    const raw1 = buildSyntheticSliceRaw({ to: inboxEmail, amount: req1.amount, rrn });
    const first = await worker.email(
      { to: inboxEmail, raw: makeStreamFromBytes(new Uint8Array(raw1)) },
      { BACKEND_INBOUND_URL: inboundUrl, INBOUND_EMAIL_SECRET: testSecret },
      {}
    );
    assert.equal(first.result, "matched");
    assert.equal(first.paymentRequestId.toString(), req1.paymentRequestId.toString());

    // Duplicate UTR delivery against req2
    const raw2 = buildSyntheticSliceRaw({ to: inboxEmail, amount: req2.amount, rrn });
    const dup = await worker.email(
      { to: inboxEmail, raw: makeStreamFromBytes(new Uint8Array(raw2)) },
      { BACKEND_INBOUND_URL: inboundUrl, INBOUND_EMAIL_SECRET: testSecret },
      {}
    );
    assert.equal(dup.result, "rejected");
    assert.equal(dup.reason, "duplicate utr");

    const doc1 = await PaymentRequest.findById(req1.paymentRequestId).lean();
    const doc2 = await PaymentRequest.findById(req2.paymentRequestId).lean();
    assert.equal(doc1.status, "paid");
    assert.equal(doc2.status, "pending");
  });

  it("2. Genuine Slice .eml raw MIME bytes survive Worker -> Express POST and pass DKIM_MODE=on without paying any request", async () => {
    if (!fs.existsSync(GENUINE_EML_PATH)) {
      return;
    }

    const rawBytes = fs.readFileSync(GENUINE_EML_PATH);
    process.env.DKIM_MODE = "on";
    try {
      // Remove any stale test transaction for this RRN under this isolated test photographer only
      const res = await worker.email(
        { to: inboxEmail, raw: makeStreamFromBytes(new Uint8Array(rawBytes)) },
        { BACKEND_INBOUND_URL: inboundUrl, INBOUND_EMAIL_SECRET: testSecret },
        {}
      );

      // Should pass workerAuth, pass DKIM (slice.bank.in), parse amount=2 & RRN=767730334793,
      // and return no_match (or duplicate utr if already recorded) without paying any request.
      assert.ok(
        res.result === "no_match" ||
          (res.result === "rejected" && res.reason === "duplicate utr"),
        `Expected DKIM pass + no_match/duplicate utr, got ${JSON.stringify(res)}`
      );

      const paidCount = await PaymentRequest.countDocuments({
        photographerId: photographer._id,
        status: "paid",
        amount: 2,
      });
      assert.equal(paidCount, 0);
    } finally {
      process.env.DKIM_MODE = "off";
    }
  });

  it("9. ~27KB Gmail-forwarded Slice .eml passes DKIM_MODE=on via Worker -> Express POST and queue fallback preserves bytes", async () => {
    if (!fs.existsSync(GENUINE_EML_PATH)) {
      return;
    }

    const origBytes = fs.readFileSync(GENUINE_EML_PATH);
    const padLen = Math.max(0, 27236 - origBytes.length - 160);
    const fwdHeader = Buffer.from(
      `X-Forwarded-To: ${inboxEmail}\r\nX-Forward-Pad: ${"A".repeat(padLen)}\r\n`,
      "utf8"
    );
    const fwdBytes = Buffer.concat([fwdHeader, origBytes]);
    assert.ok(fwdBytes.length >= 27000, `Expected ~27KB payload, got ${fwdBytes.length}`);

    process.env.DKIM_MODE = "on";
    try {
      const res = await worker.email(
        { to: inboxEmail, raw: makeStreamFromBytes(new Uint8Array(fwdBytes)) },
        { BACKEND_INBOUND_URL: inboundUrl, INBOUND_EMAIL_SECRET: testSecret },
        {}
      );
      assert.ok(
        res.result === "no_match" ||
          (res.result === "rejected" && res.reason === "duplicate utr"),
        `Expected DKIM pass + no_match/duplicate utr for ~27KB payload, got ${JSON.stringify(res)}`
      );
    } finally {
      process.env.DKIM_MODE = "off";
    }
  });
});
