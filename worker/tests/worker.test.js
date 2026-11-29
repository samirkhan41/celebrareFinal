import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../index.js";
import {
  uint8ArrayToBase64,
  base64ToUint8Array,
  MAX_QUEUE_MESSAGE_BYTES,
  QUEUE_RETRY_DELAY_SECONDS,
} from "../helpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const originalFetch = globalThis.fetch;

const makeStreamFromBytes = (bytes) =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

const SAMPLE_RAW = Buffer.from(
  "From: noreply@slice.bank.in\r\n" +
    "To: ph_abc123@example.com\r\n" +
    "Subject: Received =?UTF-8?Q?=E2=82=B92?= in your slice account\r\n" +
    "Content-Type: text/html; charset=utf-8\r\n" +
    "Content-Transfer-Encoding: quoted-printable\r\n\r\n" +
    "<p>You have received =E2=82=B92 via UPI in your slice bank account xx2345. Avl. Bal. =E2=82=B92.00</p>\r\n" +
    "<p>RRN:<br>767730334793</p>\r\n",
  "utf8"
);

const createMockQueue = (impl) => {
  const sent = [];
  return {
    sent,
    binding: {
      send: async (msg) => {
        if (impl) await impl(msg);
        sent.push(msg);
      },
    },
  };
};

describe("Part 7.2 — Cloudflare Email Worker + Queue Fallback Tests", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("1. Direct backend success (2xx) completes without enqueueing", async () => {
    const queue = createMockQueue();
    let captured = null;
    globalThis.fetch = async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({ result: "matched" }), { status: 200 });
    };

    const res = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );

    assert.deepEqual(res, { result: "matched" });
    assert.equal(queue.sent.length, 0);
    assert.equal(captured.options.headers["Content-Type"], "message/rfc822");
    assert.equal(captured.options.headers["x-worker-secret"], "secret-123");
    assert.equal(captured.options.headers["x-email-to"], "ph_abc123@example.com");
    assert.equal(Buffer.compare(Buffer.from(captured.options.body), SAMPLE_RAW), 0);
  });

  it("2. Backend HTTP 500 falls back to queue and returns normally", async () => {
    const queue = createMockQueue();
    globalThis.fetch = async () => new Response("Internal Error", { status: 500 });

    const res = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );

    assert.deepEqual(res, { queued: true, reason: "http_500" });
    assert.equal(queue.sent.length, 1);
    assert.equal(queue.sent[0].to, "ph_abc123@example.com");
    assert.equal(
      Buffer.compare(Buffer.from(base64ToUint8Array(queue.sent[0].rawBase64)), SAMPLE_RAW),
      0
    );
  });

  it("3. Backend HTTP 429 falls back to queue", async () => {
    const queue = createMockQueue();
    globalThis.fetch = async () => new Response("Rate Limited", { status: 429 });

    const res = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );

    assert.deepEqual(res, { queued: true, reason: "http_429" });
    assert.equal(queue.sent.length, 1);
  });

  it("4. Backend network failure falls back to queue", async () => {
    const queue = createMockQueue();
    globalThis.fetch = async () => {
      throw new Error("ECONNREFUSED");
    };

    const res = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );

    assert.deepEqual(res, { queued: true, reason: "network_error" });
    assert.equal(queue.sent.length, 1);
  });

  it("5. Direct fetch timeout falls back to queue", async () => {
    const queue = createMockQueue();
    globalThis.fetch = (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });

    const res = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        DIRECT_FETCH_TIMEOUT_MS: "25",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );

    assert.deepEqual(res, { queued: true, reason: "timeout" });
    assert.equal(queue.sent.length, 1);
  });

  it("6. Queue send failure causes email() handler to throw rather than silently dropping", async () => {
    const queue = createMockQueue(async () => {
      throw new Error("Queue service unavailable");
    });
    globalThis.fetch = async () => new Response("Down", { status: 503 });

    await assert.rejects(
      () =>
        worker.email(
          { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
          {
            BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
            INBOUND_EMAIL_SECRET: "secret-123",
            INBOUND_EMAIL_QUEUE: queue.binding,
          },
          {}
        ),
      /Queue service unavailable/
    );
  });

  it("7. Queue consumer calls msg.ack() on backend 2xx and forwards raw MIME bytes", async () => {
    let acked = 0;
    let retried = 0;
    let captured = null;

    globalThis.fetch = async (url, options) => {
      captured = { url, options };
      return new Response(JSON.stringify({ result: "matched" }), { status: 200 });
    };

    await worker.queue(
      {
        messages: [
          {
            body: {
              to: "ph_abc123@example.com",
              rawBase64: uint8ArrayToBase64(new Uint8Array(SAMPLE_RAW)),
            },
            ack: () => {
              acked += 1;
            },
            retry: () => {
              retried += 1;
            },
          },
        ],
      },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
      },
      {}
    );

    assert.equal(acked, 1);
    assert.equal(retried, 0);
    assert.equal(captured.options.headers["Content-Type"], "message/rfc822");
    assert.equal(captured.options.headers["x-worker-secret"], "secret-123");
    assert.equal(captured.options.headers["x-email-to"], "ph_abc123@example.com");
    assert.equal(Buffer.compare(Buffer.from(captured.options.body), SAMPLE_RAW), 0);
  });

  it("8. Queue consumer calls msg.retry({ delaySeconds: 15 }) on backend 500 (and on 401 auth errors)", async () => {
    for (const status of [500, 429, 401]) {
      let acked = 0;
      const retryCalls = [];
      globalThis.fetch = async () => new Response("Err", { status });

      await worker.queue(
        {
          messages: [
            {
              body: {
                to: "ph_abc123@example.com",
                rawBase64: uint8ArrayToBase64(new Uint8Array(SAMPLE_RAW)),
              },
              ack: () => {
                acked += 1;
              },
              retry: (opts) => {
                retryCalls.push(opts);
              },
            },
          ],
        },
        {
          BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
          INBOUND_EMAIL_SECRET: "secret-123",
        },
        {}
      );

      assert.equal(acked, 0, `Status ${status} must not be acked`);
      assert.deepEqual(retryCalls, [{ delaySeconds: QUEUE_RETRY_DELAY_SECONDS }]);
    }
  });

  it("9. Queue consumer calls msg.retry({ delaySeconds: 15 }) on network failure", async () => {
    let acked = 0;
    const retryCalls = [];
    globalThis.fetch = async () => {
      throw new Error("ECONNRESET");
    };

    await worker.queue(
      {
        messages: [
          {
            body: {
              to: "ph_abc123@example.com",
              rawBase64: uint8ArrayToBase64(new Uint8Array(SAMPLE_RAW)),
            },
            ack: () => {
              acked += 1;
            },
            retry: (opts) => {
              retryCalls.push(opts);
            },
          },
        ],
      },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
      },
      {}
    );

    assert.equal(acked, 0);
    assert.deepEqual(retryCalls, [{ delaySeconds: QUEUE_RETRY_DELAY_SECONDS }]);
  });

  it("10. Byte-for-byte MIME preservation across base64 encode/decode (all byte values 0..255 + >32KB)", () => {
    const raw = new Uint8Array(40_000);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = i % 256;
    }

    const encoded = uint8ArrayToBase64(raw);
    const decoded = base64ToUint8Array(encoded);
    assert.equal(decoded.byteLength, raw.byteLength);
    assert.equal(Buffer.compare(Buffer.from(decoded), Buffer.from(raw)), 0);
  });

  it("11. Oversized payload (>128 KB encoded) throws instead of calling queue.send or silently dropping", async () => {
    const queue = createMockQueue();
    const hugeRaw = new Uint8Array(MAX_QUEUE_MESSAGE_BYTES); // ~170 KB base64
    hugeRaw.fill(65);
    globalThis.fetch = async () => new Response("Down", { status: 500 });

    await assert.rejects(
      () =>
        worker.email(
          { to: "ph_abc123@example.com", raw: makeStreamFromBytes(hugeRaw) },
          {
            BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
            INBOUND_EMAIL_SECRET: "secret-123",
            INBOUND_EMAIL_QUEUE: queue.binding,
          },
          {}
        ),
      /exceeds 128 KB queue limit/
    );
    assert.equal(queue.sent.length, 0);
  });

  it("12. Duplicate UTR delivery after lost direct response is acked safely by queue consumer", async () => {
    const queue = createMockQueue();
    const seenUtrs = new Set();

    // Simulate: backend processed direct request (recorded UTR) but response timed out before reaching worker
    let callCount = 0;
    globalThis.fetch = async (_url, options) => {
      callCount += 1;
      const bodyStr = Buffer.from(options.body).toString("utf8");
      const rrn = bodyStr.match(/767730334793/)[0];
      if (callCount === 1) {
        seenUtrs.add(rrn);
        const err = new Error("Response lost / timed out");
        err.name = "AbortError";
        throw err;
      }
      if (seenUtrs.has(rrn)) {
        return new Response(
          JSON.stringify({ result: "rejected", reason: "duplicate utr" }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ result: "matched" }), { status: 200 });
    };

    const emailRes = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );
    assert.equal(emailRes.queued, true);
    assert.equal(queue.sent.length, 1);

    let acked = 0;
    await worker.queue(
      {
        messages: [
          {
            body: queue.sent[0],
            ack: () => {
              acked += 1;
            },
            retry: () => {
              assert.fail("Duplicate-UTR 200 response should be acked, not retried");
            },
          },
        ],
      },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
      },
      {}
    );
    assert.equal(acked, 1);
    assert.equal(seenUtrs.size, 1);
  });

  it("13. Missing INBOUND_EMAIL_SECRET fails closed without calling backend or queue", async () => {
    const queue = createMockQueue();
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    };

    await assert.rejects(
      () =>
        worker.email(
          { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
          {
            BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
            INBOUND_EMAIL_QUEUE: queue.binding,
          },
          {}
        ),
      /Missing INBOUND_EMAIL_SECRET/
    );
    assert.equal(fetchCalled, false);
    assert.equal(queue.sent.length, 0);
  });

  it("14. Worker source has no PaymentRequest, Transaction, or mongoose access", () => {
    const workerSrc = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
    const helpersSrc = fs.readFileSync(path.join(__dirname, "..", "helpers.js"), "utf8");
    for (const src of [workerSrc, helpersSrc]) {
      assert.doesNotMatch(src, /PaymentRequest/);
      assert.doesNotMatch(src, /Transaction/);
      assert.doesNotMatch(src, /mongoose/);
    }
  });

  it("15. Permanent HTTP 400 in queue consumer acks cleanly instead of retrying infinitely, while HTTP 502 enqueues and retries", async () => {
    const queue = createMockQueue();
    globalThis.fetch = async () =>
      new Response("502 @font-face { font-family: Roobert; }", { status: 502 });

    const direct502 = await worker.email(
      { to: "ph_abc123@example.com", raw: makeStreamFromBytes(new Uint8Array(SAMPLE_RAW)) },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
        INBOUND_EMAIL_QUEUE: queue.binding,
      },
      {}
    );
    assert.deepEqual(direct502, { queued: true, reason: "http_502" });
    assert.equal(queue.sent.length, 1);

    let acked = 0;
    let retried = 0;
    globalThis.fetch = async () => new Response('{"error":"to and raw required"}', { status: 400 });

    await worker.queue(
      {
        messages: [
          {
            attempts: 1,
            body: queue.sent[0],
            ack: () => {
              acked += 1;
            },
            retry: () => {
              retried += 1;
            },
          },
        ],
      },
      {
        BACKEND_INBOUND_URL: "https://api.example.com/api/inbound-email",
        INBOUND_EMAIL_SECRET: "secret-123",
      },
      {}
    );
    assert.equal(acked, 1);
    assert.equal(retried, 0);
  });
});
