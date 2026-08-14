"""Email OTP for signup verification — Gmail SMTP by default (HERMES_SMTP_*).

Codes are held in-memory only, keyed by email — not persisted to the
database. They're only relevant for the few minutes between "send code" and
"verify code" during signup (see HERMES_OTP_EXPIRES_MINUTES), so there's
nothing worth surviving a server restart, and no schema/table needed for it.
"""
from __future__ import annotations

import random
import smtplib
import sys
import time
from email.message import EmailMessage
from pathlib import Path
from typing import Dict, Optional, Tuple

from .config import get_settings

_otp_store: Dict[str, Tuple[str, float]] = {}  # email -> (code, expires_at)

_ROOT = Path(__file__).resolve().parent
# Same resolution main.py uses to find the built frontend — logo.jpg lives at
# its root (copied there from src/public/ by the Vite build), so no separate
# copy needs to be bundled just for the email template.
_FRONTEND_DIR = Path(sys._MEIPASS) / "dist" if getattr(sys, "frozen", False) else _ROOT.parent / "dist"
_LOGO_PATH = _FRONTEND_DIR / "logo.jpg"


def _logo_bytes() -> Optional[bytes]:
    try:
        return _LOGO_PATH.read_bytes()
    except OSError:
        return None


def _expiry_phrase(minutes: int) -> str:
    return "1 minute" if minutes == 1 else f"{minutes} minutes"


def _html_body(code: str, expires_minutes: int) -> str:
    # Table-based layout + inline styles — the safe subset that renders
    # consistently across Gmail/Outlook/etc, unlike a plain <div>+CSS page.
    return f"""\
<!DOCTYPE html>
<html>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:Segoe UI,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="420" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.08);">
            <tr>
              <td align="center" style="padding:32px 32px 8px 32px;">
                <img src="cid:logo" width="56" height="56" alt="Embed I/O Monitoring" style="border-radius:8px;display:block;" />
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:8px 32px 0 32px;">
                <div style="font-size:18px;font-weight:700;color:#0f172a;">Embed I/O Monitoring</div>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:20px 32px 0 32px;">
                <div style="font-size:14px;color:#475569;">Your verification code is</div>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:16px 32px;">
                <div style="font-family:'Courier New',monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:#0f172a;background-color:#f1f5f9;border-radius:8px;padding:16px 24px;display:inline-block;">
                  {code}
                </div>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:0 32px 32px 32px;">
                <div style="font-size:12px;color:#94a3b8;">
                  This code expires in {_expiry_phrase(expires_minutes)}. If you didn't request this, you can ignore this email.
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
"""


def generate_and_store_otp(email: str) -> str:
    settings = get_settings()
    code = f"{random.randint(0, 999999):06d}"
    _otp_store[email.lower()] = (code, time.time() + settings.otp_expires_minutes * 60)
    return code


def verify_otp(email: str, code: str) -> bool:
    key = email.lower()
    entry = _otp_store.get(key)
    if entry is None:
        return False
    stored_code, expires_at = entry
    if time.time() > expires_at:
        del _otp_store[key]
        return False
    if stored_code != code.strip():
        return False
    del _otp_store[key]  # one-time use
    return True


def send_otp_email(to_email: str, code: str) -> None:
    settings = get_settings()
    if not settings.smtp_user or not settings.smtp_password:
        raise RuntimeError(
            "Email OTP is not configured on this server — set HERMES_SMTP_USER "
            "and HERMES_SMTP_PASSWORD (a Gmail App Password) in .env."
        )
    msg = EmailMessage()
    msg["Subject"] = "Your Embed I/O Monitoring verification code"
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email
    # Plain-text part is the fallback for clients that don't render HTML —
    # always present regardless of whether the logo/HTML part attaches.
    msg.set_content(
        f"Your verification code is: {code}\n\n"
        f"This code expires in {_expiry_phrase(settings.otp_expires_minutes)}. "
        "If you didn't request this, you can ignore this email."
    )
    msg.add_alternative(_html_body(code, settings.otp_expires_minutes), subtype="html")
    html_part = msg.get_payload()[-1]  # add_alternative returns None; the part it just appended is the last payload
    logo = _logo_bytes()
    if logo is not None:
        # Embedded inline (cid reference), not a remote <img src=...> URL —
        # this is a packaged desktop app with no public hosting for the logo,
        # and most mail clients block remote images by default anyway.
        # Content-ID must be angle-bracketed (RFC 2392) — cid:logo in the HTML
        # references the id inside the brackets, but the header itself needs
        # them or several mail clients silently fail to resolve the reference.
        html_part.add_related(logo, maintype="image", subtype="jpeg", cid="<logo>")

    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as smtp:
        smtp.starttls()
        smtp.login(settings.smtp_user, settings.smtp_password)
        smtp.send_message(msg)
