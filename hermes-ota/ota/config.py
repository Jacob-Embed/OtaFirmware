"""Centralized configuration loaded from environment variables / .env file.

Every tunable lives here. No magic numbers, no hardcoded localhosts elsewhere.
Read once at import time; immutable thereafter.
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import List, Optional

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# Packaged exe (PyInstaller): __file__ resolves inside the temp extraction
# dir, which is wiped between runs — firmware/keys/logs/.env must instead
# live next to the actual .exe on disk so they persist and are user-editable.
if getattr(sys, "frozen", False):
    ROOT = Path(sys.executable).resolve().parent
    _ENV_FILE = ROOT / ".env"
else:
    ROOT = Path(__file__).resolve().parent
    _ENV_FILE = ROOT.parent / ".env"

# Fixed key so a value encrypted with `python -m ota.encrypt_secret` can be
# decrypted here at load time. This ONLY keeps a secret out of plain sight
# for someone opening .env in a text editor — the key ships inside this same
# app, so it doesn't defend against someone extracting it from the packaged
# exe itself (not achievable for a PyInstaller/Python build; see
# OTA_MANUAL.md). Not user-configurable on purpose: the whole point is the
# app can always decrypt values it (or another copy of it) encrypted.
_ENC_PREFIX = "enc:"
_FERNET_KEY = b"PYWuckUY8A_tE4dxEtPSd7GjMOCmX5UYA4rNxrsJwP4="


def _decrypt_if_encrypted(value: str) -> str:
    if not value or not value.startswith(_ENC_PREFIX):
        return value
    from cryptography.fernet import Fernet, InvalidToken
    try:
        return Fernet(_FERNET_KEY).decrypt(value[len(_ENC_PREFIX):].encode()).decode()
    except (InvalidToken, ValueError):
        # Leave as-is on a bad/corrupted token rather than crash at import
        # time — whatever uses this value downstream (SMTP login, JWT
        # signing) will fail with its own clear error instead.
        return value


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=str(_ENV_FILE),
        env_file_encoding="utf-8",
        env_prefix="HERMES_",
        case_sensitive=False,
        extra="ignore",
    )

    # ── HTTP server ──
    api_host: str = "0.0.0.0"
    api_port: int = 8100

    # CORS — comma-separated list of allowed origins. Default is restrictive.
    cors_origins: str = "http://localhost:8080,http://127.0.0.1:8080"

    # ── MQTT broker ──
    # Whether to start the embedded amqtt broker in-process. Set to false when
    # using an external Mosquitto / EMQX broker.
    broker_embedded: bool = True
    broker_host: str = "0.0.0.0"
    broker_port: int = 1883
    # If broker_embedded=true, this is the address the bind listens on.
    # If broker_embedded=false, this is where the backend MQTT client connects.
    broker_client_host: str = "127.0.0.1"
    broker_client_port: int = 1883

    # ── Raw-TCP bulk transport (alternative to the HTTP firmware file server) ──
    tcp_push_port: int = 8102

    # ── Auth — JWT signing secret. Dev default is fine on localhost (same
    # posture as broker_allow_anonymous below); set HERMES_JWT_SECRET in prod.
    jwt_secret: str = "dev-insecure-secret-change-me"

    # ── Email (signup OTP verification) — Gmail SMTP by default. HERMES_SMTP_USER
    # is the sending Gmail address; HERMES_SMTP_PASSWORD must be a Gmail "App
    # Password" (myaccount.google.com/apppasswords, requires 2FA enabled on that
    # account) — NOT the normal account password, Google rejects that over SMTP.
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""  # defaults to smtp_user if left blank
    otp_expires_minutes: int = 5
    # When set, every signup OTP is delivered here instead of to whatever
    # email the signup form was filled in with — e.g. so one admin inbox
    # sees (and hands out) every code rather than each requester's own inbox
    # proving they own that address. Leave blank for the normal behavior
    # (code goes to the address actually being registered).
    otp_static_recipient: str = ""

    # ── Update check (Phase 1 — notify only; see INSTALLER_ARCHITECTURE.md §4) ──
    # Points at a small JSON manifest describing the latest available release.
    # Accepts http(s):// , ftp:// , or a plain/UNC filesystem path (e.g. a LAN
    # share like \\FILESERVER\releases\manifest.json). Leave blank to disable
    # update checking entirely — the default, so a fresh install with no
    # release channel configured never tries to reach anywhere.
    update_manifest_url: str = ""

    # Transparently decrypts an "enc:..." value from .env (see
    # _decrypt_if_encrypted above) — a plain, un-prefixed value just passes
    # through unchanged, so this is fully backward compatible. Covers every
    # field that can carry a real credential at rest: the JWT signing key,
    # the SMTP account's password AND username (an email address is an
    # identity worth keeping out of plain sight too, not just its password),
    # and the update manifest URL — which can embed an ftp://user:pass@host
    # credential directly in the URL itself (see INSTALLER_ARCHITECTURE.md §4).
    @field_validator("jwt_secret", "smtp_password", "smtp_user", "update_manifest_url", mode="after")
    @classmethod
    def _decrypt_secret(cls, v: str) -> str:
        return _decrypt_if_encrypted(v)

    # ── MQTT auth (used when not using mTLS) ──
    broker_username: Optional[str] = None
    broker_password: Optional[str] = None
    broker_allow_anonymous: bool = False

    # ── TLS ──
    broker_tls_enabled: bool = False
    broker_tls_ca: Optional[str] = None         # path to CA cert (pem)
    broker_tls_cert: Optional[str] = None       # broker server cert
    broker_tls_key: Optional[str] = None        # broker server key
    broker_tls_require_client_cert: bool = False  # mTLS toggle

    api_tls_enabled: bool = False
    api_tls_cert: Optional[str] = None
    api_tls_key: Optional[str] = None

    # ── Persistence (PostgreSQL) ──
    # Standard libpq URL: postgresql://user:password@host:port/database
    # The init_db CLI (`python -m ota.init_db`) creates the database if it
    # doesn't exist and applies the schema. Production: store the password in
    # a secret manager and pass via env, never check it into git.
    database_url: str = "postgresql://postgres:postgres@127.0.0.1:5432/embed_io_monitoring"

    firmware_dir: str = str(ROOT / "firmware")
    keys_dir: str = str(ROOT / "keys")
    log_dir: str = str(ROOT / "data" / "logs")

    # ── OTA policy ──
    require_signed_firmware: bool = True        # SRS R2 — refuse unsigned in prod
    enforce_anti_rollback: bool = True          # SRS R3
    online_window_s: float = 5.0
    ota_session_timeout_s: int = 300
    stale_board_prune_s: float = 86400.0        # drop a board from the fleet after this long offline (default 24h)

    # ── Fleet ──
    max_fleet_size: int = 100

    @property
    def cors_origins_list(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


_settings: Optional[Settings] = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
        # Eagerly create directories the rest of the app assumes exist.
        for p in (_settings.firmware_dir, _settings.keys_dir, _settings.log_dir):
            Path(p).mkdir(parents=True, exist_ok=True)
    return _settings
