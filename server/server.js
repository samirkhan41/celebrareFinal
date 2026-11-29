import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import mongoose from "mongoose";
import path from "path";
import dbConnect, { connectWithRetry } from "./config/db.js";
import router from "./routes/photographers.js";
import eventRoutes from "./routes/events.js";
import paymentRoutes from "./routes/payments.js";
import inboundRoutes from "./routes/inbound.js";
import downloadRoutes from "./routes/downloads.js";
import uploadRoutes from "./routes/uploads.js";

dotenv.config();

const port = process.env.PORT || 5000;

const app = express();
app.set("trust proxy", 1);
app.use(cors());
app.use(express.json({ limit: "5mb" }));
app.use("/uploads", express.static(path.resolve("uploads")));

app.use("/api", (req, res, next) => {
  if (mongoose.connection.readyState !== 1) {
    console.warn("API REQUEST BEFORE DB READY:", JSON.stringify({ method: req.method, path: req.path }));
    return res.status(503).json({ error: "Database unavailable, please retry" });
  }
  next();
});

app.use("/api/photographers", router);
app.use("/api/events", eventRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/inbound-email", inboundRoutes);
app.use("/api/downloads", downloadRoutes);
app.use("/api/uploads", uploadRoutes);

app.get("/", (req, res) => {
  res.send("Hello this is from backend ");
});

app.get("/health", (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  res.status(dbConnected ? 200 : 503).json({ ok: dbConnected, dbConnected });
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
  console.error(
    "UNHANDLED REJECTION:",
    reason instanceof Error ? reason.stack || reason.message : String(reason)
  );
});

process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION:", err?.stack || err?.message || String(err));
  process.exit(1);
});

const startServer = async () => {
  const server = app.listen(port, "0.0.0.0", () => {
    console.log(`Server is Started on port ${port}`);
  });
  // Keep alive longer than upstream Render/Cloudflare proxy timeouts to prevent 502 ECONNRESET races
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;

  try {
    await dbConnect();
  } catch (err) {
    console.error("INITIAL DB CONNECT FAILED (will retry in background):", err?.message || String(err));
    connectWithRetry().catch(() => {});
  }
};

startServer().catch((err) => {
  console.error("SERVER STARTUP FAILED:", err?.message || String(err));
  process.exit(1);
});
