import mongoose from "mongoose";

const DB_RETRY_DELAY_MS = 3000;

export const dbConnect = async () => {
  await mongoose.connect(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10_000,
  });
  console.log("DataBase is Connected");
};

export const connectWithRetry = async () => {
  while (mongoose.connection.readyState !== 1) {
    try {
      await dbConnect();
      return;
    } catch (error) {
      console.error(
        `MongoDB connection failed (${error.message}); retrying in ${DB_RETRY_DELAY_MS}ms`
      );
      await new Promise((resolve) => setTimeout(resolve, DB_RETRY_DELAY_MS));
    }
  }
};

export default dbConnect;