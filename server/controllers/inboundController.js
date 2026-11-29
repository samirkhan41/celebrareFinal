import { simpleParser } from "mailparser";
import crypto from "crypto";
import Photographer from "../models/Photographer.js";
import PaymentRequest from "../models/PaymentRequest.js";
import Transaction from "../models/Transaction.js";
import { extractAndParseBankEmail, htmlToText, decodeHtmlEntities } from "../services/emailParser.js";
import { verifyDkim } from "../services/dkimVerifier.js";

// Bounded 10s tolerance handles RFC-2822 whole-second Date truncation (up to 999ms)
// and minor NTP clock skew between the bank mail server and API server.
export const EMAIL_CLOCK_SKEW_MS = 10 * 1000;

// Maximum 24h window after expiry for flagging late_paid; prevents days/weeks-old
// requests or stale emails from matching unrelated transactions.
export const LATE_MATCH_WINDOW_MS = 24 * 60 * 60 * 1000;

// If a worker crashes mid-flight without marking Transaction as "failed",
// a retry can safely reclaim the "processing" lock after 30 seconds.
export const PROCESSING_STALE_MS = 30 * 1000;

const GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com";
const GMAIL_FORWARDING_SUBJECT_RE = /\bgmail\s+forwarding\s+confirmation\b/i;

const extractEmailAddress = (rawTo) => {
  const str = String(rawTo || "").trim();
  const angle = str.match(/<([^>]+)>/);
  return (angle ? angle[1] : str).trim().toLowerCase();
};

const isSafeGoogleConfirmationUrl = (rawUrl) => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "mail.google.com" ||
      host === "mail-settings.google.com" ||
      host.endsWith(".google.com")
    );
  } catch {
    return false;
  }
};

export const extractGmailForwardingConfirmation = (mail) => {
  const textBody = mail?.text ? decodeHtmlEntities(mail.text) : "";
  const htmlBody = mail?.html ? htmlToText(mail.html) : "";
  const combined = [textBody, htmlBody].filter(Boolean).join("\n");

  const codeMatch = combined.match(
    /\bconfirmation\s+code\s*[:\-]?\s*([A-Za-z0-9]{6,16})\b/i
  );
  const code = codeMatch ? codeMatch[1] : null;

  const urlMatch = combined.match(
    /https:\/\/(?:mail|mail-settings)\.google\.com\/[^\s<>"')\]]+/i
  );
  const rawLink = urlMatch ? urlMatch[0].replace(/[.,;!?]+$/, "") : null;
  const link = rawLink && isSafeGoogleConfirmationUrl(rawLink) ? rawLink : null;

  return { code, link };
};

const isGmailForwardingConfirmation = (mail, senderAddress) =>
  senderAddress === GMAIL_FORWARDING_SENDER &&
  GMAIL_FORWARDING_SUBJECT_RE.test(mail?.subject || "");

const logInboundOutcome = (startedAt, details) => {
  console.log(
    "INBOUND EMAIL RESULT:",
    JSON.stringify({ ...details, durationMs: Date.now() - startedAt })
  );
};

// POST /api/inbound-email   raw message/rfc822 (with x-email-to header) or JSON { to, raw }
export const handleInboundEmail = async (req, res) => {
  const startedAt = Date.now();
  try {
    const isRawBody = Buffer.isBuffer(req.body);
    const to = isRawBody
      ? req.headers["x-email-to"] || req.query?.to
      : req.body?.to;
    const raw = isRawBody ? req.body : req.body?.raw;

    if (!to || !raw || (Buffer.isBuffer(raw) && raw.length === 0)) {
      logInboundOutcome(startedAt, { result: "bad_request", reason: "to and raw required" });
      return res.status(400).json({ error: "to and raw required" });
    }

    const rawLength = Buffer.isBuffer(raw) ? raw.length : Buffer.byteLength(String(raw), "utf8");
    const contentType = String(req.headers?.["content-type"] || "").split(";")[0].trim() || null;
    console.log(
      "INBOUND EMAIL RECEIVED:",
      JSON.stringify({
        isRawBody,
        rawLength,
        contentType,
        hasEmailTo: Boolean(to),
        dkimMode: process.env.DKIM_MODE || "off",
      })
    );

    await Transaction.init();

    const alias = extractEmailAddress(to).split("@")[0];
    const photographer = await Photographer.findOne({ inboxAlias: alias });
    if (!photographer) {
      logInboundOutcome(startedAt, { result: "rejected", reason: "unknown inbox" });
      return res.json({ result: "rejected", reason: "unknown inbox" });
    }

    const mail = await simpleParser(raw);
    const senderAddress = (mail.from?.value?.[0]?.address || "").trim().toLowerCase();
    const senderDomain = senderAddress.split("@")[1] || "";

    if (isGmailForwardingConfirmation(mail, senderAddress)) {
      if (process.env.DKIM_MODE === "on") {
        const googleDkim = await verifyDkim(raw, ["google.com"]);
        if (!googleDkim.ok) {
          logInboundOutcome(startedAt, {
            result: "rejected",
            reason: `dkim failed: ${googleDkim.reason}`,
            senderDomain,
          });
          return res.json({ result: "rejected", reason: `dkim failed: ${googleDkim.reason}` });
        }
      }

      const { code, link } = extractGmailForwardingConfirmation(mail);
      if (!code && !link) {
        logInboundOutcome(startedAt, {
          result: "rejected",
          reason: "gmail confirmation details not found",
          senderDomain,
        });
        return res.json({ result: "rejected", reason: "gmail confirmation details not found" });
      }

      await Photographer.updateOne(
        { _id: photographer._id },
        {
          $set: {
            forwardingConfirmation: {
              ...(code ? { code } : {}),
              ...(link ? { link } : {}),
              receivedAt: new Date(),
            },
          },
        }
      );

      logInboundOutcome(startedAt, {
        result: "gmail_confirmation",
        photographerId: photographer._id,
        hasCode: Boolean(code),
        hasLink: Boolean(link),
        senderDomain,
      });
      return res.json({
        result: "gmail_confirmation",
        photographerId: photographer._id,
        hasCode: Boolean(code),
        hasLink: Boolean(link),
      });
    }

    const trustedDomains = (photographer.bankDomains || [])
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
    const trusted = Boolean(
      senderDomain &&
        trustedDomains.some(
          (d) => senderDomain === d || senderDomain.endsWith("." + d)
        )
    );
    if (!trusted) {
      console.log("UNTRUSTED:", senderDomain, mail.subject);
      logInboundOutcome(startedAt, {
        result: "rejected",
        reason: `untrusted sender: ${senderDomain}`,
        senderDomain,
      });
      return res.json({ result: "rejected", reason: `untrusted sender: ${senderDomain}` });
    }

    if (process.env.DKIM_MODE === "on") {
      const dkim = await verifyDkim(raw, trustedDomains);
      if (!dkim.ok) {
        logInboundOutcome(startedAt, {
          result: "rejected",
          reason: `dkim failed: ${dkim.reason}`,
          senderDomain,
        });
        return res.json({ result: "rejected", reason: `dkim failed: ${dkim.reason}` });
      }
    }

    const { isCredit, amount, utr, accountLast4 } = extractAndParseBankEmail(mail);
    if (!isCredit) {
      logInboundOutcome(startedAt, { result: "rejected", reason: "not a credit email", senderDomain });
      return res.json({ result: "rejected", reason: "not a credit email" });
    }
    if (!amount || !utr) {
      logInboundOutcome(startedAt, {
        result: "rejected",
        reason: "amount/utr not found",
        senderDomain,
        hasAmount: Boolean(amount),
        hasUtr: Boolean(utr),
      });
      return res.json({ result: "rejected", reason: "amount/utr not found" });
    }

    const expectedLast4 = photographer.accountLast4?.replace(/\D/g, "").slice(-4);
    if (expectedLast4 && accountLast4 && accountLast4 !== expectedLast4) {
      logInboundOutcome(startedAt, {
        result: "rejected",
        reason: "account last4 mismatch",
        senderDomain,
        amount,
      });
      return res.json({ result: "rejected", reason: "account last4 mismatch" });
    }

    const now = new Date();
    const parsedMailDate =
      mail.date instanceof Date && !Number.isNaN(mail.date.getTime()) ? mail.date : null;
    const receivedAt =
      parsedMailDate && parsedMailDate.getTime() <= now.getTime() + EMAIL_CLOCK_SKEW_MS
        ? parsedMailDate
        : now;

    const normalizedAmount = Math.round(amount * 100) / 100;
    const rawEmailHash = crypto.createHash("sha256").update(raw).digest("hex");

    let lockAcquired = false;
    try {
      await Transaction.create({
        utr,
        photographerId: photographer._id,
        amount: normalizedAmount,
        receivedAt,
        result: "processing",
        rawEmailHash,
      });
      lockAcquired = true;
    } catch (err) {
      if (err.code !== 11000) throw err;

      const staleBefore = new Date(now.getTime() - PROCESSING_STALE_MS);
      const reclaimed = await Transaction.findOneAndUpdate(
        {
          utr,
          photographerId: photographer._id,
          amount: normalizedAmount,
          $or: [
            { result: "failed" },
            { result: "processing", updatedAt: { $lte: staleBefore } },
          ],
        },
        {
          $set: {
            result: "processing",
            reason: null,
            receivedAt,
            rawEmailHash,
          },
        },
        { returnDocument: "after" }
      );

      if (!reclaimed) {
        logInboundOutcome(startedAt, {
          result: "rejected",
          reason: "duplicate utr",
          amount: normalizedAmount,
          senderDomain,
        });
        return res.json({ result: "rejected", reason: "duplicate utr" });
      }
      lockAcquired = true;
    }

    try {
      const existingPaid = await PaymentRequest.findOne({ utr }).lean();
      if (existingPaid) {
        const reconciledResult = existingPaid.status === "late_paid" ? "late" : "matched";
        await Transaction.updateOne(
          { utr },
          {
            result: reconciledResult,
            paymentRequestId: existingPaid._id,
            reason: reconciledResult === "late" ? "arrived after 5 minutes" : null,
          }
        );
        logInboundOutcome(startedAt, {
          result: "rejected",
          reason: "duplicate utr",
          amount: normalizedAmount,
          senderDomain,
        });
        return res.json({ result: "rejected", reason: "duplicate utr" });
      }

      const minAllowedEmailTime = new Date(now.getTime() - LATE_MATCH_WINDOW_MS);
      if (receivedAt < minAllowedEmailTime) {
        await Transaction.updateOne(
          { utr },
          { result: "no_match", reason: "email outside matching window" }
        );
        logInboundOutcome(startedAt, {
          result: "no_match",
          reason: "email outside matching window",
          amount: normalizedAmount,
          senderDomain,
        });
        return res.json({ result: "no_match" });
      }

      const maxCreatedAt = new Date(receivedAt.getTime() + EMAIL_CLOCK_SKEW_MS);

      // An email can be delivered after the 5-minute timer expires even when the
      // bank's original message timestamp is within the valid payment window.
      // Allow an already-expired request here only when receivedAt <= expiresAt.
      let request = await PaymentRequest.findOneAndUpdate(
        {
          photographerId: photographer._id,
          amount: normalizedAmount,
          status: { $in: ["pending", "expired"] },
          createdAt: { $lte: maxCreatedAt },
          expiresAt: { $gte: receivedAt },
        },
        { status: "paid", paidAt: now, utr },
        { returnDocument: "after", sort: { createdAt: -1 } }
      );

      if (request) {
        await Transaction.updateOne(
          { utr },
          { result: "matched", paymentRequestId: request._id, reason: null }
        );
        logInboundOutcome(startedAt, {
          result: "matched",
          paymentRequestId: request._id,
          amount: normalizedAmount,
          senderDomain,
        });
        return res.json({ result: "matched", paymentRequestId: request._id });
      }

      const minExpiredAt = new Date(receivedAt.getTime() - LATE_MATCH_WINDOW_MS);
      request = await PaymentRequest.findOneAndUpdate(
        {
          photographerId: photographer._id,
          amount: normalizedAmount,
          status: { $in: ["pending", "expired"] },
          createdAt: { $lte: maxCreatedAt },
          expiresAt: { $lt: receivedAt, $gte: minExpiredAt },
        },
        { status: "late_paid", utr },
        { returnDocument: "after", sort: { expiresAt: -1 } }
      );

      if (request) {
        await Transaction.updateOne(
          { utr },
          { result: "late", paymentRequestId: request._id, reason: "arrived after 5 minutes" }
        );
        logInboundOutcome(startedAt, {
          result: "late",
          paymentRequestId: request._id,
          amount: normalizedAmount,
          senderDomain,
        });
        return res.json({ result: "late", paymentRequestId: request._id });
      }

      await Transaction.updateOne(
        { utr },
        { result: "no_match", reason: "no matching request" }
      );
      logInboundOutcome(startedAt, {
        result: "no_match",
        reason: "no matching request",
        amount: normalizedAmount,
        senderDomain,
      });
      res.json({ result: "no_match" });
    } catch (matchErr) {
      if (lockAcquired) {
        await Transaction.updateOne(
          { utr, result: "processing" },
          { $set: { result: "failed", reason: `transient error: ${matchErr.message}` } }
        ).catch(() => {});
      }
      throw matchErr;
    }
  } catch (err) {
    console.error("INBOUND EMAIL ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
};
