import { qrcode } from "qrcode-generator";

/**
 * TEDxAmityUniversityBengaluru — Module 2 Cloudflare Worker
 * Routes:
 *   POST /webhook/send-ticket       -> Supabase INSERT/UPDATE webhook
 *   GET  /checkin/:uid              -> Atomic, duplicate-safe gate check-in
 *   POST /api/admin/resend-pending  -> Manual retry for unsent emails
 *   GET  /api/health                -> Health check
 * Cron: daily at 01:00 UTC
 */

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function isEligibleTicket(row, env) {
  return Boolean(
    row &&
    row.event_id === env.EVENT_ID &&
    row.status === "approved" &&
    row.email_sent === false
  );
}

/**
 * Unified QR payload:
 * {"uid":"...","token":"...","event_id":"..."}
 */
function buildQrPayload(reg) {
  return JSON.stringify({
    uid: reg.uid,
    token: reg.ticket_token || "",
    event_id: reg.event_id,
  });
}

function buildQrAttachment(reg) {
  // Generate the QR image inside this Worker. The ticket token never appears
  // in a third-party image-service URL or request.
  const qr = qrcode(0, "M");
  qr.addData(buildQrPayload(reg));
  qr.make();
  const dataUrl = qr.createDataURL(6, 4);
  const separator = dataUrl.indexOf(",");
  if (separator < 0 || !dataUrl.startsWith("data:image/gif;base64,")) {
    throw new Error("QR image generation failed");
  }
  return {
    filename: `ticket-${reg.uid}.gif`,
    content: dataUrl.slice(separator + 1),
    content_type: "image/gif",
    content_id: "ticket-qr",
  };
}

function buildTicketHtml(reg) {
  const name = escapeHtml(reg.name || "Attendee");
  const uid = escapeHtml(reg.uid);
  const seatLabel = escapeHtml(reg.seat_number || "ALLOTTED");
  return `
    <div style="background:#0b0b0b;color:#f5f5f5;font-family:Arial,sans-serif;padding:24px;border-radius:12px;max-width:520px;margin:auto;border:1px solid #262626;">
      <h2 style="color:#e62b1e;margin-top:0;">TEDxAmityUniversityBengaluru</h2>
      <p>Hi <strong>${name}</strong>,</p>
      <p>Your registration is confirmed! Show this QR code at the entry gate.</p>
      <div style="text-align:center;background:#141414;padding:20px;border-radius:10px;margin:20px 0;">
        <img src="cid:ticket-qr" alt="TEDx QR Ticket" width="240" height="240" style="border-radius:8px;background:#fff;padding:8px;" />
        <p style="font-family:monospace;color:#e62b1e;font-size:16px;margin:12px 0 4px;">${uid}</p>
        <p style="color:#a3a3a3;font-size:13px;margin:0;">Seat Status: ${seatLabel}</p>
      </div>
      <p style="color:#a3a3a3;font-size:12px;">Please keep this email handy on your phone during check-in.</p>
    </div>
  `;
}

async function supabaseFetch(env, path, options = {}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Supabase configuration is missing");
  }
  const url = `${env.SUPABASE_URL.replace(/\/$/, "")}/rest/v1/${path}`;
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

async function ensureTicketToken(env, reg) {
  if (typeof reg.ticket_token === "string" && reg.ticket_token.length >= 32) {
    return reg.ticket_token;
  }

  // Generate once with a conditional UPDATE. Concurrent webhook deliveries
  // race safely: only one can fill a NULL token; the others read the winner.
  const generated = crypto.randomUUID() + crypto.randomUUID().replace(/-/g, "");
  const path = `registrations?uid=eq.${encodeURIComponent(reg.uid)}&event_id=eq.${encodeURIComponent(env.EVENT_ID)}&ticket_token=is.null&select=ticket_token`;
  const response = await supabaseFetch(env, path, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ticket_token: generated }),
  });

  if (!response.ok) {
    console.error("Supabase ticket-token PATCH failed", {
      uid: reg.uid,
      http_status: response.status,
      response: (await response.text()).slice(0, 1000),
    });
    return null;
  }

  const updated = await response.json();
  if (updated.length && updated[0].ticket_token) {
    reg.ticket_token = updated[0].ticket_token;
    return reg.ticket_token;
  }

  // Another concurrent request may have generated the token first.
  const lookup = await supabaseFetch(
    env,
    `registrations?uid=eq.${encodeURIComponent(reg.uid)}&event_id=eq.${encodeURIComponent(env.EVENT_ID)}&select=ticket_token`
  );
  if (!lookup.ok) {
    console.error("Supabase ticket-token lookup failed", {
      uid: reg.uid,
      http_status: lookup.status,
    });
    return null;
  }
  const rows = await lookup.json();
  reg.ticket_token = rows[0]?.ticket_token || null;
  return reg.ticket_token;
}

async function sendSingleTicket(env, reg) {
  if (!reg.email || !reg.uid) {
    console.log("Ticket email skipped: missing email or UID", { uid: reg.uid || null });
    return { uid: reg.uid, status: "skipped_missing_fields" };
  }
  if (!isEligibleTicket(reg, env)) {
    console.log("Ticket email skipped: row is not eligible", {
      uid: reg.uid,
      event_matches: reg.event_id === env.EVENT_ID,
      approved: reg.status === "approved",
      email_pending: reg.email_sent === false,
    });
    return { uid: reg.uid, status: "skipped_not_eligible" };
  }
  if (!env.RESEND_API_KEY) {
    console.error("Resend API key is not configured");
    return { uid: reg.uid, status: "failed_configuration" };
  }

  let ticketToken;
  try {
    ticketToken = await ensureTicketToken(env, reg);
  } catch (error) {
    console.error("Ticket token generation failed", {
      uid: reg.uid,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return { uid: reg.uid, status: "failed_ticket_token" };
  }
  if (!ticketToken) {
    console.error("Ticket email skipped: no persisted ticket token", { uid: reg.uid });
    return { uid: reg.uid, status: "failed_ticket_token" };
  }

  let qrAttachment;
  try {
    qrAttachment = buildQrAttachment(reg);
  } catch (error) {
    console.error("Local QR generation failed", {
      uid: reg.uid,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return { uid: reg.uid, status: "failed_qr_generation" };
  }

  let resendResp;
  try {
    resendResp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `ticket-email/${env.EVENT_ID}/${reg.uid}`,
      },
      body: JSON.stringify({
        from: env.RESEND_FROM_EMAIL || "onboarding@resend.dev",
        to: [reg.email],
        subject: `Your TEDxAmityUniversityBengaluru Ticket — ${reg.uid}`,
        html: buildTicketHtml(reg),
        attachments: [qrAttachment],
      }),
    });
  } catch (error) {
    console.error("Resend request failed", {
      uid: reg.uid,
      message: error instanceof Error ? error.message : "Unknown network error",
    });
    return { uid: reg.uid, status: "failed_resend_network" };
  }

  if (resendResp.status === 429) {
    console.error("Resend rate limit reached; ticket remains pending", { uid: reg.uid });
    return { uid: reg.uid, status: "queued_rate_limit" };
  }

  if (!resendResp.ok) {
    const errorText = await resendResp.text();
    console.error("Resend API returned an error", {
      uid: reg.uid,
      http_status: resendResp.status,
      response: errorText.slice(0, 1000),
    });
    return { uid: reg.uid, status: "failed_resend", http_status: resendResp.status };
  }

  let patchResp;
  try {
    patchResp = await supabaseFetch(
      env,
      `registrations?uid=eq.${encodeURIComponent(reg.uid)}&event_id=eq.${encodeURIComponent(env.EVENT_ID)}&email_sent=eq.false`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          email_sent: true,
          email_sent_at: new Date().toISOString(),
        }),
      }
    );
  } catch (error) {
    console.error("Supabase email status PATCH request failed", {
      uid: reg.uid,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return { uid: reg.uid, status: "sent_patch_failed" };
  }

  if (!patchResp.ok) {
    console.error("Supabase email status PATCH failed", {
      uid: reg.uid,
      http_status: patchResp.status,
      response: (await patchResp.text()).slice(0, 1000),
    });
    return { uid: reg.uid, status: "sent_patch_failed" };
  }

  let updatedRows;
  try {
    updatedRows = await patchResp.json();
  } catch (error) {
    console.error("Supabase email status PATCH returned invalid JSON", {
      uid: reg.uid,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return { uid: reg.uid, status: "sent_status_unconfirmed" };
  }

  if (!Array.isArray(updatedRows) || updatedRows.length !== 1 ||
      updatedRows[0]?.uid !== reg.uid || updatedRows[0]?.email_sent !== true) {
    console.error("Supabase email status update was not confirmed", {
      uid: reg.uid,
      updated_rows: Array.isArray(updatedRows) ? updatedRows.length : null,
    });
    return { uid: reg.uid, status: "sent_status_unconfirmed" };
  }

  console.log("Ticket email sent and Supabase status update confirmed", { uid: reg.uid });
  return { uid: reg.uid, status: "sent" };
}

async function sendPendingBatch(env) {
  let res;
  try {
    res = await supabaseFetch(
      env,
      `registrations?event_id=eq.${encodeURIComponent(env.EVENT_ID)}&status=eq.approved&email_sent=eq.false&select=*`
    );
  } catch (error) {
    console.error("Supabase pending-ticket fetch failed", {
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return { status: "error", message: "Failed to fetch pending registrations" };
  }

  if (!res.ok) {
    console.error("Supabase pending-ticket fetch returned an error", {
      http_status: res.status,
      response: (await res.text()).slice(0, 1000),
    });
    return { status: "error", message: "Failed to fetch pending registrations" };
  }

  const rows = await res.json();
  const results = [];
  let rateLimited = false;

  for (const reg of rows) {
    const outcome = await sendSingleTicket(env, reg);
    results.push(outcome);
    if (outcome.status === "queued_rate_limit") {
      rateLimited = true;
      break;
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

    if (pathname === "/webhook/send-ticket" && request.method === "POST") {
      if (!env.WEBHOOK_SECRET) {
        console.error("Webhook rejected: WEBHOOK_SECRET is not configured");
        return jsonResponse({ error: "Server configuration error" }, 500);
      }
      if (request.headers.get("x-webhook-secret") !== env.WEBHOOK_SECRET) {
        console.error("Webhook authentication failed");
        return jsonResponse({ error: "Unauthorized" }, 401);
      }

      let payload;
      try {
        payload = await request.json();
      } catch {
        console.error("Webhook rejected: invalid JSON payload");
        return jsonResponse({ error: "Invalid JSON payload" }, 400);
      }
      const record = payload?.record || payload;
      if (!isEligibleTicket(record, env)) {
        console.log("Webhook row skipped", {
          uid: record?.uid || null,
          event_matches: record?.event_id === env.EVENT_ID,
          approved: record?.status === "approved",
          email_pending: record?.email_sent === false,
        });
        return jsonResponse({ status: "skipped" });
      }

      const result = await sendSingleTicket(env, record);
      return jsonResponse(result, result.status === "queued_rate_limit" ? 202 : 200);
    }

    if (pathname === "/api/admin/resend-pending" && request.method === "POST") {
      if (!env.ADMIN_SEATING_KEY) {
        console.error("Admin resend rejected: ADMIN_SEATING_KEY is not configured");
        return jsonResponse({ error: "Server configuration error" }, 500);
      }
      if (request.headers.get("x-admin-key") !== env.ADMIN_SEATING_KEY) {
        console.error("Admin resend authentication failed");
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      return jsonResponse(await sendPendingBatch(env));
    }

    // QR scanners should POST the decoded JSON payload directly:
    // {"uid":"...","token":"...","event_id":"..."} to /checkin.
    // Legacy URL scanners may continue using GET /checkin/:uid?token=...
    if (
      (pathname === "/checkin" && request.method === "POST") ||
      (pathname.startsWith("/checkin/") && request.method === "GET")
    ) {
      let uid;
      let suppliedToken;
      if (request.method === "POST") {
        let qrPayload;
        try {
          qrPayload = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid QR JSON payload" }, 400);
        }
        if (qrPayload?.event_id !== env.EVENT_ID) {
          return jsonResponse({ error: "Ticket belongs to a different event" }, 403);
        }
        uid = typeof qrPayload?.uid === "string" ? qrPayload.uid.trim() : "";
        suppliedToken = typeof qrPayload?.token === "string" ? qrPayload.token : "";
      } else {
        try {
          uid = decodeURIComponent(pathname.slice("/checkin/".length).trim());
        } catch {
          return jsonResponse({ error: "Invalid UID" }, 400);
        }
        suppliedToken = url.searchParams.get("token") || "";
      }
      if (!uid) return jsonResponse({ error: "Missing UID" }, 400);

      let getRes;
      try {
        getRes = await supabaseFetch(
          env,
          `registrations?uid=eq.${encodeURIComponent(uid)}&event_id=eq.${encodeURIComponent(env.EVENT_ID)}&select=uid,name,seat_number,checked_in,ticket_token,checked_in_at`
        );
      } catch (error) {
        console.error("Supabase check-in lookup failed", {
          uid,
          message: error instanceof Error ? error.message : "Unknown error",
        });
        return jsonResponse({ error: "Check-in lookup failed" }, 500);
      }

      if (!getRes.ok) {
        console.error("Supabase check-in lookup returned an error", {
          uid,
          http_status: getRes.status,
          response: (await getRes.text()).slice(0, 1000),
        });
        return jsonResponse({ error: "Check-in lookup failed" }, 500);
      }

      const rows = await getRes.json();
      if (!rows.length) return jsonResponse({ error: "Ticket not found", uid }, 404);

      if (!suppliedToken || !rows[0].ticket_token ||
          suppliedToken.length !== rows[0].ticket_token.length ||
          suppliedToken !== rows[0].ticket_token) {
        console.error("Check-in token validation failed", { uid });
        return jsonResponse({ error: "Invalid ticket token" }, 401);
      }

      if (rows[0].checked_in === true) {
        return jsonResponse({ error: "Ticket already checked in", uid }, 409);
      }

      let patchRes;
      try {
        patchRes = await supabaseFetch(
          env,
          `registrations?uid=eq.${encodeURIComponent(uid)}&event_id=eq.${encodeURIComponent(env.EVENT_ID)}&ticket_token=eq.${encodeURIComponent(suppliedToken)}&checked_in=eq.false`,
          {
            method: "PATCH",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({
              checked_in: true,
              checked_in_at: new Date().toISOString(),
            }),
          }
        );
      } catch (error) {
        console.error("Supabase check-in PATCH request failed", {
          uid,
          message: error instanceof Error ? error.message : "Unknown error",
        });
        return jsonResponse({ error: "Check-in failed" }, 500);
      }

      if (!patchRes.ok) {
        console.error("Supabase check-in PATCH failed", {
          uid,
          http_status: patchRes.status,
          response: (await patchRes.text()).slice(0, 1000),
        });
        return jsonResponse({ error: "Check-in failed" }, 500);
      }

      const updatedRows = await patchRes.json();
      if (!updatedRows.length) {
        return jsonResponse({ error: "Ticket already checked in", uid }, 409);
      }

      return jsonResponse({
        status: "checked_in",
        uid: updatedRows[0].uid,
        name: updatedRows[0].name,
        seat_number: updatedRows[0].seat_number || "ALLOTTED",
        checked_in_at: updatedRows[0].checked_in_at,
      });
    }

    return jsonResponse({ error: "Not found" }, 404);
  },

  async scheduled(_event, env, ctx) {
    ctx.waitUntil(sendPendingBatch(env));
  },
};
