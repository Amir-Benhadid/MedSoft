# Private MedSoft diagnostic delivery

## What you need

1. A small Linux server/VPS with Docker Engine and Docker Compose, persistent storage and outbound HTTPS. An existing suitable server is enough; no new cloud account is required by the code.
2. A subdomain such as `support.your-domain.com`, with DNS pointing to that server. Permit inbound TCP 80 and 443. Caddy obtains and renews HTTPS certificates; do not expose port 8787 publicly.
3. An independent upload-only token for **each computer**, and a separate administrator token. Generate them locally; never paste credentials into chat, commit them, or put the administrator token in MedSoft.
4. **Optional email notifications:** a Resend account/API key, a verified sender domain/address and your receiving email address. Without these, reports still arrive and can be listed/downloaded securely, but no email is sent.
5. Clinic approval for technical-report transmission, the chosen hosting location and retention policy. Secure the server account, volume and backups; use encrypted disks if required by your organization.

No external service has been deployed, registered or contacted for this feature. Hosting/provider charges depend on your choices.

## Deploy the receiver

From the repository root, copy `support/.env.example` to `support/.env` and replace its placeholders. Generate a new value for **each** token with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

`SUPPORT_UPLOAD_TOKENS` is a comma-separated list (no spaces) of installation upload tokens. `SUPPORT_ADMIN_TOKEN` must be different. Configure `SUPPORT_DOMAIN` with a hostname only. For email, set all three of `RESEND_API_KEY`, `SUPPORT_EMAIL_FROM`, and `SUPPORT_EMAIL_TO`, or leave all three blank. Resend credentials stay on the receiver only. Restrict the environment file's permissions:

```bash
chmod 600 support/.env
docker compose --env-file support/.env -f support/compose.yaml up -d --build
docker compose --env-file support/.env -f support/compose.yaml ps
```

The container runs as a non-root user, with a read-only root filesystem. Only its private report volume is writable. The proxy is the only publicly published service. Keep Docker/Node/Caddy images updated; pin approved image digests for your production release process. Do not run multiple receiver replicas against the same storage: idempotency and rate limits assume one process.

If you already operate an HTTPS reverse proxy/managed Node host, the receiver can instead run with Node **22.18+ or 24+** via `pnpm support:start`. Set `SUPPORT_DATA_DIR` to a dedicated writable private directory and the same token/email variables. It listens on loopback port 8787 by default. Never deploy it publicly over plain HTTP.

## Configure each MedSoft computer

Install the updated MedSoft build. Press **Ctrl+Shift+L** to open `logs`, go up one directory to MedSoft's user-data directory, and create **`support-config.json`** using `support/support-config.example.json`:

```json
{
  "endpoint": "https://support.your-domain.com/reports",
  "uploadToken": "THIS_COMPUTERS_UNIQUE_UPLOAD_ONLY_TOKEN"
}
```

Use one token from the receiver's list for this computer. Protect this file with user-only permissions/ACLs (`chmod 600` on Linux/macOS). These credentials can upload reports but cannot read any stored report. Do not bundle a shared credential into the installer. The configuration is read by Electron's main process, never passed to React or exposed through the application's LAN API.

Managed installations may use `MEDSOFT_SUPPORT_URL` and `MEDSOFT_SUPPORT_TOKEN` environment variables instead. If either is set, both are required and override the file. Configuration is read on each send/retry; no restart is required for file changes.

## Sending, retries and withdrawing consent

Use **Aide → Envoyer un diagnostic…**, or **Ctrl+Shift+D**. On Windows/Linux, press **Alt** to reveal an auto-hidden application menu if necessary. The native dialog displays the destination and requires explicit agreement before preparing a new report. Cancel sends nothing new. Background retries send **only previously consented reports**, not ongoing telemetry.

Each report contains at most the latest **1,000 valid diagnostic events / 1 MiB**, rebuilt through an allowlist. It includes versions, timestamps, session/request IDs, outcomes, durations, numeric consultation-type IDs and relevant workflow states. It does not copy the database, screenshots, patient IDs/names, clinical notes, raw exception messages, tokens, request bodies or responses. These are operational logs, not a medical audit trail or a recording of every click. Host-executed LAN operations are logged on the host: send a report from the doctor host and, when useful, the affected secretary computer.

At most **five** consented report copies are retained in `support-outbox` (roughly 5 MiB plus small metadata). Original local logs remain capped at 10 MiB separately. Failed network/5xx/408/429 uploads retry while the app runs, starting at five minutes and backing off up to an hour. Credentials and other permanent 4xx failures require a manual retry after correction. Acknowledgements must match the report ID before the queued copy is deleted. The receiver deduplicates retries per installation token and report ID.

Queued reports expire after seven days and are removed on the next running-app cleanup. Copies are **never** silently redirected when the endpoint changes. Use the same dialog to retry pending copies or delete them to withdraw consent, including when configuration is missing. Deletion cannot recall a report already received or cancel a request already in flight. The receiver operator must delete an already received report if necessary.

## Receiving and reading reports

With email configured, a newly accepted report triggers a best-effort notification through Resend containing **only a report reference**. A failed notification does not discard the report; a fixed warning appears in receiver logs. There is no email retry queue or browser dashboard in this version. Use the authenticated list endpoint to check reports if notifications are unavailable.

Store the administrator credential in your secure local environment as `SUPPORT_ADMIN_TOKEN` (not in the desktop app), then use:

```bash
curl --fail -H "Authorization: Bearer $SUPPORT_ADMIN_TOKEN" https://support.your-domain.com/reports
curl --fail -H "Authorization: Bearer $SUPPORT_ADMIN_TOKEN" https://support.your-domain.com/reports/REPORT_HANDLE
```

The first command returns handles; replace `REPORT_HANDLE` in the second with one returned value. There are no anonymous download links. Use a private administrative terminal and avoid copying report contents into public issue trackers. Rotate a compromised token by replacing it in `support/.env`, recreating the receiver, and updating the affected installation; unaffected computers need no new token. Keep the administrator token separate from all upload tokens.

## Limits and protocol

- `POST /reports`: per-installation bearer token; `application/json`, no compression, schema version 1, maximum 1 MiB/1,000 events. Response `201` for a new report or `200` for a duplicate: `{"received":true,"reportId":"UUID"}`. Unknown/sensitive fields are rejected with `422`; `401`, `413`, `415`, `429`, `503` indicate authorization, size, format, rate or storage errors. No request contents or credentials are logged.
- `GET /reports` and `GET /reports/:handle`: separate administrator bearer token. No CORS access, cookies or browser dashboard. `GET /health` exposes only an availability boolean.
- Default receiver limits: 20 upload attempts/hour/installation, four simultaneous uploads, 100 stored reports (up to roughly 100 MiB), 14-day retention. Old reports are pruned on uploads/listing and hourly housekeeping; expiration is enforced on downloads. Rate limits are in memory and reset when the receiver restarts. Use upstream abuse protection if the public endpoint is attacked.
- Storage is local to the receiver's persistent volume, not a clinical database or cloud bucket. Acknowledgement confirms storage, **not email delivery**. Maintain backups only if needed, with their own access controls and retention; backups are not deleted by the receiver's retention job.

## Verification

```bash
pnpm test src/tests/unit/electron/support-contract.test.ts src/tests/unit/electron/support-upload.test.ts src/tests/unit/electron/support-dialog.test.ts
pnpm support:test
```

Tests cover the shared contract, consent decisions, filtered collection, offline retry/idempotency, queue limits/expiry, destination changes, authentication, size/rate/storage limits and compiled-client-to-real-receiver delivery over a test-only loopback adapter. Public HTTPS certificates, actual email delivery and native desktop/menu behavior still need a deployment smoke test with your credentials.
