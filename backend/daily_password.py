"""Daily-rotating connect password.

The password is the current local date formatted as DDMMYYYY.
Example: on 2026-04-29 the password is "29042026".
"""
from __future__ import annotations

from datetime import date


def todays_password(today: date | None = None) -> str:
    d = today or date.today()
    return f"{d.day:02d}{d.month:02d}{d.year:04d}"


def verify(candidate: str, today: date | None = None) -> bool:
    if not candidate:
        return False
    return candidate.strip() == todays_password(today)
