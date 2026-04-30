"""Prisma client singleton.

Connect on FastAPI startup, disconnect on shutdown. The generated client
is provided by `prisma generate` (see prisma/schema.prisma). Run that once
after installing requirements before starting the server.

If `prisma` is not installed (demo mode) this module loads fine and
`get_client()` raises RuntimeError so callers can fall back gracefully.
"""
from __future__ import annotations

import logging
import os
from typing import Optional

try:
    from dotenv import load_dotenv
    load_dotenv()
except Exception:  # noqa: BLE001
    pass

try:
    from prisma import Prisma  # type: ignore
    _PRISMA_AVAILABLE = True
except Exception:  # noqa: BLE001
    Prisma = None  # type: ignore[assignment,misc]
    _PRISMA_AVAILABLE = False

log = logging.getLogger(__name__)

_client: Optional["Prisma"] = None


async def connect() -> Optional["Prisma"]:
    """Connect Prisma if available; return None in demo mode."""
    global _client
    if not _PRISMA_AVAILABLE:
        log.info("Prisma not installed — running in demo mode (no DB)")
        return None
    if not os.getenv("DATABASE_URL"):
        log.warning("DATABASE_URL not set — staying in demo mode (no DB)")
        return None
    if _client is None:
        _client = Prisma()  # type: ignore[misc]
    if not _client.is_connected():
        await _client.connect()
        log.info("Prisma connected")
    return _client


async def disconnect() -> None:
    global _client
    if _client is not None and _client.is_connected():
        await _client.disconnect()
        log.info("Prisma disconnected")


def get_client() -> "Prisma":
    if _client is None or not _client.is_connected():
        raise RuntimeError("Database not connected (demo mode)")
    return _client
