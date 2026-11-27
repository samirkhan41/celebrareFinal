import mongoose from "mongoose"

const transactionSchema = new mongoose.Schema(
  {
    utr: { type: String, required: true, unique: true }, // duplicate rokta hai
    photographerId: { type: mongoose.Schema.Types.ObjectId, ref: "Photographer", required: true },
    amount: { type: Number, required: true },
    receivedAt: { type: Date, required: true },
    paymentRequestId: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentRequest" },
    result: {
      type: String,
      enum: ["processing", "matched", "late", "no_match", "rejected", "failed"],
      required: true,
    },
    reason: { type: String },
    rawEmailHash: { type: String },
  },
  { timestamps: true }
);


const Transaction = mongoose.model("Transaction",transactionSchema)
export default Transaction