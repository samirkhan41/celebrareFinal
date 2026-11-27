import mongoose from "mongoose"

const eventSchema = new mongoose.Schema(
  {
    photographerId: { type: mongoose.Schema.Types.ObjectId, ref: "Photographer", required: true },
    name: { type: String,
         required: true },
    pricePerPhoto: { type: Number, 
        required: true },
  },
  { timestamps: true }
);

const Event = mongoose.model("Event", eventSchema);

export default Event;
