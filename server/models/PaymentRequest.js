import mongoose from "mongoose";

const paymentRequestSchema = new mongoose.Schema(
  {
    photographerId: { type: mongoose.Schema.Types.ObjectId, ref: "Photographer", required: true },
    eventId: { type: mongoose.Schema.Types.ObjectId, ref: "Event", required: true },
    guestId: { type: String, required: true },
    photoIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Photo" }],
    amount: { type: Number, required: true },
    status: {
      type: String,
      enum: ["pending", "paid", "expired", "late_paid"],
      default: "pending",
    },
    expiresAt: { type: Date, required: true },
    paidAt: { type: Date },
    utr: { type: String },
  },
  { timestamps: true }
);

// matching fast karne ke liye (unique NAHI)
paymentRequestSchema.index({ photographerId: 1, amount: 1, status: 1 });

// Active pending payment requests must have a unique amount per photographer
paymentRequestSchema.index(
  { photographerId: 1, amount: 1 },
  {
    unique: true,
    partialFilterExpression: { status: "pending" },
    name: "unique_pending_photographer_amount",
  }
);

const PaymentRequest = mongoose.model("PaymentRequest", paymentRequestSchema);
export default PaymentRequest;