
export const DEFAULT_DIRECT_TIMEOUT_MS = 6000;
export const DEFAULT_QUEUE_TIMEOUT_MS = 15_000;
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
}) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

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

    // Temporary debugging logs
    const responseText = await response.clone().text();

    console.log("BACKEND RESPONSE STATUS:", response.status);
    console.log("BACKEND RESPONSE BODY:", responseText);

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
