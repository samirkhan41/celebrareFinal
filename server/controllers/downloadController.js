import PaymentRequest from "../models/PaymentRequest.js";
import Photo from "../models/Photo.js";

// GET /api/downloads/:paymentRequestId?guestId=guest-rahul-5
export const getUnlockedPhotos = async (req, res) => {
  try {
    const { paymentRequestId } = req.params;
    const { guestId } = req.query;

    const request = await PaymentRequest.findById(paymentRequestId);
    if (!request) return res.status(404).json({ error: "Payment request not found" });

    // guest apni hi request ki photos dekh sake
    if (!guestId || request.guestId !== guestId) {
      return res.status(403).json({ error: "Not your payment request" });
    }

    // sirf paid par unlock
    if (request.status !== "paid") {
      return res.status(402).json({
        error: "Payment not confirmed",
        status: request.status,
      });
    }

    // sirf wahi photos jo is request mein the
    const photos = await Photo.find({ _id: { $in: request.photoIds } }).select("_id url");

    res.json({ status: "paid", count: photos.length, photos });
  } catch (err) {
    res.status(400).json({ error: "Invalid id" });
  }
};