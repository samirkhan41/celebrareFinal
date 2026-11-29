import crypto from "crypto";
import Photographer from "../models/Photographer.js";

const getInboxDomain = () => {
  const domain = (process.env.INBOX_DOMAIN || "").trim().replace(/^@+/, "");
  if (!domain) {
    const err = new Error("INBOX_DOMAIN is not configured");
    err.statusCode = 500;
    throw err;
  }
  return domain;
};

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// POST /api/photographers
export const createPhotographer = async (req, res) => {
  try {
    const {
      name,
      upiId,
      bankDomains,
      accountLast4,
      existingPhotographerId,
      confirmNew,
    } = req.body;

    const trimmedName = typeof name === "string" ? name.trim() : "";
    const trimmedUpiId = typeof upiId === "string" ? upiId.trim() : "";

    if (!trimmedName || !trimmedUpiId) {
      return res.status(400).json({ error: "name and upiId are required" });
    }

    const explicitNew = confirmNew === true;

    if (!explicitNew && existingPhotographerId) {
      const existingById = await Photographer.findById(existingPhotographerId)
        .select("_id")
        .lean()
        .catch(() => null);
      if (existingById) {
        return res.status(409).json({
          code: "EXISTING_PROFILE_ACTIVE",
          error:
            "An active photographer profile already exists in this session. Open your existing dashboard or explicitly confirm creating a separate studio profile.",
        });
      }
    }

    if (!explicitNew) {
      const existingByUpi = await Photographer.findOne({
        upiId: { $regex: new RegExp(`^${escapeRegex(trimmedUpiId)}$`, "i") },
      })
        .select("_id")
        .lean();

      if (existingByUpi) {
        return res.status(409).json({
          code: "DUPLICATE_UPI_ID",
          error:
            "A photographer profile with this UPI ID already exists. Open your existing dashboard with your saved Photographer ID, or confirm creating a separate studio profile.",
        });
      }
    }

    const inboxDomain = getInboxDomain();
    const inboxAlias = "ph_" + crypto.randomBytes(3).toString("hex"); // ph_a1b2c3
    const inboxEmail = `${inboxAlias}@${inboxDomain}`;

    const photographer = await Photographer.create({
      name: trimmedName,
      upiId: trimmedUpiId,
      inboxAlias,
      inboxEmail,
      ...(bankDomains && { bankDomains }),
      accountLast4,
    });

    res.status(201).json({
      photographerId: photographer._id,
      name: photographer.name,
      upiId: photographer.upiId,
      inboxEmail: photographer.inboxEmail,
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message });
  }
};

// GET /api/photographers/:id
export const getPhotographer = async (req, res) => {
  try {
    const p = await Photographer.findById(req.params.id);
    if (!p) {
      return res.status(404).json({ error: "Photographer not found" });
    }

    const inboxEmail = p.inboxEmail || `${p.inboxAlias}@${getInboxDomain()}`;

    res.json({
      photographerId: p._id,
      name: p.name,
      upiId: p.upiId,
      bankDomains: p.bankDomains,
      inboxEmail,
      forwardingConfirmation: p.forwardingConfirmation?.code || p.forwardingConfirmation?.link
        ? {
            code: p.forwardingConfirmation.code || null,
            link: p.forwardingConfirmation.link || null,
            receivedAt: p.forwardingConfirmation.receivedAt || null,
          }
        : null,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    res.status(400).json({ error: "Invalid id" });
  }
};
