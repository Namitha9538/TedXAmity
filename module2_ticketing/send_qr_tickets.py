import os
from datetime import datetime, timezone
from pathlib import Path
from dotenv import load_dotenv
from supabase import create_client
import resend

# Load .env from root or backend/
for env_path in (Path(".env"), Path("backend/.env")):
    if env_path.exists():
        load_dotenv(env_path)

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_SERVICE_KEY")
RESEND_API_KEY = os.getenv("RESEND_API_KEY")
EVENT_ID = "537f4fae-882f-4d94-b0a9-9626bd40b047"  # Udbhav - TEDxAmityUniversityBengaluru

if not all([SUPABASE_URL, SUPABASE_KEY, RESEND_API_KEY]):
    raise RuntimeError("Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or RESEND_API_KEY in .env")

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
resend.api_key = RESEND_API_KEY


def build_ticket_html(row: dict) -> str:
    name = row.get("name", "Participant")
    uid = row.get("uid", "")
    qr_url = row.get("qr_ticket_url", "")
    seat = row.get("seat_number") or "To be allotted"
    category = (row.get("participant_category") or "General").upper()

    return f"""
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: auto; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden;">
      <div style="background: #e62b1e; color: #ffffff; padding: 20px 24px;">
        <h2 style="margin: 0; font-size: 20px;">TEDxAmityUniversityBengaluru — Udbhav</h2>
        <p style="margin: 4px 0 0; font-size: 13px; opacity: 0.9;">Official Entry E-Ticket</p>
      </div>
      <div style="padding: 24px; color: #111827;">
        <p style="margin-top: 0;">Hi <strong>{name}</strong>,</p>
        <p>Your registration for <strong>TEDxAmityUniversityBengaluru</strong> is confirmed! Present the QR code below at the registration desk for check-in.</p>
        <div style="text-align: center; margin: 24px 0; padding: 16px; background: #f9fafb; border-radius: 8px;">
          <img src="{qr_url}" alt="QR Ticket {uid}" width="200" height="200" style="display: block; margin: auto;" />
          <p style="margin: 12px 0 0; font-family: monospace; font-size: 15px; font-weight: bold;">{uid}</p>
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr><td style="padding: 6px 0; color: #6b7280;">Category</td><td style="padding: 6px 0; text-align: right; font-weight: bold;">{category}</td></tr>
          <tr><td style="padding: 6px 0; color: #6b7280;">Seat Number</td><td style="padding: 6px 0; text-align: right; font-weight: bold;">{seat}</td></tr>
        </table>
      </div>
    </div>
    """


def send_pending_tickets():
    resp = (
        supabase.table("registrations")
        .select("*")
        .eq("event_id", EVENT_ID)
        .eq("email_sent", False)
        .execute()
    )
    rows = resp.data or []
    print(f"Found {len(rows)} unsent registration(s) for event {EVENT_ID}.")

    for row in rows:
        uid = row.get("uid")
        recipient = row.get("email")
        if not recipient:
            print(f"Skipping {uid}: no email address.")
            continue

        try:
            email_res = resend.Emails.send({
                "from": "TEDxAmityUniversityBengaluru <onboarding@resend.dev>",
                "to": [recipient],
                "subject": f"Your TEDxAmityUniversityBengaluru E-Ticket ({uid})",
                "html": build_ticket_html(row),
            })
            supabase.table("registrations").update({
                "email_sent": True,
                "email_sent_at": datetime.now(timezone.utc).isoformat(),
            }).eq("id", row["id"]).execute()
            print(f"[SENT] {uid} -> {recipient} (Resend ID: {email_res.get('id')})")
        except Exception as exc:
            print(f"[FAILED] {uid} -> {recipient}: {exc}")


if __name__ == "__main__":
    send_pending_tickets()
