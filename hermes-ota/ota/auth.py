"""Password hashing + JWT issuance/verification for operator accounts.

Stateless JWTs (no server-side session table): a valid, unexpired token is
sufficient proof of identity. "Logout" is therefore just the client dropping
its token — see /auth/logout in main.py.
"""
from __future__ import annotations

import logging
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

if _SETTINGS.jwt_secret == "dev-insecure-secret-change-me":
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
    now = time.time()
    payload = {
        "sub": str(user_id),
        "username": username,
        "role": role,
        "iat": now,
        "exp": now + _SETTINGS.jwt_expires_days * 86400,
    }
    return jwt.encode(payload, _SETTINGS.jwt_secret, algorithm=_JWT_ALGO)


def decode_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        payload = jwt.decode(token, _SETTINGS.jwt_secret, algorithms=[_JWT_ALGO])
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
