import os
from datetime import datetime, timezone
from pathlib import Path
from dotenv import load_dotenv
from supabase import create_client, Client
import resend
from email_template import build_ticket_html

ROOT_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ROOT_DIR / "backend" / ".env")
load_dotenv(ROOT_DIR / ".env")

SUPABASE_URL = os.environ["SUPABASE_URL"]
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or os.environ["SUPABASE_SERVICE_KEY"]
resend.api_key = os.environ["RESEND_API_KEY"]

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

SENDER_EMAIL = os.environ.get("RESEND_FROM_EMAIL", "TEDx AUB <onboarding@resend.dev>")


def send_pending_qr_tickets(limit: int | None = 1):
    query = (
        supabase.table("registrations")
        .select("*")
        .eq("email_sent", False)
        .neq("qr_ticket_url", "")
        .order("created_at", desc=False)
    )
    if limit:
        query = query.limit(limit)

    registrations = query.execute().data or []
    if not registrations:
        print("No unsent QR tickets found in registrations.")
        return

    events_cache: dict[str, dict] = {}

    for reg in registrations:
        uid = reg.get("uid")
        email = reg.get("email")
        qr_url = reg.get("qr_ticket_url")

        if not uid or not email or not qr_url:
            print(f"Skipping incomplete record id={reg.get('id')}")
            continue

        event_id = reg.get("event_id")
        if event_id and event_id not in events_cache:
            ev_res = supabase.table("events").select("*").eq("id", event_id).execute()
            events_cache[event_id] = ev_res.data[0] if ev_res.data else {}

        event_info = events_cache.get(event_id, {})
        html_content = build_ticket_html(reg, event_info)

        try:
            resend.Emails.send({
                "from": SENDER_EMAIL,
                "to": [email],
                "subject": f"Your Official Ticket Pass ({uid}) — {event_info.get('title', 'TEDx AUB')}",
                "html": html_content,
            })

            supabase.table("registrations").update({
                "email_sent": True,
                "email_sent_at": datetime.now(timezone.utc).isoformat(),
            }).eq("uid", uid).execute()

            print(f"[SENT] {uid} -> {email}")
        except Exception as err:
            print(f"[FAILED] {uid} -> {email}: {err}")


if __name__ == "__main__":
    send_pending_qr_tickets(limit=1)