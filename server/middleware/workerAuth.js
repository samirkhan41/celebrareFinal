import crypto from "crypto";

const drainUnreadBody = (req) => {
  if (req && typeof req.resume === "function" && !req.readableEnded) {
    req.resume();
  }
};

export const workerAuth = (req, res, next) => {
  const expectedSecret = process.env.INBOUND_EMAIL_SECRET || process.env.WORKER_SECRET;
  if (!expectedSecret) {
    drainUnreadBody(req);
    console.error("WORKER AUTH ERROR: secret not configured");
    return res.status(500).json({ error: "Worker authentication is not configured" });
  }

  const provided = req.headers["x-worker-secret"];
  if (typeof provided !== "string" || provided.length === 0) {
    drainUnreadBody(req);
    console.warn("WORKER AUTH REJECTED: missing x-worker-secret");
    return res.status(401).json({ error: "Unauthorized" });
  }

  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");

  if (
    expectedBuf.length !== providedBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, providedBuf)
  ) {
    drainUnreadBody(req);
    console.warn("WORKER AUTH REJECTED: secret mismatch");
    return res.status(401).json({ error: "Unauthorized" });
  }

  next();
};
