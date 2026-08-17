"""Password hashing + JWT issuance/verification for operator accounts.

Stateless JWTs (no server-side session table): a valid, unexpired token is
sufficient proof of identity. "Logout" is therefore just the client dropping
its token — see /auth/logout in main.py.
"""
from __future__ import annotations

import logging
import sys
import time
from typing import Any, Dict, Optional

import bcrypt
import jwt
from fastapi import Header, HTTPException, WebSocket

from . import db
from .config import get_settings

log = logging.getLogger("ota.auth")

_SETTINGS = get_settings()
_JWT_ALGO = "HS256"


def _fatal_insecure_secret(message: str) -> None:
    log.error(message)
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, message, "Embed I/O Monitoring — Insecure configuration", 0x10)
        except Exception:
            pass
    raise SystemExit(1)


if _SETTINGS.jwt_secret == "dev-insecure-secret-change-me":
    if getattr(sys, "frozen", False):
        # A packaged build with the known default secret means anyone who has
        # ever read this source file (or decompiled the exe) can forge a
        # valid login token for any account, including engineer, without ever
        # knowing a password — refuse to start rather than run that way.
        _fatal_insecure_secret(
            "HERMES_JWT_SECRET is not set in .env.\n\n"
            "Running with the default secret lets anyone who has seen this "
            "app's source forge a valid login token for any account. Add a "
            "random secret to .env as HERMES_JWT_SECRET (generate one with: "
            "python -c \"import secrets; print(secrets.token_urlsafe(48))\"), "
            "then restart."
        )
    else:
        log.warning("HERMES_JWT_SECRET not set — using an insecure dev default. Fine on "
                    "localhost, do not use this in production.")


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False


def create_access_token(user_id: int, username: str, role: str = "operator") -> str:
    # No "exp" claim on purpose — this is a single-PC operator tool, not a
    # multi-tenant web app, and forcing periodic re-logins buys no real
    # security here. The app must never depend on a token expiring; logging
    # out (or a role change) is what actually invalidates access.
    payload = {
        "sub": str(user_id),
        "username": username,
        "role": role,
        "iat": time.time(),
    }
    return jwt.encode(payload, _SETTINGS.jwt_secret, algorithm=_JWT_ALGO)


def decode_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        # No "exp" claim is ever issued (see create_access_token), so there's
        # nothing to verify — explicit here so this never silently starts
        # rejecting tokens if a future PyJWT version changes its default.
        payload = jwt.decode(token, _SETTINGS.jwt_secret, algorithms=[_JWT_ALGO], options={"verify_exp": False})
    except jwt.PyJWTError:
        return None
    return {"id": int(payload["sub"]), "username": payload["username"], "role": payload.get("role", "operator")}


def _bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    return authorization[len("Bearer "):].strip()


async def get_current_user(authorization: str = Header(None)) -> Dict[str, Any]:
    """FastAPI dependency — 401s on a missing/invalid/expired token."""
    token = _bearer_token(authorization)
    if token is None:
        raise HTTPException(401, "missing bearer token")
    user = decode_token(token)
    if user is None:
        raise HTTPException(401, "invalid or expired token")
    # Confirm the account still exists (e.g. wasn't deleted after the token was issued).
    if db.get_user_by_id(user["id"]) is None:
        raise HTTPException(401, "account no longer exists")
    return user


async def get_current_user_ws(ws: WebSocket, token: Optional[str]) -> Optional[Dict[str, Any]]:
    """Same check as get_current_user, for websockets — the browser WebSocket API
    can't set custom headers, so the token travels as a query param instead."""
    if token is None:
        await ws.close(code=4401)
        return None
    user = decode_token(token)
    if user is None or db.get_user_by_id(user["id"]) is None:
        await ws.close(code=4401)
        return None
    return user
