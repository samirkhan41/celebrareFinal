import mongoose from "mongoose"

const photoSchema = new mongoose.Schema(
  {
    eventId: { type: mongoose.Schema.Types.ObjectId,
         ref: "Event",
          required: true },
    url: { type: String,
         required: true },
                   // original (locked)
    watermarkedUrl: { type: String,
         required: true }
  },
  { timestamps: true }
);


const photo = mongoose.model("photo",photoSchema)
export default photo