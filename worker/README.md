# Celebrare Cloudflare Email Worker

Receives forwarded Slice Bank payment notification emails via Cloudflare Email Routing and forwards the **exact unmodified raw MIME bytes** (`message.raw`) over HTTPS `POST` to the Express backend (`POST /api/inbound-email`), with a Cloudflare Queue fallback for transient backend outages.

## Architecture (Direct Fast-Path + Queue Fallback)

1. Photographer's Gmail forwards Slice credit emails (`noreply@slice.bank.in`) to `<inboxAlias>@ronitsinha.site`.
2. Cloudflare Email Routing (Catch-All rule) routes `<inboxAlias>@ronitsinha.site` to this Email Worker.
3. **Direct fast-path (`email()`)**:
   - Reads `message.raw` as an unmodified `Uint8Array` (no MIME parsing or rebuilding).
   - Attempts an immediate `POST` (`6s` default timeout) to `env.BACKEND_INBOUND_URL` with:
     - `Content-Type: message/rfc822`
     - `x-worker-secret: <INBOUND_EMAIL_SECRET>`
     - `x-email-to: <message.to>`
   - On `2xx`, completes immediately without enqueuing.
4. **Durable Queue fallback**:
   - If the direct `POST` hits HTTP `5xx`, `429`, a timeout, or a network failure, `email()` encodes the raw MIME bytes as base64, verifies the payload fits Cloudflare's **128 KB** queue message limit, and enqueues it to `INBOUND_EMAIL_QUEUE` (`celebrare-inbound-emails`).
   - Oversized emails (>128 KB encoded) or failed `send()` calls throw an Error rather than being silently dropped.
5. **Queue consumer (`queue()`)**:
   - Decodes the base64 back to the exact original `Uint8Array` bytes and `POST`s them to `BACKEND_INBOUND_URL`.
   - Calls `msg.ack()` on `2xx` (including backend duplicate-UTR `200` idempotent responses).
   - Calls `msg.retry({ delaySeconds: 15 })` on transient errors (`429`, `5xx`, timeout, network failure) and on configuration/auth failures (`401`/`403`) so messages are never silently lost and move to `celebrare-inbound-emails-dlq` after `max_retries = 20`.

## Required Configuration & Secrets

- **Worker variables (`worker/wrangler.toml`)**:
  - `BACKEND_INBOUND_URL`: Full public HTTPS URL of the backend endpoint (e.g. `https://api.yourdomain.com/api/inbound-email`).
  - `DIRECT_FETCH_TIMEOUT_MS`: Direct fast-path timeout in milliseconds (default `"6000"`).
- **Worker secret (NEVER put in `wrangler.toml`)**:
  - `INBOUND_EMAIL_SECRET`: Set via Wrangler CLI:
    ```bash
    cd worker
    npx wrangler secret put INBOUND_EMAIL_SECRET
    ```
- **Cloudflare Queues**:
  - `celebrare-inbound-emails` (primary queue)
  - `celebrare-inbound-emails-dlq` (Dead Letter Queue)
- **Backend environment (`server/.env`)**:
  - Set `WORKER_SECRET` (or `INBOUND_EMAIL_SECRET`) to the exact same value as the Worker's `INBOUND_EMAIL_SECRET`.
  - Set `INBOX_DOMAIN=ronitsinha.site` to match your Cloudflare-managed email domain.
  - Set `DKIM_MODE=on` for cryptographic DKIM verification.

## Deployment Steps (Manual)

1. Authenticate Wrangler with your Cloudflare account:
   ```bash
   npx wrangler login
   ```
2. Create the Cloudflare Queues:
   ```bash
   npx wrangler queues create celebrare-inbound-emails
   npx wrangler queues create celebrare-inbound-emails-dlq
   ```
3. Update `BACKEND_INBOUND_URL` in `worker/wrangler.toml` to your public HTTPS backend URL.
4. Configure the secret:
   ```bash
   cd worker
   npx wrangler secret put INBOUND_EMAIL_SECRET
   ```
5. Deploy the Worker:
   ```bash
   cd worker
   npx wrangler deploy
   ```

## Cloudflare Email Routing Setup (Manual Dashboard Steps)

1. Add `ronitsinha.site` to your Cloudflare account and activate its DNS nameservers.
2. Open **Email → Email Routing → Overview** and click **Enable Email Routing** so Cloudflare creates the required `MX` and `SPF` DNS records.
3. Open **Email → Email Routing → Routing Rules → Catch-all address**:
   - Enable the **Catch-all** rule (required because each photographer receives a dynamic `ph_<hex>@ronitsinha.site` address).
   - Set **Action** to **Send to a Worker**.
   - Choose `celebrare-email-worker` and save.

## Local Testing

Run Worker unit tests:
```bash
cd worker
npm test
```

Run backend + Worker integration tests (including `DKIM_MODE=on` against `server/fixtures/slice-sample.eml`):
```bash
cd server
node --test tests/workerInbound.test.js
```

## Verifying Slice DKIM Survival After Forwarding

1. Ensure `DKIM_MODE=on` is set in `server/.env` and photographer `bankDomains` contains `["slice.bank.in"]`.
2. Send/forward a real Slice UPI credit alert through your configured Gmail forwarding filter to a photographer's `ph_<hex>@ronitsinha.site` address.
3. Confirm in backend responses/logs that `verifyDkim()` passes with `domain: "slice.bank.in"` (meaning neither Gmail forwarding nor the Worker/Queue altered the signed headers/body).
4. Monitor `npx wrangler tail` and inspect `celebrare-inbound-emails-dlq` in the Cloudflare Dashboard for any unprocessable messages.
