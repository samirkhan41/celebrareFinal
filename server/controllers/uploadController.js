import crypto from "crypto";
import fs from "fs/promises";
import path from "path";

const ALLOWED_MIME_EXT = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

const UPLOAD_DIR = path.resolve("uploads");

const hasServerCloudinary = () =>
  Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );

const uploadToCloudinary = async (buffer, contentType, folder) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  const timestamp = Math.floor(Date.now() / 1000);

  const paramsToSign = `folder=${folder}&timestamp=${timestamp}`;
  const signature = crypto
    .createHash("sha1")
    .update(paramsToSign + apiSecret)
    .digest("hex");

  const form = new FormData();
  form.append("file", new Blob([buffer], { type: contentType }), "photo");
  form.append("api_key", apiKey);
  form.append("timestamp", String(timestamp));
  form.append("folder", folder);
  form.append("signature", signature);

  const resp = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    { method: "POST", body: form }
  );

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.secure_url) {
    throw new Error(data.error?.message || `Cloudinary upload failed (HTTP ${resp.status})`);
  }
  return data.secure_url;
};

// POST /api/uploads  (raw image/* binary body)
export const uploadImage = async (req, res) => {
  try {
    const contentType = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const ext = ALLOWED_MIME_EXT[contentType];
    if (!ext) {
      return res
        .status(400)
        .json({ error: "Unsupported image type. Use JPEG, PNG, WebP, or GIF." });
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: "Image binary body required" });
    }

    const variant = req.query.variant === "watermarked" ? "watermarked" : "original";

    if (hasServerCloudinary()) {
      const folder = variant === "watermarked" ? "celebrare/watermarked" : "celebrare/originals";
      const url = await uploadToCloudinary(req.body, contentType, folder);
      return res.status(201).json({ url, storage: "cloudinary" });
    }

    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    const filename = `${variant}-${crypto.randomUUID()}.${ext}`;
    await fs.writeFile(path.join(UPLOAD_DIR, filename), req.body);

    const baseUrl = `${req.protocol}://${req.get("host")}`;
    res.status(201).json({
      url: `${baseUrl}/uploads/${filename}`,
      storage: "local",
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
