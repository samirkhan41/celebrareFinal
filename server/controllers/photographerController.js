import crypto from "crypto";
import Photographer from "../models/Photographer.js";

// POST /api/photographers
export const createPhotographer = async (req, res) => {
  try {
    const { name, upiId, bankDomains, accountLast4 } = req.body;

    if (!name || !upiId) {
      return res.status(400).json({ error: "name and upiId are required" });
    }

    const inboxAlias = "ph_" + crypto.randomBytes(3).toString("hex"); // ph_a1b2c3

    const photographer = await Photographer.create({
      name,
      upiId,
      inboxAlias,
      ...(bankDomains && { bankDomains }),
      accountLast4,
    });

    res.status(201).json({
      photographerId: photographer._id,
      name: photographer.name,
      upiId: photographer.upiId,
      inboxEmail: `${inboxAlias}@${process.env.INBOX_DOMAIN}`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// GET /api/photographers/:id
export const getPhotographer = async (req, res) => {
  try {
    const p = await Photographer.findById(req.params.id);
    if (!p) {
      return res.status(404).json({ error: "Photographer not found" });
    }

    res.json({
      photographerId: p._id,
      name: p.name,
      upiId: p.upiId,
      bankDomains: p.bankDomains,
      inboxEmail: `${p.inboxAlias}@${process.env.INBOX_DOMAIN}`,
    });
  } catch (err) {
    res.status(400).json({ error: "Invalid id" });
  }
};