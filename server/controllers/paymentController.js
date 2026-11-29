
import PaymentRequest from "../models/PaymentRequest.js";
import Photographer from "../models/Photographer.js";
import Event from "../models/Event.js";
import Photo from "../models/Photo.js";
import { createUniquePaymentRequest } from "../services/amountGenerator.js";
import { buildUpiLink } from "../services/upiLink.js";

const FIVE_MIN = 5 * 60 * 1000;

// POST /api/payments
// body: { eventId, guestId, photoIds: [] }
export const createPaymentRequest = async (req, res) => {
  try {
    const { eventId, guestId, photoIds } = req.body;

    if (
      !eventId ||
      !guestId ||
      !Array.isArray(photoIds) ||
      photoIds.length === 0
    ) {
      return res.status(400).json({
        error: "eventId, guestId, photoIds required",
      });
    }

    const event = await Event.findById(eventId);

    if (!event) {
      return res.status(404).json({ error: "Event not found" });
    }

    // Sirf isi event ki photos allowed
    const count = await Photo.countDocuments({
      _id: { $in: photoIds },
      eventId,
    });

    if (count !== photoIds.length) {
      return res.status(400).json({
        error: "Some photos do not belong to this event",
      });
    }

    const photographer = await Photographer.findById(
      event.photographerId
    );

    if (!photographer) {
      return res.status(404).json({
        error: "Photographer not found",
      });
    }

    const baseAmount = event.pricePerPhoto * photoIds.length;
    const expiresAt = new Date(Date.now() + FIVE_MIN);

    const request = await createUniquePaymentRequest({
      photographerId: photographer._id,
      eventId,
      guestId,
      photoIds,
      baseAmount,
      expiresAt,
    });

    const amount = request.amount;

    const upiLink = buildUpiLink({
      upiId: photographer.upiId,
      name: photographer.name,
      amount,
      note: `REQ${request._id.toString().slice(-6)}`,
    });

    return res.status(201).json({
      paymentRequestId: request._id,
      amount,
      upiLink,
      expiresAt,
      status: request.status,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message,
    });
  }
};

// GET /api/payments/:id/status
export const getPaymentStatus = async (req, res) => {
  try {
    const request = await PaymentRequest.findById(req.params.id);

    if (!request) {
      return res.status(404).json({
        error: "Payment request not found",
      });
    }

    // 5-minute expiry unchanged
    if (
      request.status === "pending" &&
      request.expiresAt <= new Date()
    ) {
      const updated = await PaymentRequest.findOneAndUpdate(
        {
          _id: request._id,
          status: "pending",
          expiresAt: { $lte: new Date() },
        },
        {
          $set: { status: "expired" },
        },
        {
          returnDocument: "after",
        }
      );

      if (updated) {
        request.status = updated.status;
      } else {
        const latest = await PaymentRequest.findById(request._id);

        if (latest) {
          request.status = latest.status;
        }
      }
    }

    // Refresh ke baad pending payment ka UPI link regenerate karo
    let upiLink;

    if (request.status === "pending") {
      const photographer = await Photographer.findById(
        request.photographerId
      );

      if (photographer) {
        upiLink = buildUpiLink({
          upiId: photographer.upiId,
          name: photographer.name,
          amount: request.amount,
          note: `REQ${request._id.toString().slice(-6)}`,
        });
      }
    }

    return res.json({
      status: request.status,
      amount: request.amount,
      expiresAt: request.expiresAt,
      ...(upiLink ? { upiLink } : {}),
    });
  } catch (err) {
    console.error("Payment status error:", err);

    return res.status(400).json({
      error: "Invalid id",
    });
  }
};
