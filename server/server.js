import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import mongoose from "mongoose";
import dbConnect from "./config/db.js";
import router from "./routes/photographers.js";
import eventRoutes from "./routes/events.js";
import paymentRoutes from "./routes/payments.js";
import inboundRoutes from "./routes/inbound.js";
import downloadRoutes from "./routes/downloads.js";

dotenv.config();

const port = process.env.PORT || 5000;

const app = express();
app.use(cors());
app.use(express.json({ limit: "5mb" }));

app.use("/api/photographers", router);
app.use("/api/events", eventRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/inbound-email", inboundRoutes);
app.use("/api/downloads", downloadRoutes);

app.get("/", (req, res) => {
  res.send("Hello this is from backend ");
});

app.get("/health", (req, res) => {
  res.json({ ok: true, dbConnected: mongoose.connection.readyState === 1 });
});

// Safe Express error handler (prevents unhandled middleware errors from dropping connections)
app.use((err, req, res, next) => {
  console.error(
    "EXPRESS ERROR:",
    JSON.stringify({
      method: req.method,
      path: req.path,
      status: err.status || 500,
      type: err.type || err.name || "Error",
      message: err.message,
    })
  );
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.message || "Internal server error" });
});

process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED REJECTION:", reason instanceof Error ? reason.message : String(reason));
});

const startServer = async () => {
  await dbConnect();
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Server is Started on port ${port}`);
  });
  // Keep alive longer than upstream Render/Cloudflare proxy timeouts to prevent 502 ECONNRESET races
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
};

startServer();
