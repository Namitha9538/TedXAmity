# TEDxAmity Module 2 Ticketing Worker

Cloudflare Worker for approved-ticket email delivery and QR check-in.

## Routes

- `GET /api/health` — liveness check.
- `POST /webhook/send-ticket` — Supabase INSERT/UPDATE webhook. Requires
  `x-webhook-secret`. Processes only the configured event, `status=approved`,
  and `email_sent=false`.
- `POST /checkin` — scanner endpoint. Send the decoded QR JSON payload:
  `{"uid":"...","token":"...","event_id":"..."}`.
- `GET /checkin/:uid?token=...` — compatibility endpoint for scanners that
  construct a URL after decoding the QR.
- `POST /api/admin/resend-pending` — manual retry, requires `x-admin-key`.
- Scheduled retry — daily at 01:00 UTC.

Ticket QR images are generated inside the Worker and attached inline to the email; the ticket token is not sent to a third-party QR image service. Email delivery is marked complete only when Supabase returns exactly one updated registration row. If Resend accepts the email but that confirmation fails, the Worker reports `sent_status_unconfirmed`; its stable Resend idempotency key is intended to make a retry safer.

Check-in validates the event and ticket token, then conditionally updates
`checked_in=false` to `checked_in=true` and sets `checked_in_at`. Repeated
or concurrent scans are rejected. Existing attendance rows are not reset.

## Local development

Install Node.js, then:

```sh
npm install
cp .dev.vars.example .dev.vars
# Fill local secrets in .dev.vars; never commit it.
npm run check
npm test
npm run dev
```

Check `http://localhost:8787/api/health`.

Example local `.dev.vars`:

```dotenv
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=replace-me
RESEND_API_KEY=re_xxxxxxxxx
RESEND_FROM_EMAIL=TEDxAmity <tickets@your-verified-domain.example>
WEBHOOK_SECRET=replace-me
ADMIN_SEATING_KEY=replace-me
```

## Supabase webhook

Configure the database webhook to POST INSERT and UPDATE events to
`/webhook/send-ticket`, with the header `x-webhook-secret` matching
`WEBHOOK_SECRET`. The Worker reads the row from `payload.record`.

## Resend and account migration

Set `RESEND_API_KEY` as a secret and `RESEND_FROM_EMAIL` as a variable in
the target Cloudflare account. The sender domain must be verified in that
Resend account. Requests are sequential; a 429 stops the batch and leaves the
row pending for the next scheduled/manual retry. A stable idempotency key is
sent per event and UID to reduce duplicate sends when the database update fails.

## Deployment handoff

Deployment is intentionally not performed here. The deploying owner should
configure Worker variables/secrets and the Supabase webhook in their own
accounts, then run a controlled smoke test before enabling production traffic.

## Automated tests

Run `npm test` from this directory. Tests use mocked Supabase and Resend HTTP responses; they do not connect to production services or send real attendee email. They cover successful, invalid, wrong-event, duplicate and simultaneous check-ins, webhook authentication, Resend failure/rate limiting, email-status confirmation, and local QR attachment generation.
