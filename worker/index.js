import {
  DEFAULT_DIRECT_TIMEOUT_MS,
  DEFAULT_QUEUE_TIMEOUT_MS,
  QUEUE_RETRY_DELAY_SECONDS,
  MAX_QUEUE_MESSAGE_BYTES,
  QUEUE_METADATA_OVERHEAD_BYTES,
  base64ToUint8Array,
  resolveTimeoutMs,
  isRetryableStatus,
  postRawEmailToBackend,
  buildQueuePayload,
} from "./helpers.js";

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
        mode: "direct",
        attempt: 1,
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

      const attempt = msg.attempts ?? 1;
      try {
        const result = await postRawEmailToBackend({
          url: env.BACKEND_INBOUND_URL,
          secret: env.INBOUND_EMAIL_SECRET,
          to: body.to,
          rawBytes,
          timeoutMs: queueTimeoutMs,
          mode: "queue",
          attempt,
        });

        if (result.ok) {
          msg.ack();
          continue;
        }

        // Permanent malformed-request errors cannot succeed on retry; ack so they don't loop.
        if (result.status === 400) {
          console.error(`Queue inbound delivery permanent HTTP 400 (attempt ${attempt}); acking`);
          msg.ack();
          continue;
        }

        // Retry 401/403/429/5xx cleanly up to max_retries before moving to DLQ.
        console.error(
          `Queue inbound delivery failed with HTTP ${result.status} (attempt ${attempt})`
        );
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
      } catch (err) {
        const kind = err.name === "AbortError" ? "timeout" : "network_error";
        console.error(`Queue inbound delivery error (${kind}, attempt ${attempt})`);
        msg.retry({ delaySeconds: QUEUE_RETRY_DELAY_SECONDS });
      }
    }
  },
};
