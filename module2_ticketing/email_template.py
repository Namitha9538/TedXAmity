def build_ticket_html(participant: dict, event: dict | None = None) -> str:
    name = participant.get("name", "Participant")
    uid = participant.get("uid", "")
    qr_url = participant.get("qr_ticket_url", "")
    category = (participant.get("participant_category") or "amity").lower()
    seat = participant.get("seat_number") or "To be allotted at venue"

    event_title = (event or {}).get("title") or "TEDxAmityUniversityBengaluru"
    event_theme = (event or {}).get("theme") or "Ideas Worth Spreading"
    event_date = (event or {}).get("date") or (event or {}).get("event_date") or "Upcoming Event"
    venue = (event or {}).get("venue") or "Amity University Bengaluru Auditorium"

    if category == "amity":
        affiliation = f"{participant.get('course') or 'Student'} • {participant.get('school') or 'Amity University Bengaluru'}"
        id_note = "Please carry your <strong>Amity University ID card</strong> along with this QR pass."
    else:
        affiliation = participant.get("organization") or "External Guest"
        id_note = "Please carry a <strong>valid Government Photo ID</strong> along with this QR pass."

    return f"""
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #0b0b0b; color: #f5f5f5; border-radius: 14px; overflow: hidden; border: 1px solid #262626;">
        <div style="background-color: #e62b1e; padding: 20px 28px;">
            <h1 style="margin: 0; font-size: 22px; letter-spacing: 0.5px; color: #ffffff;">{event_title}</h1>
            <p style="margin: 4px 0 0; font-size: 13px; color: #ffe4e2;">{event_theme}</p>
        </div>

        <div style="padding: 28px;">
            <p style="font-size: 16px; margin-top: 0;">Hi <strong>{name}</strong>,</p>
            <p style="font-size: 14px; color: #d4d4d4; line-height: 1.6;">
                Your registration is confirmed! Present the QR ticket below at the check-in desk for entry.
            </p>

            <div style="background-color: #161616; border: 1px solid #2a2a2a; border-radius: 10px; padding: 16px 20px; margin: 20px 0;">
                <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
                    <tr>
                        <td style="padding: 6px 0; color: #a3a3a3;">Ticket UID</td>
                        <td style="padding: 6px 0; text-align: right; font-weight: bold; color: #e62b1e; font-family: monospace; font-size: 15px;">{uid}</td>
                    </tr>
                    <tr>
                        <td style="padding: 6px 0; color: #a3a3a3;">Category</td>
                        <td style="padding: 6px 0; text-align: right; color: #ffffff;">{affiliation}</td>
                    </tr>
                    <tr>
                        <td style="padding: 6px 0; color: #a3a3a3;">Seat Allotment</td>
                        <td style="padding: 6px 0; text-align: right; font-weight: bold; color: #ffffff;">{seat}</td>
                    </tr>
                    <tr>
                        <td style="padding: 6px 0; color: #a3a3a3;">Date &amp; Venue</td>
                        <td style="padding: 6px 0; text-align: right; color: #ffffff;">{event_date} | {venue}</td>
                    </tr>
                </table>
            </div>

            <div style="text-align: center; background-color: #ffffff; padding: 20px; border-radius: 10px; margin: 24px 0;">
                <img src="{qr_url}" alt="QR Ticket {uid}" style="width: 210px; height: 210px; display: block; margin: 0 auto;" />
                <p style="margin: 10px 0 0; font-size: 12px; color: #404040; font-family: monospace;">{uid}</p>
            </div>

            <p style="font-size: 13px; color: #a3a3a3; background-color: #161616; padding: 12px 14px; border-left: 3px solid #e62b1e; border-radius: 4px;">
                {id_note}
            </p>
        </div>
    </div>
    """
