import os
import sys

sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi import FastAPI, Header, HTTPException

try:
    from module2_ticketing.send_qr_tickets import send_single_ticket
except ImportError:
    from send_qr_tickets import send_single_ticket

app = FastAPI(title="TEDx Module 2 QR Ticket Email Webhook")

WEBHOOK_SECRET = os.getenv("SUPABASE_WEBHOOK_SECRET", "")


@app.get("/health")
def health_check():
    return {"status": "ok", "module": "module2_ticketing"}


@app.post("/webhook/send-ticket")
def handle_supabase_registration(
    payload: dict,
    x_webhook_secret: str | None = Header(default=None),
):
    if WEBHOOK_SECRET and x_webhook_secret != WEBHOOK_SECRET:
        raise HTTPException(status_code=401, detail="Invalid webhook secret")

    record = payload.get("record") or {}

    if record.get("email_sent") is True:
        return {"status": "ignored", "reason": "already_sent"}

    if not record.get("qr_ticket_url") or not record.get("email"):
        return {"status": "ignored", "reason": "missing_qr_or_email"}

    sent = send_single_ticket(record)
    return {
        "status": "sent" if sent else "failed",
        "uid": record.get("uid"),
    }
