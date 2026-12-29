import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const ENV = {
  EVENT_ID: "event-123",
  SUPABASE_URL: "https://supabase.example",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
  RESEND_API_KEY: "resend-test",
  RESEND_FROM_EMAIL: "tickets@example.test",
  WEBHOOK_SECRET: "webhook-secret",
  ADMIN_SEATING_KEY: "admin-secret",
};

function registration(overrides = {}) {
  return {
    uid: "TEDX-0001",
    name: "Test Attendee",
    email: "attendee@example.test",
    event_id: ENV.EVENT_ID,
    status: "approved",
    email_sent: false,
    ticket_token: "a".repeat(64),
    checked_in: false,
    seat_number: "A1",
    ...overrides,
  };
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setupFetch({ row = registration(), resendStatus = 200, emailPatchRows = null } = {}) {
  let resendCalls = 0;
  let emailPatchCalls = 0;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.hostname === "supabase.example") {
      if (init.method === "PATCH" && url.pathname.endsWith("/registrations")) {
        if (url.searchParams.has("checked_in")) {
          const shouldUpdate = row.checked_in === false &&
            url.searchParams.get("ticket_token") === `eq.${row.ticket_token}`;
          if (!shouldUpdate) return response([]);
          row.checked_in = true;
          row.checked_in_at = "2026-12-29T00:00:00.000Z";
          return response([{ uid: row.uid, name: row.name, seat_number: row.seat_number, checked_in_at: row.checked_in_at }]);
        }
        if (url.searchParams.has("email_sent")) {
          emailPatchCalls++;
          const rows = emailPatchRows ?? (row.email_sent === false
            ? [{ uid: row.uid, email_sent: true }]
            : []);
          if (rows.length) row.email_sent = true;
          return response(rows);
        }
      }
      if (init.method !== "PATCH") {
        return response([{
          uid: row.uid, name: row.name, seat_number: row.seat_number,
          checked_in: row.checked_in, ticket_token: row.ticket_token,
          checked_in_at: row.checked_in_at,
        }]);
      }
    }
    if (url.hostname === "api.resend.com") {
      resendCalls++;
      return response({ id: "email-test-id" }, resendStatus);
    }
    throw new Error(`Unexpected fetch target: ${url.href}`);
  };
  return {
    calls,
    get resendCalls() { return resendCalls; },
    get emailPatchCalls() { return emailPatchCalls; },
  };
}

function checkinRequest(payload) {
  return new Request("https://worker.example/checkin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

test("valid QR check-in is accepted and updates the row", async () => {
  const row = registration();
  setupFetch({ row });
  const res = await worker.fetch(checkinRequest({
    uid: row.uid, token: row.ticket_token, event_id: row.event_id,
  }), ENV);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "checked_in");
  assert.equal(row.checked_in, true);
});

test("wrong QR token is rejected", async () => {
  const row = registration();
  setupFetch({ row });
  const res = await worker.fetch(checkinRequest({
    uid: row.uid, token: "wrong-token", event_id: row.event_id,
  }), ENV);
  assert.equal(res.status, 401);
});

test("wrong event is rejected before database lookup", async () => {
  const row = registration();
  const mock = setupFetch({ row });
  const res = await worker.fetch(checkinRequest({
    uid: row.uid, token: row.ticket_token, event_id: "other-event",
  }), ENV);
  assert.equal(res.status, 403);
  assert.equal(mock.calls.length, 0);
});

test("duplicate check-in is rejected", async () => {
  const row = registration({ checked_in: true });
  setupFetch({ row });
  const res = await worker.fetch(checkinRequest({
    uid: row.uid, token: row.ticket_token, event_id: row.event_id,
  }), ENV);
  assert.equal(res.status, 409);
});

test("simultaneous scans allow only one atomic check-in", async () => {
  const row = registration();
  setupFetch({ row });
  const payload = { uid: row.uid, token: row.ticket_token, event_id: row.event_id };
  const [first, second] = await Promise.all([
    worker.fetch(checkinRequest(payload), ENV),
    worker.fetch(checkinRequest(payload), ENV),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal(row.checked_in, true);
});

test("webhook rejects a missing or incorrect secret", async () => {
  const mock = setupFetch();
  const req = new Request("https://worker.example/webhook/send-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-webhook-secret": "bad-secret" },
    body: JSON.stringify({ record: registration() }),
  });
  const res = await worker.fetch(req, ENV);
  assert.equal(res.status, 401);
  assert.equal(mock.resendCalls, 0);
});

test("Resend failure leaves email_sent false", async () => {
  const row = registration();
  const mock = setupFetch({ row, resendStatus: 500 });
  const req = new Request("https://worker.example/webhook/send-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-webhook-secret": ENV.WEBHOOK_SECRET },
    body: JSON.stringify({ record: row }),
  });
  const res = await worker.fetch(req, ENV);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "failed_resend");
  assert.equal(row.email_sent, false);
  assert.equal(mock.emailPatchCalls, 0);
});

test("Resend rate limit leaves email pending", async () => {
  const row = registration();
  const mock = setupFetch({ row, resendStatus: 429 });
  const req = new Request("https://worker.example/webhook/send-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-webhook-secret": ENV.WEBHOOK_SECRET },
    body: JSON.stringify({ record: row }),
  });
  const res = await worker.fetch(req, ENV);
  assert.equal(res.status, 202);
  assert.equal((await res.json()).status, "queued_rate_limit");
  assert.equal(row.email_sent, false);
  assert.equal(mock.emailPatchCalls, 0);
});

test("email status is marked sent only when exactly one intended row is returned", async () => {
  const row = registration();
  const mock = setupFetch({ row, emailPatchRows: [] });
  const req = new Request("https://worker.example/webhook/send-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-webhook-secret": ENV.WEBHOOK_SECRET },
    body: JSON.stringify({ record: row }),
  });
  const res = await worker.fetch(req, ENV);
  assert.equal((await res.json()).status, "sent_status_unconfirmed");
  assert.equal(mock.emailPatchCalls, 1);
});

test("ticket email uses a locally generated QR attachment, not an external QR URL", async () => {
  const row = registration();
  const mock = setupFetch({ row });
  const req = new Request("https://worker.example/webhook/send-ticket", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-webhook-secret": ENV.WEBHOOK_SECRET },
    body: JSON.stringify({ record: row }),
  });
  await worker.fetch(req, ENV);
  const resendCall = mock.calls.find(({ url }) => url.hostname === "api.resend.com");
  assert.ok(resendCall);
  const body = JSON.parse(resendCall.init.body);
  assert.match(body.html, /cid:ticket-qr/);
  assert.equal(body.attachments.length, 1);
  assert.equal(body.attachments[0].content_id, "ticket-qr");
  assert.equal(body.html.includes("qrserver.com"), false);
  assert.equal(resendCall.url.hostname, "api.resend.com");
});
