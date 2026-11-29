import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";
import { simpleParser } from "mailparser";

import Photographer from "../models/Photographer.js";
import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import PaymentRequest from "../models/PaymentRequest.js";
import Transaction from "../models/Transaction.js";
import paymentRoutes from "../routes/payments.js";
import inboundRoutes from "../routes/inbound.js";
import downloadRoutes from "../routes/downloads.js";
import { verifyDkim } from "../services/dkimVerifier.js";
import { extractAndParseBankEmail } from "../services/emailParser.js";

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GENUINE_EML_PATH = path.join(__dirname, "..", "fixtures", "slice-sample.eml");

const nextRrn = () => "767730" + crypto.randomInt(100000, 999999);

const buildSliceCreditRaw = ({ to, amount, rrn, date = new Date(), accountLast4 = "2345" }) =>
  Buffer.from(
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
      "29-Nov-26",
      "From:",
      "GUEST PAYER",
      "RRN:",
      rrn,
    ].join("\r\n"),
    "utf8"
  );

describe("End-to-End Payment-to-Photo-Unlock Flow (₹10 + Genuine DKIM)", () => {
  let server;
  let baseUrl;
  let photographer;
  let event;
  let photo;
  let inboxEmail;
  let prevSecret;
  let prevDkimMode;
  const testSecret = "unlock-flow-secret-" + crypto.randomBytes(8).toString("hex");

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();
    await Transaction.init();

    prevSecret = process.env.INBOUND_EMAIL_SECRET;
    prevDkimMode = process.env.DKIM_MODE;
    process.env.INBOUND_EMAIL_SECRET = testSecret;
    process.env.DKIM_MODE = "off";

    const alias = "unlock_" + crypto.randomBytes(4).toString("hex");
    photographer = await Photographer.create({
      name: "Unlock Studio",
      upiId: "unlock@slice",
      inboxAlias: alias,
      inboxEmail: `${alias}@ronitsinha.site`,
      bankDomains: ["slice.bank.in"],
      accountLast4: "2345",
    });
    inboxEmail = photographer.inboxEmail;

    event = await Event.create({
      photographerId: photographer._id,
      name: "₹10 Portrait Event",
      pricePerPhoto: 10,
    });

    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/unlock-orig.jpg",
      watermarkedUrl: "https://example.com/unlock-wm.jpg",
    });

    const app = express();
    app.use(express.json({ limit: "5mb" }));
    app.use("/api/payments", paymentRoutes);
    app.use("/api/inbound-email", inboundRoutes);
    app.use("/api/downloads", downloadRoutes);

    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (prevSecret === undefined) delete process.env.INBOUND_EMAIL_SECRET;
    else process.env.INBOUND_EMAIL_SECRET = prevSecret;
    if (prevDkimMode === undefined) delete process.env.DKIM_MODE;
    else process.env.DKIM_MODE = prevDkimMode;

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (photographer?._id) {
      await Transaction.deleteMany({ photographerId: photographer._id });
      await PaymentRequest.deleteMany({ photographerId: photographer._id });
      await Photo.deleteMany({ eventId: event._id });
      await Event.deleteMany({ _id: event._id });
      await Photographer.deleteMany({ _id: photographer._id });
    }
    await mongoose.disconnect();
  });

  it("1. Genuine Slice .eml passes dkimVerify() and parses amount, RRN, and accountLast4", async () => {
    const rawBytes = fs.readFileSync(GENUINE_EML_PATH);
    const dkim = await verifyDkim(rawBytes, ["slice.bank.in"]);
    assert.equal(dkim.ok, true, `Expected genuine Slice DKIM pass, got: ${dkim.reason}`);
    assert.equal(dkim.domain, "slice.bank.in");

    const parsedMail = await simpleParser(rawBytes);
    const extracted = extractAndParseBankEmail(parsedMail);
    assert.equal(extracted.isCredit, true);
    assert.equal(extracted.amount, 2);
    assert.equal(extracted.rrn, "767730334793");
    assert.equal(extracted.accountLast4, "2345");
  });

  it("2. ₹10 payment request gets unique paise, polls pending -> paid, and unlocks download URLs", async () => {
    const guestId = "guest-unlock-10";
    const payRes = await fetch(`${baseUrl}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventId: event._id.toString(),
        guestId,
        photoIds: [photo._id.toString()],
      }),
    });
    assert.equal(payRes.status, 201);
    const created = await payRes.json();
    assert.ok(created.amount > 10 && created.amount < 11, `Expected 10.xx amount, got ${created.amount}`);
    assert.equal(created.status, "pending");

    // Status poll before payment -> pending, download blocked (402)
    const statusPending = await fetch(`${baseUrl}/api/payments/${created.paymentRequestId}/status`);
    assert.equal(statusPending.status, 200);
    assert.equal((await statusPending.json()).status, "pending");

    const lockedDl = await fetch(
      `${baseUrl}/api/downloads/${created.paymentRequestId}?guestId=${guestId}`
    );
    assert.equal(lockedDl.status, 402);

    // Bank credit email arrives via inbound endpoint
    const rrn = nextRrn();
    const rawCredit = buildSliceCreditRaw({
      to: inboxEmail,
      amount: created.amount,
      rrn,
      date: new Date(),
    });
    const inboundRes = await fetch(`${baseUrl}/api/inbound-email`, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "x-worker-secret": testSecret,
        "x-email-to": inboxEmail,
      },
      body: rawCredit,
    });
    assert.equal(inboundRes.status, 200);
    const inboundJson = await inboundRes.json();
    assert.equal(inboundJson.result, "matched");
    assert.equal(inboundJson.paymentRequestId, created.paymentRequestId);

    // Status poll now returns paid
    const statusPaid = await fetch(`${baseUrl}/api/payments/${created.paymentRequestId}/status`);
    assert.equal(statusPaid.status, 200);
    assert.equal((await statusPaid.json()).status, "paid");

    // Correct guest unlocks photo original URL; wrong guest is blocked (403)
    const unlocked = await fetch(
      `${baseUrl}/api/downloads/${created.paymentRequestId}?guestId=${guestId}`
    );
    assert.equal(unlocked.status, 200);
    const dlJson = await unlocked.json();
    assert.equal(dlJson.status, "paid");
    assert.equal(dlJson.count, 1);
    assert.equal(dlJson.photos[0].url, "https://example.com/unlock-orig.jpg");

    const wrongGuest = await fetch(
      `${baseUrl}/api/downloads/${created.paymentRequestId}?guestId=wrong-guest`
    );
    assert.equal(wrongGuest.status, 403);

    // Duplicate UTR replay rejected cleanly
    const dupRes = await fetch(`${baseUrl}/api/inbound-email`, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "x-worker-secret": testSecret,
        "x-email-to": inboxEmail,
      },
      body: rawCredit,
    });
    assert.equal(dupRes.status, 200);
    assert.deepEqual(await dupRes.json(), { result: "rejected", reason: "duplicate utr" });

    // Debit email rejected cleanly
    const rawDebit = Buffer.from(
      [
        "From: noreply@slice.bank.in",
        `To: ${inboxEmail}`,
        `Subject: Paid ₹${created.amount.toFixed(2)}`,
        `Date: ${new Date().toUTCString()}`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        `You have paid ₹${created.amount.toFixed(2)} via UPI from your slice bank account xx2345. RRN: ${nextRrn()}`,
      ].join("\r\n"),
      "utf8"
    );
    const debitRes = await fetch(`${baseUrl}/api/inbound-email`, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "x-worker-secret": testSecret,
        "x-email-to": inboxEmail,
      },
      body: rawDebit,
    });
    assert.equal(debitRes.status, 200);
    assert.deepEqual(await debitRes.json(), { result: "rejected", reason: "not a credit email" });
  });

  it("3. Email delayed in transit still marks pending request paid if bank mail.date <= expiresAt, while expired/late_paid stay locked", async () => {
    const guestA = "guest-delayed-pending";
    const resA = await fetch(`${baseUrl}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventId: event._id.toString(),
        guestId: guestA,
        photoIds: [photo._id.toString()],
      }),
    });
    const reqA = await resA.json();

    // Move createdAt + expiresAt slightly into the past while status is still pending (email queued in transit)
    const pastExpiresAt = new Date(Date.now() - 15_000);
    const pastCreatedAt = new Date(pastExpiresAt.getTime() - 300_000);
    await PaymentRequest.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(reqA.paymentRequestId) },
      { $set: { createdAt: pastCreatedAt, expiresAt: pastExpiresAt } }
    );

    const bankTimestampBeforeExpiry = new Date(pastExpiresAt.getTime() - 10_000);
    const inboundA = await fetch(`${baseUrl}/api/inbound-email`, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "x-worker-secret": testSecret,
        "x-email-to": inboxEmail,
      },
      body: buildSliceCreditRaw({
        to: inboxEmail,
        amount: reqA.amount,
        rrn: nextRrn(),
        date: bankTimestampBeforeExpiry,
      }),
    });
    assert.equal((await inboundA.json()).result, "matched");

    const dlA = await fetch(`${baseUrl}/api/downloads/${reqA.paymentRequestId}?guestId=${guestA}`);
    assert.equal(dlA.status, 200);

    // Now test late_paid when payment occurred AFTER expiresAt
    const guestB = "guest-late-paid";
    const resB = await fetch(`${baseUrl}/api/payments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eventId: event._id.toString(),
        guestId: guestB,
        photoIds: [photo._id.toString()],
      }),
    });
    const reqB = await resB.json();
    const expiredBAt = new Date(Date.now() - 20_000);
    await PaymentRequest.updateOne(
      { _id: reqB.paymentRequestId },
      { $set: { expiresAt: expiredBAt } }
    );

    const statusExpiredB = await fetch(`${baseUrl}/api/payments/${reqB.paymentRequestId}/status`);
    assert.equal((await statusExpiredB.json()).status, "expired");

    const inboundLateB = await fetch(`${baseUrl}/api/inbound-email`, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "x-worker-secret": testSecret,
        "x-email-to": inboxEmail,
      },
      body: buildSliceCreditRaw({
        to: inboxEmail,
        amount: reqB.amount,
        rrn: nextRrn(),
        date: new Date(),
      }),
    });
    assert.equal((await inboundLateB.json()).result, "late");

    const statusLateB = await fetch(`${baseUrl}/api/payments/${reqB.paymentRequestId}/status`);
    assert.equal((await statusLateB.json()).status, "late_paid");

    const dlB = await fetch(`${baseUrl}/api/downloads/${reqB.paymentRequestId}?guestId=${guestB}`);
    assert.equal(dlB.status, 402);
  });
});
