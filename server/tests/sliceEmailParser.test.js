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
import { parseBankEmail, extractAndParseBankEmail } from "../services/emailParser.js";
import { handleInboundEmail } from "../controllers/inboundController.js";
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

// SYNTHETIC FIXTURE BUILDER based on the reference Slice Bank notification format.
// Synthetic tests verify parser/matching logic only; they do not prove real DKIM compatibility.
const buildSyntheticSliceRawMime = ({
  from = "noreply@slice.bank.in",
  to,
  subject = "Received ₹2 in your slice account",
  text,
  html,
  date = new Date(),
}) => {
  if (html && !text) {
    return [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      `Date: ${date.toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/html; charset=utf-8",
      "",
      html,
    ].join("\r\n");
  }
  return [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    `Date: ${date.toUTCString()}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
  ].join("\r\n");
};

describe("Slice Bank Email Parser — Unit Tests (Synthetic Fixtures)", () => {
  it("Parses synthetic Slice UPI credit email in the reference format", () => {
    const syntheticBody = [
      "You have received ₹2 via UPI in your slice bank account xx2345. Avl. Bal. ₹2.00",
      "Transaction date:",
      "27-Nov-26",
      "From:",
      "NAINA DEVI",
      "RRN:",
      "767730334793",
    ].join("\n");

    const parsed = parseBankEmail(syntheticBody);
    assert.equal(parsed.isCredit, true);
    assert.equal(parsed.amount, 2);
    assert.equal(parsed.rrn, "767730334793");
    assert.equal(parsed.utr, "767730334793");
    assert.equal(parsed.accountLast4, "2345");
  });

  it("Extracts decimal transaction amount and ignores Avl. Bal. / Available Balance even if balance appears first", () => {
    const syntheticBody = [
      "Available Balance: ₹9,999.99",
      "You have received Rs. 500.42 via UPI in your slice bank account xx2345. Avl. Bal. ₹10,500.41",
      "RRN: 987654321012",
    ].join("\n");

    const parsed = parseBankEmail(syntheticBody);
    assert.equal(parsed.isCredit, true);
    assert.equal(parsed.amount, 500.42);
    assert.equal(parsed.rrn, "987654321012");
    assert.equal(parsed.accountLast4, "2345");
  });

  it("Supports INR and newlines/spaces between currency and amount", () => {
    const syntheticBody = [
      "You have received",
      "INR   1,250.75",
      "via UPI in your slice bank account xx9876. Avl. Bal. INR 5,000.00",
      "RRN:",
      "112233445566",
    ].join("\n");

    const parsed = parseBankEmail(syntheticBody);
    assert.equal(parsed.isCredit, true);
    assert.equal(parsed.amount, 1250.75);
    assert.equal(parsed.rrn, "112233445566");
    assert.equal(parsed.accountLast4, "9876");
  });

  it("Rejects Slice debit email and generic debit notifications", () => {
    const syntheticDebit1 = [
      "You have paid ₹250.00 via UPI from your slice bank account xx2345. Avl. Bal. ₹1,000.00",
      "RRN: 445566778899",
    ].join("\n");
    assert.equal(parseBankEmail(syntheticDebit1).isCredit, false);

    const syntheticDebit2 = [
      "₹250.00 debited from your slice bank account xx2345.",
      "RRN: 445566778899",
    ].join("\n");
    assert.equal(parseBankEmail(syntheticDebit2).isCredit, false);
  });

  it("Does not trust an email solely because it contains the word 'received'", () => {
    const nonCreditEmail = [
      "We have received your support request regarding ₹500 on account xx2345.",
      "Reference No: 123456789012",
    ].join("\n");
    assert.equal(parseBankEmail(nonCreditEmail).isCredit, false);
  });

  it("Parses synthetic HTML Slice email with encoded rupee symbol, style/script tags, and HTML entities", () => {
    const syntheticHtml = `
      <html>
        <head><style>.amount { color: #123456; }</style></head>
        <body>
          <script>var ignored = 99999999;</script>
          <p>You have received &#8377;&nbsp;301.25 via UPI in your slice bank account xx2345. Avl. Bal. &#x20B9;3,301.25</p>
          <table>
            <tr><td>Transaction date:</td><td>27-Nov-26</td></tr>
            <tr><td>From:</td><td>NAINA DEVI</td></tr>
            <tr><td>RRN:</td><td>767730334793</td></tr>
          </table>
        </body>
      </html>
    `;

    const parsed = extractAndParseBankEmail({ text: "", html: syntheticHtml });
    assert.equal(parsed.isCredit, true);
    assert.equal(parsed.amount, 301.25);
    assert.equal(parsed.rrn, "767730334793");
    assert.equal(parsed.accountLast4, "2345");
  });

  it("Returns null RRN when RRN is missing and avoids false matches from masked account or dates", () => {
    const missingRrnBody = [
      "You have received ₹150.25 via UPI in your slice bank account xx2345. Avl. Bal. ₹1,500.00",
      "Transaction date: 27-Nov-26",
      "From: NAINA DEVI",
    ].join("\n");

    const parsed = parseBankEmail(missingRrnBody);
    assert.equal(parsed.isCredit, true);
    assert.equal(parsed.amount, 150.25);
    assert.equal(parsed.rrn, null);
    assert.equal(parsed.accountLast4, "2345");
  });
});

describe("Slice Bank Inbound Integration Tests (Synthetic Fixtures)", () => {
  let photographer;
  let event;
  let photo;
  let inboxEmail;
  let prevDkimMode;

  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await PaymentRequest.init();
    prevDkimMode = process.env.DKIM_MODE;
    process.env.DKIM_MODE = "off";

    const alias = "slicetest_" + crypto.randomBytes(4).toString("hex");
    photographer = await Photographer.create({
      name: "Slice Studio",
      upiId: "slicestudio@slice",
      inboxAlias: alias,
      bankDomains: ["slice.bank.in"],
      accountLast4: "2345",
    });
    inboxEmail = `${alias}@${process.env.INBOX_DOMAIN || "example.com"}`;

    event = await Event.create({
      photographerId: photographer._id,
      name: "Slice Event",
      pricePerPhoto: 200,
    });

    photo = await Photo.create({
      eventId: event._id,
      url: "https://example.com/orig.jpg",
      watermarkedUrl: "https://example.com/wm.jpg",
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

  const makePendingRequest = async (guestId) => {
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

  it("Matches active payment request with synthetic Slice HTML email and rejects duplicate RRN", async () => {
    const req1 = await makePendingRequest("slice-guest-1");
    const rrn = "767730" + crypto.randomInt(100000, 999999);
    const emailDate = new Date(Date.now() + 1000);

    const raw = buildSyntheticSliceRawMime({
      from: "noreply@slice.bank.in",
      to: inboxEmail,
      subject: `Received ₹${req1.amount.toFixed(2)} in your slice account`,
      date: emailDate,
      html: `
        <p>You have received &#8377;${req1.amount.toFixed(2)} via UPI in your slice bank account xx2345. Avl. Bal. &#8377;5000.00</p>
        <p>Transaction date:<br/>27-Nov-26</p>
        <p>From:<br/>NAINA DEVI</p>
        <p>RRN:<br/>${rrn}</p>
      `,
    });

    const res1 = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw } }, res1);
    assert.equal(res1.body.result, "matched");
    assert.equal(res1.body.paymentRequestId.toString(), req1.paymentRequestId.toString());

    const paidDoc = await PaymentRequest.findById(req1.paymentRequestId).lean();
    assert.equal(paidDoc.status, "paid");
    assert.equal(paidDoc.utr, rrn);

    // Duplicate RRN on a second pending request must be rejected
    const req2 = await makePendingRequest("slice-guest-2");
    const rawDup = buildSyntheticSliceRawMime({
      from: "noreply@slice.bank.in",
      to: inboxEmail,
      date: new Date(Date.now() + 2000),
      text: `You have received ₹${req2.amount.toFixed(2)} via UPI in your slice bank account xx2345. Avl. Bal. ₹5200.00\nRRN:\n${rrn}`,
    });
    const resDup = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: rawDup } }, resDup);
    assert.equal(resDup.body.result, "rejected");
    assert.equal(resDup.body.reason, "duplicate utr");

    const req2Doc = await PaymentRequest.findById(req2.paymentRequestId).lean();
    assert.equal(req2Doc.status, "pending");
  });

  it("Rejects untrusted sender, missing RRN, debit email, and accountLast4 mismatch without marking request paid", async () => {
    const pending = await makePendingRequest("slice-guest-reject");

    // 1. Untrusted sender
    const untrustedRaw = buildSyntheticSliceRawMime({
      from: "spoof@evil-domain.com",
      to: inboxEmail,
      date: new Date(Date.now() + 1000),
      text: `You have received ₹${pending.amount.toFixed(2)} via UPI in your slice bank account xx2345. Avl. Bal. ₹900.00\nRRN:\n998877665544`,
    });
    const resUntrusted = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: untrustedRaw } }, resUntrusted);
    assert.equal(resUntrusted.body.result, "rejected");
    assert.match(resUntrusted.body.reason, /untrusted sender/);

    // 2. Missing RRN
    const missingRrnRaw = buildSyntheticSliceRawMime({
      from: "noreply@slice.bank.in",
      to: inboxEmail,
      date: new Date(Date.now() + 1000),
      text: `You have received ₹${pending.amount.toFixed(2)} via UPI in your slice bank account xx2345. Avl. Bal. ₹900.00`,
    });
    const resMissingRrn = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: missingRrnRaw } }, resMissingRrn);
    assert.equal(resMissingRrn.body.result, "rejected");
    assert.equal(resMissingRrn.body.reason, "amount/utr not found");

    // 3. Account last4 mismatch
    const wrongAcctRaw = buildSyntheticSliceRawMime({
      from: "noreply@slice.bank.in",
      to: inboxEmail,
      date: new Date(Date.now() + 1000),
      text: `You have received ₹${pending.amount.toFixed(2)} via UPI in your slice bank account xx9999. Avl. Bal. ₹900.00\nRRN:\n998877665544`,
    });
    const resWrongAcct = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: wrongAcctRaw } }, resWrongAcct);
    assert.equal(resWrongAcct.body.result, "rejected");
    assert.equal(resWrongAcct.body.reason, "account last4 mismatch");

    // 4. Debit email
    const debitRaw = buildSyntheticSliceRawMime({
      from: "noreply@slice.bank.in",
      to: inboxEmail,
      date: new Date(Date.now() + 1000),
      text: `You have paid ₹${pending.amount.toFixed(2)} via UPI from your slice bank account xx2345. Avl. Bal. ₹900.00\nRRN:\n998877665544`,
    });
    const resDebit = mockRes();
    await handleInboundEmail({ body: { to: inboxEmail, raw: debitRaw } }, resDebit);
    assert.equal(resDebit.body.result, "rejected");
    assert.equal(resDebit.body.reason, "not a credit email");

    // Request must still be pending and no transaction created for those rejected attempts
    const stillPending = await PaymentRequest.findById(pending.paymentRequestId).lean();
    assert.equal(stillPending.status, "pending");
    const txCount = await Transaction.countDocuments({ utr: "998877665544" });
    assert.equal(txCount, 0);
  });
});
