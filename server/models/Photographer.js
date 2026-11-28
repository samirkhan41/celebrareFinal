import mongoose from "mongoose"

const photographerSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true
    },
    upiId: {
      type: String,
      required: true
    },
    inboxAlias: {
      type: String,
      required: true,
      unique: true
    }, // ph_x7k2
    inboxEmail: {
      type: String,
    },
    bankDomains: {
      type: [String],
      default: ["hdfcbank.net"]
    },
    accountLast4: { type: String },
    forwardingConfirmation: {
      code: { type: String },
      link: { type: String },
      receivedAt: { type: Date },
    },
  },
  { timestamps: true }
);


const Photographer = mongoose.model("Photographer", photographerSchema)
export default Photographer
