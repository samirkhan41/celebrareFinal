
export const DEFAULT_DIRECT_TIMEOUT_MS = 6000;
export const DEFAULT_QUEUE_TIMEOUT_MS = 30_000;
export const QUEUE_RETRY_DELAY_SECONDS = 15;
export const MAX_QUEUE_MESSAGE_BYTES = 128_000;
export const QUEUE_METADATA_OVERHEAD_BYTES = 512;

export const uint8ArrayToBase64 = (bytes) => {
  const chunkSize = 0x8000;
  let binary = "";

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
};

export const base64ToUint8Array = (base64) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
};

export const resolveTimeoutMs = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const isRetryableStatus = (status) => status === 429 || status >= 500;

export const postRawEmailToBackend = async ({
  url,
  secret,
  to,
  rawBytes,
  timeoutMs,
  mode = "direct",
  attempt = 1,
}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  let targetHost = "unknown";
  let targetPath = "/";
  try {
    const parsedUrl = new URL(url);
    targetHost = parsedUrl.host;
    targetPath = parsedUrl.pathname;
  } catch {
    // keep fallback host/path
  }

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "message/rfc822",
        "x-worker-secret": secret,
        "x-email-to": String(to),
      },
      body: rawBytes,
      signal: controller.signal,
    });

    const durationMs = Date.now() - startedAt;
    const diag = {
      mode,
      attempt,
      host: targetHost,
      path: targetPath,
      rawSize: rawBytes?.byteLength ?? 0,
      status: response.status,
      durationMs,
      rndrId: response.headers?.get?.("rndr-id") || null,
      cfRay: response.headers?.get?.("cf-ray") || null,
    };

    if (!response.ok) {
      const errBody = await response.clone().text().catch(() => "");
      const safeSnippet = errBody
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      console.error("BACKEND ERROR DIAGNOSTIC:", JSON.stringify({ ...diag, snippet: safeSnippet }));
    } else {
      console.log("BACKEND RESPONSE DIAGNOSTIC:", JSON.stringify(diag));
    }

    return {
      ok: response.ok,
      status: response.status,
      response,
    };
  } finally {
    clearTimeout(timeoutId);
  }
};

export const buildQueuePayload = ({ to, rawBytes, reason }) => {
  const payload = {
    to: String(to),
    rawBase64: uint8ArrayToBase64(rawBytes),
    rawSize: rawBytes.byteLength,
    enqueuedAt: new Date().toISOString(),
    attemptReason: reason,
  };

  const payloadBytes = new TextEncoder().encode(
    JSON.stringify(payload)
  ).byteLength;

  return { payload, payloadBytes };
};
