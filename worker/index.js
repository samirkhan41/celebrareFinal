export const DEFAULT_DIRECT_TIMEOUT_MS = 6000;
export const DEFAULT_QUEUE_TIMEOUT_MS = 15_000;
export const QUEUE_RETRY_DELAY_SECONDS = 15;
export const MAX_QUEUE_MESSAGE_BYTES = 128_000;
const QUEUE_METADATA_OVERHEAD_BYTES = 512;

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

const resolveTimeoutMs = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const isRetryableStatus = (status) => status === 429 || status >= 500;

const postRawEmailToBackend = async ({ url, secret, to, rawBytes, timeoutMs }) => {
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
    return { ok: response.ok, status: response.status, response };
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
  const payloadBytes = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
  return { payload, payloadBytes };
};

export default {
  async email(message, env, ctx) {
    if (!env?.BACKEND_INBOUND_URL) {
      throw new Error("Missing BACKEND_INBOUND_URL configuration");
    }
    if (!env?.INBOUND_EMAIL_SECRET) {
      throw new Error("Missing INBOUND_EMAIL_SECRET secret");
    }
    if (!message?.to || !message?.raw) {
      message?.setReject?.("Invalid email message: missing recipient or raw payload");
      throw new Error("Invalid email message: missing recipient or raw payload");
    }

    // Read raw MIME stream untouched as bytes so DKIM signatures remain byte-identical
    const rawBytes = new Uint8Array(await new Response(message.raw).arrayBuffer());
    if (rawBytes.byteLength === 0) {
      message?.setReject?.("Empty email payload");
      throw new Error("Empty email payload");
    }

    const directTimeoutMs = resolveTimeoutMs(
      env.DIRECT_FETCH_TIMEOUT_MS,
      DEFAULT_DIRECT_TIMEOUT_MS
    );

    let fallbackReason = null;
    try {
      const result = await postRawEmailToBackend({
        url: env.BACKEND_INBOUND_URL,
        secret: env.INBOUND_EMAIL_SECRET,
        to: message.to,
        rawBytes,
        timeoutMs: directTimeoutMs,
      });

      if (result.ok) {
        return await result.response.json().catch(() => ({ ok: true }));
      }

      if (!isRetryableStatus(result.status)) {
        console.error(`Inbound email webhook failed with HTTP ${result.status}`);
        throw new Error(`Inbound delivery failed with HTTP ${result.status}`);
      }

      fallbackReason = `http_${result.status}`;
      console.error(`Direct inbound delivery hit HTTP ${result.status}; falling back to queue`);
    } catch (err) {
      if (err.message?.startsWith("Inbound delivery failed with HTTP ")) {
        throw err;
      }
      fallbackReason = err.name === "AbortError" ? "timeout" : "network_error";
      console.error(`Direct inbound delivery error (${fallbackReason}); falling back to queue`);
    }

    if (!env.INBOUND_EMAIL_QUEUE?.send) {
      throw new Error(`Inbound delivery failed (${fallbackReason}) and queue binding unavailable`);
    }

    const { payload, payloadBytes } = buildQueuePayload({
      to: message.to,
      rawBytes,
      reason: fallbackReason,
    });

    if (payloadBytes + QUEUE_METADATA_OVERHEAD_BYTES > MAX_QUEUE_MESSAGE_BYTES) {
      console.error(
        `Email payload (${payloadBytes} bytes) exceeds 128 KB queue message limit`
      );
      throw new Error(
        `Inbound delivery failed (${fallbackReason}) and payload exceeds 128 KB queue limit`
      );
    }

    await env.INBOUND_EMAIL_QUEUE.send(payload);
    return { queued: true, reason: fallbackReason };
  },

  async queue(batch, env, ctx) {
    const queueTimeoutMs = resolveTimeoutMs(
      env?.QUEUE_FETCH_TIMEOUT_MS,
      DEFAULT_QUEUE_TIMEOUT_MS
    );

    for (const msg of batch.messages) {
      if (!env?.BACKEND_INBOUND_URL || !env?.INBOUND_EMAIL_SECRET) {
        console.error("Queue consumer missing backend URL or secret configuration");
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
        continue;
      }

      const body = msg.body;
      if (!body?.to || !body?.rawBase64) {
        console.error("Queue message missing required fields; retrying for DLQ capture");
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
        continue;
      }

      let rawBytes;
      try {
        rawBytes = base64ToUint8Array(body.rawBase64);
      } catch {
        console.error("Queue message has invalid base64 payload; retrying for DLQ capture");
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
        continue;
      }

      try {
        const result = await postRawEmailToBackend({
          url: env.BACKEND_INBOUND_URL,
          secret: env.INBOUND_EMAIL_SECRET,
          to: body.to,
          rawBytes,
          timeoutMs: queueTimeoutMs,
        });

        if (result.ok) {
          msg.ack();
          continue;
        }

        // Do not silently acknowledge 401/403/4xx or 5xx/429; retry so unresolved errors move to DLQ.
        console.error(`Queue inbound delivery failed with HTTP ${result.status}`);
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
      } catch (err) {
        const kind = err.name === "AbortError" ? "timeout" : "network_error";
        console.error(`Queue inbound delivery error (${kind})`);
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
      }
    }
  },
};
