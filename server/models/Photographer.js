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
    bankDomains: {
      type: [String],
      default: ["hdfcbank.net"]
    },
    accountLast4: { type: String },
  },
  { timestamps: true }
);


const Photographer = mongoose.model("Photographer", photographerSchema)
export default Photographer
