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
import { getPhotographer } from "../controllers/photographerController.js";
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

const buildRawMime = ({ from, to, subject, body, date = new Date() }) =>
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

describe("Gmail Forwarding Confirmation Handling", () => {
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

    const alias = "gfwd_" + crypto.randomBytes(4).toString("hex");
    photographer = await Photographer.create({
      name: "Gmail Forward Studio",
      upiId: "gmailfwd@slice",
      inboxAlias: alias,
      bankDomains: ["slice.bank.in"],
      accountLast4: "2345",
    });
    inboxEmail = `${alias}@${process.env.INBOX_DOMAIN || "ronitsinha.site"}`;

    event = await Event.create({
      photographerId: photographer._id,
      name: "Gmail Forward Event",
      pricePerPhoto: 120,
    });
    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/gf-orig.jpg",
      watermarkedUrl: "https://example.com/gf-wm.jpg",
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

  it("1. Valid Gmail forwarding confirmation extracts code & link, exposes via GET /api/photographers/:id, keeps bankDomains clean, and never creates transactions or marks payments paid", async () => {
    const payRes = mockRes();
    await createPaymentRequest(
      {
        body: {
          eventId: event._id.toString(),
          guestId: "gf-guest-1",
          photoIds: [photo._id.toString()],
        },
      },
      payRes
    );
    assert.equal(payRes.statusCode, 201);

    const confirmationUrl = "https://mail-settings.google.com/mail/vf-%5BANGjdJ%5D-abc123";
    const rawGmail = buildRawMime({
      from: "forwarding-noreply@google.com",
      to: inboxEmail,
      subject: "(#987654321) Gmail Forwarding Confirmation - Receive Mail from studio@gmail.com",
      body: [
        "studio@gmail.com has requested to automatically forward mail to your email address.",
        "Confirmation code: 987654321",
        "To allow studio@gmail.com to automatically forward mail to your address, please click the link below:",
        confirmationUrl,
        // Even if amount/RRN text were injected, Gmail handler must never enter payment matching
        `You have received ₹${payRes.body.amount.toFixed(2)} via UPI RRN: 767730999888`,
      ].join("\n"),
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: rawGmail } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.result, "gmail_confirmation");
    assert.equal(res.body.hasCode, true);
    assert.equal(res.body.hasLink, true);

    // Must NOT add google.com to bankDomains
    const updatedPhotographer = await Photographer.findById(photographer._id).lean();
    assert.deepEqual(updatedPhotographer.bankDomains, ["slice.bank.in"]);
    assert.equal(updatedPhotographer.forwardingConfirmation.code, "987654321");
    assert.equal(updatedPhotographer.forwardingConfirmation.link, confirmationUrl);

    // Must be returned via GET /api/photographers/:id for Setup.jsx
    const getRes = mockRes();
    await getPhotographer({ params: { id: photographer._id.toString() } }, getRes);
    assert.equal(getRes.statusCode, 200);
    assert.equal(getRes.body.forwardingConfirmation.code, "987654321");
    assert.equal(getRes.body.forwardingConfirmation.link, confirmationUrl);

    // Must NOT create any Transaction or modify PaymentRequest
    assert.equal(
      await Transaction.countDocuments({ photographerId: photographer._id }),
      0
    );
    const pr = await PaymentRequest.findById(payRes.body.paymentRequestId).lean();
    assert.equal(pr.status, "pending");
  });

  it("2. Enforces DKIM for Gmail forwarding confirmations when DKIM_MODE=on", async () => {
    const rawUnsigned = buildRawMime({
      from: "forwarding-noreply@google.com",
      to: inboxEmail,
      subject: "Gmail Forwarding Confirmation - Receive Mail from studio@gmail.com",
      body: "Confirmation code: 112233445",
    });

    process.env.DKIM_MODE = "on";
    try {
      const res = mockRes();
      await handleInboundEmail({ body: { to: inboxEmail, raw: rawUnsigned } }, res);
      assert.equal(res.body.result, "rejected");
      assert.match(res.body.reason, /^dkim failed:/);
    } finally {
      process.env.DKIM_MODE = "off";
    }
  });

  it("3. Rejects unrelated Google emails and spoofed confirmation subjects without touching payments", async () => {
    const unrelatedGoogle = buildRawMime({
      from: "no-reply@accounts.google.com",
      to: inboxEmail,
      subject: "Security alert",
      body: "New sign-in detected. Confirmation code: 555666777",
    });
    const res1 = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: unrelatedGoogle } }, res1);
    assert.equal(res1.body.result, "rejected");
    assert.equal(res1.body.reason, "untrusted sender: accounts.google.com");

    const wrongSubjectFromForwarder = buildRawMime({
      from: "forwarding-noreply@google.com",
      to: inboxEmail,
      subject: "Unrelated Google notification",
      body: "Confirmation code: 555666777",
    });
    const res2 = mockRes();
    await handleInboundEmail(
      { body: { to: inboxEmail, raw: wrongSubjectFromForwarder } },
      res2
    );
    assert.equal(res2.body.result, "rejected");
    assert.equal(res2.body.reason, "untrusted sender: google.com");

    const spoofedSubjectFromOtherSender = buildRawMime({
      from: "spoof@evil.com",
      to: inboxEmail,
      subject: "Gmail Forwarding Confirmation - Receive Mail from attacker@evil.com",
      body: "Confirmation code: 555666777",
    });
    const res3 = mockRes();
    await handleInboundEmail(
      { body: { to: inboxEmail, raw: spoofedSubjectFromOtherSender } },
      res3
    );
    assert.equal(res3.body.result, "rejected");
    assert.equal(res3.body.reason, "untrusted sender: evil.com");
  });

  it("4. Ignores non-Google phishing links even inside a Gmail confirmation email", async () => {
    const rawWithBadUrl = buildRawMime({
      from: "forwarding-noreply@google.com",
      to: inboxEmail,
      subject: "Gmail Forwarding Confirmation - Receive Mail from studio@gmail.com",
      body: "Click https://evil-phishing.example.com/steal to verify.",
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: rawWithBadUrl } }, res);
    assert.equal(res.body.result, "rejected");
    assert.equal(res.body.reason, "gmail confirmation details not found");
  });

  it("5. Normal Slice bank credit email continues matching PaymentRequest normally", async () => {
    const payRes = mockRes();
    await createPaymentRequest(
      {
        body: {
          eventId: event._id.toString(),
          guestId: "gf-guest-bank",
          photoIds: [photo._id.toString()],
        },
      },
      payRes
    );
    assert.equal(payRes.statusCode, 201);

    const rrn = "767730" + crypto.randomInt(100000, 999999);
    const sliceEmail = buildRawMime({
      from: "noreply@slice.bank.in",
      to: inboxEmail,
      subject: `Received ₹${payRes.body.amount.toFixed(2)} in your slice account`,
      body: `You have received ₹${payRes.body.amount.toFixed(2)} via UPI in your slice bank account xx2345. Avl. Bal. ₹5000.00\nRRN:\n${rrn}`,
    });

    const res = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: sliceEmail } }, res);
    assert.equal(res.body.result, "matched");
    assert.equal(res.body.paymentRequestId.toString(), payRes.body.paymentRequestId.toString());

    const pr = await PaymentRequest.findById(payRes.body.paymentRequestId).lean();
    assert.equal(pr.status, "paid");
  });
});
