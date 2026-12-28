/**
 * TEDxAmityUniversityBengaluru — Module 2 Cloudflare Worker
 * Routes:
 *   POST /webhook/send-ticket       -> Supabase INSERT/UPDATE webhook
 *   GET  /checkin/:uid              -> Gate QR check-in
 *   POST /api/admin/resend-pending  -> Manual retry for unsent/rate-limited emails
 *   GET  /api/health                -> Health check
 * Cron:
 *   Daily at 01:00 UTC              -> Auto-retry approved rows where email_sent = false
 */

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function isPaymentConfirmed(row) {
  const status = String(row.status || "").toLowerCase();
  return ["approved", "paid", "confirmed", "completed"].includes(status);
}

/**
 * Matches backend/reservations.py QR payload:
 * {"uid":"...","token":"...","event_id":"..."}
 */
function buildQrPayload(reg, env) {
  return JSON.stringify({
    uid: reg.uid,
    token: reg.ticket_token || "",
    event_id: reg.event_id || env.EVENT_ID,
  });
}

function buildQrImageUrl(reg, env) {
  if (reg.qr_ticket_url) return reg.qr_ticket_url;
  const payload = encodeURIComponent(buildQrPayload(reg, env));
  return `https://api.qrserver.com/v1/create-qr-code/?size=330x330&data=${payload}`;
}

function buildTicketHtml(reg, qrImageUrl) {
  const seatLabel = reg.seat_number || "ALLOTTED";
  return `
    <div style="background:#0b0b0b;color:#f5f5f5;font-family:Arial,sans-serif;padding:24px;border-radius:12px;max-width:520px;margin:auto;border:1px solid #262626;">
      <h2 style="color:#e62b1e;margin-top:0;">TEDxAmityUniversityBengaluru</h2>
      <p>Hi <strong>${reg.name || "Attendee"}</strong>,</p>
      <p>Your registration is confirmed! Show this QR code at the entry gate.</p>
      <div style="text-align:center;background:#141414;padding:20px;border-radius:10px;margin:20px 0;">
        <img src="${qrImageUrl}" alt="TEDx QR Ticket" width="240" height="240" style="border-radius:8px;background:#fff;padding:8px;" />
        <p style="font-family:monospace;color:#e62b1e;font-size:16px;margin:12px 0 4px;">${reg.uid}</p>
        <p style="color:#a3a3a3;font-size:13px;margin:0;">Seat Status: ${seatLabel}</p>
      </div>
      <p style="color:#a3a3a3;font-size:12px;">Please keep this email handy on your phone during check-in.</p>
    </div>
  `;
}

async function supabaseFetch(env, path, options = {}) {
  const url = `${env.SUPABASE_URL}/rest/v1/${path}`;
  return fetch(url, {
    ...options,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
}

async function sendSingleTicket(env, reg) {
  if (!reg.email || !reg.uid) {
    return { uid: reg.uid, status: "skipped_missing_fields" };
  }
  if (!isPaymentConfirmed(reg)) {
    return { uid: reg.uid, status: "skipped_unconfirmed_payment" };
  }
  if (reg.email_sent) {
    return { uid: reg.uid, status: "already_sent" };
  }

  const qrImageUrl = buildQrImageUrl(reg, env);
  const resendResp = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL || "onboarding@resend.dev",
      to: [reg.email],
      subject: `Your TEDxAmityUniversityBengaluru Ticket — ${reg.uid}`,
      html: buildTicketHtml(reg, qrImageUrl),
    }),
  });

  if (resendResp.status === 429) {
    // Free-tier daily/rate limit reached: leave email_sent = false so manual/cron retry picks it up
    return { uid: reg.uid, status: "queued_rate_limit" };
  }

  if (!resendResp.ok) {
    const errText = await resendResp.text();
    return { uid: reg.uid, status: "failed", error: errText };
  }

  // Mark email_sent = true in Supabase
  await supabaseFetch(env, `registrations?uid=eq.${encodeURIComponent(reg.uid)}`, {
    method: "PATCH",
    body: JSON.stringify({
      email_sent: true,
      email_sent_at: new Date().toISOString(),
    }),
  });

  return { uid: reg.uid, status: "sent" };
}

async function sendPendingBatch(env) {
  const res = await supabaseFetch(
    env,
    `registrations?event_id=eq.${encodeURIComponent(env.EVENT_ID)}&email_sent=eq.false&select=*`
  );
  if (!res.ok) {
    return { status: "error", message: "Failed to fetch pending registrations" };
  }
  const rows = await res.json();
  const results = [];
  let rateLimited = false;

  for (const reg of rows) {
    if (!isPaymentConfirmed(reg)) continue;
    const outcome = await sendSingleTicket(env, reg);
    results.push(outcome);
    if (outcome.status === "queued_rate_limit") {
      rateLimited = true;
      break; // Stop immediately after hitting 429
    }
  }

  return {
    status: rateLimited ? "paused_rate_limit" : "ok",
    processed: results.length,
    rate_limited: rateLimited,
    results,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({ status: "ok", runtime: "cloudflare-worker" });
    }

    // Supabase Database Webhook
    if (pathname === "/webhook/send-ticket" && request.method === "POST") {
      if (env.WEBHOOK_SECRET) {
        const incomingSecret = request.headers.get("x-webhook-secret");
        if (incomingSecret !== env.WEBHOOK_SECRET) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
      }
      const payload = await request.json();
      const record = payload.record || payload;
      const result = await sendSingleTicket(env, record);
      return jsonResponse(result, result.status === "queued_rate_limit" ? 202 : 200);
    }

    // Manual retry trigger for Resend free-tier queue
    if (pathname === "/api/admin/resend-pending" && request.method === "POST") {
      if (env.ADMIN_SEATING_KEY) {
        const adminKey = request.headers.get("x-admin-key");
        if (adminKey !== env.ADMIN_SEATING_KEY) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
      }
      const summary = await sendPendingBatch(env);
      return jsonResponse(summary);
    }

    // Gate QR Check-in
    if (pathname.startsWith("/checkin/") && request.method === "GET") {
      const uid = decodeURIComponent(pathname.replace("/checkin/", "").trim());
      if (!uid) return jsonResponse({ error: "Missing UID" }, 400);

      const getRes = await supabaseFetch(env, `registrations?uid=eq.${encodeURIComponent(uid)}&select=*`);
      const rows = await getRes.json();
      if (!rows.length) return jsonResponse({ error: "Ticket not found", uid }, 404);

      const reg = rows[0];
      if (!reg.checked_in) {
        await supabaseFetch(env, `registrations?uid=eq.${encodeURIComponent(uid)}`, {
          method: "PATCH",
          body: JSON.stringify({ checked_in: true }),
        });
      }
      return jsonResponse({
        status: "checked_in",
        uid: reg.uid,
        name: reg.name,
        seat_number: reg.seat_number || "ALLOTTED",
      });
    }

    return jsonResponse({ error: "Not found" }, 404);
  },

  // Automatic daily retry after Resend free-tier quota resets
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sendPendingBatch(env));
  },
};