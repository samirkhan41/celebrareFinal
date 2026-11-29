import api from "../api/axios.js";

const MAX_WATERMARK_DIM = 1400;

const loadImageSource = async (file) => {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close?.(),
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Could not read image "${file.name}"`));
    };
    img.src = objectUrl;
  });
};

export const createWatermarkedBlob = async (file, label = "CELEBRARE PREVIEW") => {
  const source = await loadImageSource(file);
  try {
    const scale = Math.min(1, MAX_WATERMARK_DIM / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    source.draw(ctx, width, height);

    const fontSize = Math.max(18, Math.round(Math.min(width, height) * 0.055));
    ctx.save();
    ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.translate(width / 2, height / 2);
    ctx.rotate(-Math.PI / 6);

    const stepX = fontSize * 11;
    const stepY = fontSize * 4.5;
    const diagonal = Math.hypot(width, height);

    for (let y = -diagonal; y <= diagonal; y += stepY) {
      for (let x = -diagonal; x <= diagonal; x += stepX) {
        ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
        ctx.fillText(label, x + 2, y + 2);
        ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
        ctx.fillText(label, x, y);
      }
    }
    ctx.restore();

    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Watermark export failed"))),
        "image/jpeg",
        0.82
      );
    });
  } finally {
    source.cleanup();
  }
};

const xhrUpload = ({ url, body, headers = {}, onProgress }) =>
  new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && typeof onProgress === "function") {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText || "{}");
      } catch {
        // non-JSON response
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(data);
      } else {
        reject(new Error(data.error?.message || data.error || `Upload failed (HTTP ${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error("Network error while uploading image"));
    xhr.send(body);
  });

const hasClientCloudinary = () =>
  Boolean(
    import.meta.env.VITE_CLOUDINARY_CLOUD_NAME &&
      import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET
  );

const uploadViaCloudinary = async (blob, folder, onProgress) => {
  const cloudName = import.meta.env.VITE_CLOUDINARY_CLOUD_NAME;
  const preset = import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET;
  const formData = new FormData();
  formData.append("file", blob);
  formData.append("upload_preset", preset);
  formData.append("folder", folder);

  const data = await xhrUpload({
    url: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
    body: formData,
    onProgress,
  });
  if (!data.secure_url) {
    throw new Error("Cloudinary did not return secure_url");
  }
  return data.secure_url;
};

const uploadViaBackend = async (blob, contentType, variant, onProgress) => {
  const baseUrl = (api.defaults.baseURL || "").replace(/\/+$/, "");
  const data = await xhrUpload({
    url: `${baseUrl}/api/uploads?variant=${encodeURIComponent(variant)}`,
    body: blob,
    headers: { "Content-Type": contentType || "image/jpeg" },
    onProgress,
  });
  if (!data.url) {
    throw new Error("Backend upload did not return url");
  }
  return data.url;
};

export const uploadOriginalAndWatermarked = async ({ file, onProgress }) => {
  onProgress?.({ stage: "watermarking", percent: 5 });
  const watermarkedBlob = await createWatermarkedBlob(file);

  const useCloudinary = hasClientCloudinary();

  const url = useCloudinary
    ? await uploadViaCloudinary(file, "celebrare/originals", (pct) =>
        onProgress?.({ stage: "uploading_original", percent: 5 + Math.round(pct * 0.45) })
      )
    : await uploadViaBackend(file, file.type || "image/jpeg", "original", (pct) =>
        onProgress?.({ stage: "uploading_original", percent: 5 + Math.round(pct * 0.45) })
      );

  const watermarkedUrl = useCloudinary
    ? await uploadViaCloudinary(watermarkedBlob, "celebrare/watermarked", (pct) =>
        onProgress?.({ stage: "uploading_watermarked", percent: 50 + Math.round(pct * 0.5) })
      )
    : await uploadViaBackend(watermarkedBlob, "image/jpeg", "watermarked", (pct) =>
        onProgress?.({ stage: "uploading_watermarked", percent: 50 + Math.round(pct * 0.5) })
      );

  onProgress?.({ stage: "uploaded", percent: 100 });
  return { url, watermarkedUrl };
};
