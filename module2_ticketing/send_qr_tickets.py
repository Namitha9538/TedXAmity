import os
import time
from datetime import datetime, timezone
from pathlib import Path
from dotenv import load_dotenv
from supabase import create_client
import resend

for env_path in (Path(".env"), Path("backend/.env")):
    if env_path.exists():
        load_dotenv(env_path)

SUPABASE_URL = os.getenv("SUPABASE_URL")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_SERVICE_KEY")
RESEND_API_KEY = os.getenv("RESEND_API_KEY")
RESEND_FROM_EMAIL = os.getenv(
    "RESEND_FROM_EMAIL",
    "TEDxAmityUniversityBengaluru <onboarding@resend.dev>",
)
WEBSITE_URL = os.getenv("WEBSITE_URL", "https://tedx-amity-bengaluru.preview.emergentagent.com")

if not all([SUPABASE_URL, SUPABASE_KEY, RESEND_API_KEY]):
    raise RuntimeError("Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or RESEND_API_KEY in .env")

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)
resend.api_key = RESEND_API_KEY


def get_active_event_details(event_id: str | None = None) -> dict:
    """Automatically detects the active event from Supabase's active_events table."""
    details = {
        "id": event_id or os.getenv("EVENT_ID"),
        "title": "TEDxAmityUniversityBengaluru",
        "theme": "Official Digital Entry Pass",
        "date": "Upcoming TEDx Event 2026 (Check Website for Schedule)",
        "venue": "Central Auditorium, Amity University Bengaluru",
        "reporting_time": os.getenv("EVENT_REPORTING_TIME", "9:30 AM"),
        "reporting_point": os.getenv("EVENT_REPORTING_POINT", "Rear Entrance – Registration Desk"),
        "event_time": os.getenv("EVENT_TIME", "10:00 AM onwards"),
    }

    row = None
    try:
        if details["id"]:
            res = supabase.table("active_events").select("*").eq("id", details["id"]).limit(1).execute()
            row = res.data[0] if res.data else None
        else:
            res = supabase.table("active_events").select("*").eq("is_active", True).limit(1).execute()
            if not res.data:
                res = supabase.table("active_events").select("*").order("created_at", desc=True).limit(1).execute()
            row = res.data[0] if res.data else None
    except Exception:
        try:
            res = supabase.table("active_events").select("*").limit(1).execute()
            row = res.data[0] if res.data else None
        except Exception:
            row = None

    if row:
        details["id"] = str(row.get("id") or details["id"])
        if row.get("title"):
            details["title"] = row["title"]
        if row.get("theme"):
            details["theme"] = row["theme"]
        if row.get("date") or row.get("event_date"):
            details["date"] = str(row.get("date") or row.get("event_date"))
        if row.get("venue"):
            details["venue"] = row["venue"]

    if not details["id"]:
        raise RuntimeError("No active event found in Supabase 'active_events' table.")

    return details


def build_tedx_ticket_html(person: dict, event: dict) -> str:
    attendee_name = (person.get("name") or "Participant").strip()
    attendee_email = (person.get("email") or "").strip()
    uid = (person.get("uid") or "").strip()
    qr_image_url = (person.get("qr_ticket_url") or "").strip()
    category = (person.get("participant_category") or "Participant").upper()

    event_title = event["title"]
    event_theme = event["theme"]
    event_date = event["date"]
    venue = event["venue"]
    reporting_time = event["reporting_time"]
    reporting_point = event["reporting_point"]
    event_time = event["event_time"]

    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
</head>
<body style="margin:0; padding:0; background-color:#000000; font-family:'Helvetica Neue', Helvetica, Arial, sans-serif; color:#ffffff;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#000000; padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px; background-color:#0A0A0A; border:1px solid #222222; border-radius:16px; overflow:hidden;">

          <tr>
            <td style="height:6px; background-color:#E62B1E; font-size:0; line-height:0;">&nbsp;</td>
          </tr>

          <tr>
            <td style="padding:28px 28px 18px 28px; text-align:left; border-bottom:1px solid #1C1C1C;">
              <span style="font-size:22px; font-weight:800; letter-spacing:-0.5px; color:#E62B1E;">TEDx</span><span style="font-size:20px; font-weight:700; color:#ffffff;">AmityUniversityBengaluru</span>
              <div style="margin-top:6px; font-size:11px; text-transform:uppercase; letter-spacing:1.5px; color:#888888;">
                {event_theme} • Official Confirmation &amp; Digital Pass
              </div>
            </td>
          </tr>

          <tr>
            <td style="padding:24px 28px 14px 28px;">
              <p style="margin:0 0 10px 0; font-size:18px; font-weight:700; color:#ffffff;">
                Dear {attendee_name},
              </p>
              <p style="margin:0 0 10px 0; font-size:14px; line-height:1.6; color:#D4D4D4;">
                Greetings from the TEDx Organizing Team!
              </p>
              <p style="margin:0; font-size:14px; line-height:1.6; color:#B3B3B3;">
                We are delighted to inform you that you have been successfully selected and registered to attend <strong style="color:#ffffff;">{event_title}</strong> ({category}). Kindly note that entry will be permitted only to registered and confirmed participants, as seats are limited.
              </p>
            </td>
          </tr>

          <tr>
            <td align="center" style="padding:20px 28px 14px 28px;">
              <table role="presentation" cellspacing="0" cellpadding="0" style="background-color:#ffffff; padding:14px; border-radius:12px;">
                <tr>
                  <td>
                    <img src="{qr_image_url}" alt="Personal TEDx Entry QR Code for {attendee_name}" width="185" height="185" style="display:block; border:0;" />
                  </td>
                </tr>
              </table>
              <div style="margin-top:12px; font-family:monospace; font-size:14px; font-weight:700; letter-spacing:1.2px; color:#ffffff; background-color:#141414; display:inline-block; padding:7px 14px; border-radius:6px; border:1px solid #2A2A2A;">
                UID: {uid}
              </div>
              <div style="margin-top:6px; font-size:11px; color:#888888;">
                Issued exclusively to {attendee_name} ({attendee_email}) • Present at registration desk
              </div>
            </td>
          </tr>

          <tr>
            <td style="padding:8px 28px 14px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#111111; border:1px solid #222222; border-radius:12px;">
                <tr>
                  <td style="padding:16px 20px;">
                    <div style="font-size:12px; text-transform:uppercase; letter-spacing:1.2px; color:#E62B1E; font-weight:700; margin-bottom:10px;">
                      Event Details
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px; line-height:1.6;">
                      <tr>
                        <td style="padding:4px 0; color:#888888; width:38%;">Date:</td>
                        <td style="padding:4px 0; color:#ffffff; font-weight:600;">{event_date}</td>
                      </tr>
                      <tr>
                        <td style="padding:4px 0; color:#888888;">Venue:</td>
                        <td style="padding:4px 0; color:#ffffff; font-weight:600;">{venue}</td>
                      </tr>
                      <tr>
                        <td style="padding:4px 0; color:#888888;">Reporting Time:</td>
                        <td style="padding:4px 0; color:#ffffff; font-weight:600;">{reporting_time}</td>
                      </tr>
                      <tr>
                        <td style="padding:4px 0; color:#888888;">Reporting Point:</td>
                        <td style="padding:4px 0; color:#ffffff; font-weight:600;">{reporting_point}</td>
                      </tr>
                      <tr>
                        <td style="padding:4px 0; color:#888888;">Event Time:</td>
                        <td style="padding:4px 0; color:#ffffff; font-weight:600;">{event_time}</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:6px 28px 18px 28px;">
              <div style="font-size:12px; text-transform:uppercase; letter-spacing:1.2px; color:#E62B1E; font-weight:700; margin-bottom:8px;">
                Important Instructions
              </div>
              <ul style="margin:0; padding-left:18px; font-size:13px; line-height:1.7; color:#B3B3B3;">
                <li>Please carry a valid <strong style="color:#ffffff;">college ID card</strong> for verification.</li>
                <li>Mobile phones must be kept on <strong style="color:#ffffff;">silent mode</strong> during all sessions.</li>
                <li>Photography and video recording during talks are strictly discouraged.</li>
                <li>Kindly ensure you are seated before the event begins to facilitate a smooth flow of sessions.</li>
              </ul>
            </td>
          </tr>

          <tr>
            <td align="center" style="padding:4px 28px 20px 28px;">
              <a href="{WEBSITE_URL}" style="display:inline-block; background-color:#E62B1E; color:#ffffff; text-decoration:none; font-size:13px; font-weight:700; padding:11px 22px; border-radius:8px;">
                Explore Speakers &amp; Schedule on TEDx Website
              </a>
            </td>
          </tr>

          <tr>
            <td style="padding:0 28px 16px 28px;">
              <div style="border-top:1px dashed #2E2E2E; font-size:0; line-height:0;">&nbsp;</div>
            </td>
          </tr>

          <tr>
            <td style="padding:0 28px 28px 28px; font-size:13px; line-height:1.6; color:#999999;">
              We look forward to welcoming you to an inspiring day of ideas, conversations, and experiences.<br/><br/>
              <strong style="color:#ffffff;">Warm regards,</strong><br/>
              Team TEDx<br/>
              Amity University Bengaluru<br/>
              <span style="font-size:11px; color:#666666;">(Official Organizing Team)</span>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""


def send_single_ticket(person: dict, event: dict | None = None) -> bool:
    """Sends one private, dark-UI QR confirmation email strictly to the exact registrant."""
    row_id = person.get("id")
    uid = (person.get("uid") or "").strip()
    recipient = (person.get("email") or "").strip()
    qr_url = (person.get("qr_ticket_url") or "").strip()

    if not all([row_id, uid, recipient, qr_url]):
        print(f"[SKIPPED] Incomplete record for UID={uid or 'UNKNOWN'} (missing email or unique QR URL).")
        return False

    event = event or get_active_event_details(person.get("event_id"))
    html_body = build_tedx_ticket_html(person, event)

    try:
        email_res = resend.Emails.send({
            "from": RESEND_FROM_EMAIL,
            "to": [recipient],
            "subject": f"Confirmation of Selection & TEDx Pass — {uid}",
            "html": html_body,
        })

        supabase.table("registrations").update({
            "email_sent": True,
            "email_sent_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", row_id).eq("uid", uid).execute()

        print(f"[SENT] {uid} -> {recipient} (Resend ID: {email_res.get('id')})")
        return True
    except Exception as exc:
        print(f"[FAILED] {uid} -> {recipient}: {exc}")
        return False


def send_pending_tickets():
    event = get_active_event_details()
    active_event_id = event["id"]
    print(f"Detected active event: {event['title']} ({active_event_id})")

    resp = (
        supabase.table("registrations")
        .select("*")
        .eq("event_id", active_event_id)
        .eq("email_sent", False)
        .order("created_at", desc=False)
        .execute()
    )
    rows = resp.data or []
    print(f"Found {len(rows)} unsent registration(s).")

    for person in rows:
        send_single_ticket(person, event)
        time.sleep(0.15)


if __name__ == "__main__":
    send_pending_tickets()