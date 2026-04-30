"""Auth endpoints — signup, login, logout, me, and daily connect password.

Sessions are token-based: on login the server creates a row in the Session
table and returns the token. Clients send it back as
`Authorization: Bearer <token>`.

Demo mode
---------
Until Postgres + Prisma are configured the server runs without a database.
A built-in demo account (`demo` / `demo123`) is always accepted; tokens
issued for it are kept in-memory and prefixed with `demo.` so they never
collide with real DB sessions. Real signup/login require the DB.
"""
from __future__ import annotations

import logging
import os
import re
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, EmailStr, Field

from . import db
from . import daily_password

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])

try:
    from passlib.context import CryptContext
    pwd_ctx = CryptContext(schemes=["bcrypt"], deprecated="auto")
except Exception:  # noqa: BLE001
    pwd_ctx = None  # type: ignore[assignment]
    log.info("passlib not installed — only the demo account will work")

SESSION_TTL_DAYS = int(os.getenv("SESSION_TTL_DAYS", "14"))

USERNAME_RE = re.compile(r"^[A-Za-z0-9_.-]{3,32}$")


# ---------- demo account ------------------------------------------------
DEMO_USERNAME = "demo"
DEMO_EMAIL    = "demo@local"
DEMO_PASSWORD = "demo123"

_DEMO_TOKEN_PREFIX = "demo."
_demo_tokens: dict[str, datetime] = {}   # token -> expiresAt
_DEMO_USER_CREATED_AT = datetime.now(timezone.utc)


class _DemoUser:
    id        = "demo"
    email     = DEMO_EMAIL
    username  = DEMO_USERNAME
    createdAt = _DEMO_USER_CREATED_AT


def _is_demo_creds(identifier: str, password: str) -> bool:
    ident = identifier.strip().lower()
    return password == DEMO_PASSWORD and ident in (DEMO_USERNAME, DEMO_EMAIL)


def _new_demo_session() -> tuple[str, datetime]:
    token = _DEMO_TOKEN_PREFIX + secrets.token_urlsafe(24)
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)
    _demo_tokens[token] = expires
    return token, expires


def _demo_session_user(token: str):
    exp = _demo_tokens.get(token)
    if exp is None:
        return None
    if exp < datetime.now(timezone.utc):
        _demo_tokens.pop(token, None)
        return None
    return _DemoUser()


# ---------- request / response models -----------------------------------
class SignupBody(BaseModel):
    email: EmailStr
    username: str = Field(min_length=3, max_length=32)
    password: str = Field(min_length=6, max_length=128)


class LoginBody(BaseModel):
    identifier: str
    password: str


class ConnectPasswordBody(BaseModel):
    password: str


class UserOut(BaseModel):
    id: str
    email: str
    username: str
    createdAt: datetime


class AuthOut(BaseModel):
    user: UserOut
    token: str
    expiresAt: datetime


# ---------- helpers ------------------------------------------------------
def _hash_password(plain: str) -> str:
    if pwd_ctx is None:
        raise RuntimeError("passlib not installed — cannot hash passwords")
    return pwd_ctx.hash(plain)


def _verify_password(plain: str, hashed: str) -> bool:
    if pwd_ctx is None:
        return False
    try:
        return pwd_ctx.verify(plain, hashed)
    except Exception:  # noqa: BLE001
        return False


def _user_out(u) -> UserOut:
    return UserOut(id=u.id, email=u.email, username=u.username,
                   createdAt=u.createdAt)


def _try_get_client():
    try:
        return db.get_client()
    except RuntimeError:
        return None


async def _get_session(token: str):
    if token.startswith(_DEMO_TOKEN_PREFIX):
        u = _demo_session_user(token)
        return u  # demo: return a user-like object directly
    client = _try_get_client()
    if client is None:
        return None
    s = await client.session.find_unique(where={"token": token},
                                         include={"user": True})
    if s is None:
        return None
    if s.expiresAt.replace(tzinfo=timezone.utc) < datetime.now(timezone.utc):
        try:
            await client.session.delete(where={"id": s.id})
        except Exception:  # noqa: BLE001
            pass
        return None
    return s.user


async def current_user(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Not authenticated")
    token = authorization.split(" ", 1)[1].strip()
    user = await _get_session(token)
    if user is None:
        raise HTTPException(status_code=401, detail="Invalid or expired session")
    return user


# ---------- routes -------------------------------------------------------
@router.post("/signup", response_model=AuthOut)
async def signup(body: SignupBody):
    if not USERNAME_RE.match(body.username):
        raise HTTPException(400, "Username must be 3-32 chars: letters, digits, . _ -")

    client = _try_get_client()
    if client is None:
        raise HTTPException(
            503,
            "Signup unavailable — database not configured. "
            f"Use the demo account (username '{DEMO_USERNAME}', password '{DEMO_PASSWORD}').",
        )

    if await client.user.find_unique(where={"email": body.email}):
        raise HTTPException(409, "An account with that email already exists")
    if await client.user.find_unique(where={"username": body.username}):
        raise HTTPException(409, "That username is taken")

    user = await client.user.create(data={
        "email":        body.email,
        "username":     body.username,
        "passwordHash": _hash_password(body.password),
    })

    token, expires = await _create_db_session(user.id)
    return AuthOut(user=_user_out(user), token=token, expiresAt=expires)


@router.post("/login", response_model=AuthOut)
async def login(body: LoginBody):
    # Demo bypass — always works, even with no DB.
    if _is_demo_creds(body.identifier, body.password):
        token, expires = _new_demo_session()
        return AuthOut(user=_user_out(_DemoUser()), token=token, expiresAt=expires)

    client = _try_get_client()
    if client is None:
        raise HTTPException(
            503,
            "Login unavailable — database not configured. "
            f"Use the demo account (username '{DEMO_USERNAME}', password '{DEMO_PASSWORD}').",
        )

    ident = body.identifier.strip()
    user = None
    if "@" in ident:
        user = await client.user.find_unique(where={"email": ident.lower()})
    if user is None:
        user = await client.user.find_unique(where={"username": ident})

    if user is None or not _verify_password(body.password, user.passwordHash):
        raise HTTPException(401, "Invalid credentials")

    token, expires = await _create_db_session(user.id)
    return AuthOut(user=_user_out(user), token=token, expiresAt=expires)


@router.post("/logout")
async def logout(authorization: str | None = Header(default=None)):
    if not authorization or not authorization.lower().startswith("bearer "):
        return {"ok": True}
    token = authorization.split(" ", 1)[1].strip()
    if token.startswith(_DEMO_TOKEN_PREFIX):
        _demo_tokens.pop(token, None)
        return {"ok": True}
    client = _try_get_client()
    if client is not None:
        try:
            await client.session.delete_many(where={"token": token})
        except Exception:  # noqa: BLE001
            pass
    return {"ok": True}


@router.get("/me", response_model=UserOut)
async def me(user=Depends(current_user)):
    return _user_out(user)


@router.post("/connect-password")
async def check_connect_password(body: ConnectPasswordBody,
                                  user=Depends(current_user)):
    """Verify today's connect password (DDMMYYYY) and audit-log the attempt."""
    ok = daily_password.verify(body.password)
    client = _try_get_client()
    if client is not None and user.id != "demo":
        try:
            await client.connectattempt.create(data={
                "userId":   user.id,
                "password": body.password,
                "success":  ok,
            })
        except Exception as exc:  # noqa: BLE001
            log.warning("Failed to record connect attempt: %s", exc)

    if not ok:
        raise HTTPException(401, "Wrong password for today")
    return {"ok": True}


# ---------- session helpers ---------------------------------------------
async def _create_db_session(user_id: str) -> tuple[str, datetime]:
    client = db.get_client()
    token = secrets.token_urlsafe(32)
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)
    await client.session.create(data={
        "token":     token,
        "userId":    user_id,
        "expiresAt": expires,
    })
    return token, expires
