import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config();

await mongoose.connect(process.env.MONGO_URI);

const col = mongoose.connection.collection("paymentrequests");
console.log("Pehle:", (await col.indexes()).map((i) => i.name));

try {
  await col.dropIndex("photographerId_1_amount_1");
  console.log("dropped: photographerId_1_amount_1");
} catch (e) {
  console.log("drop skip:", e.message);
}

console.log("Ab:", (await col.indexes()).map((i) => i.name));
process.exit(0);