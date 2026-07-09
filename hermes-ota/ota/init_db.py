"""Bootstrap the Hermes PostgreSQL database.

Idempotent — safe to run on every deploy / restart.

    python -m ota.init_db                            # use HERMES_DATABASE_URL from .env
    python -m ota.init_db --url postgresql://...     # override

What it does:
    1. Connect to the target Postgres server.
    2. CREATE DATABASE if missing (connects to the default "postgres" db first).
    3. CREATE TABLE / INDEX statements from ota.db.SCHEMA.
    4. Print a summary of tables + row counts.
"""
from __future__ import annotations

import argparse
import sys
from urllib.parse import urlsplit, urlunsplit

import psycopg
from psycopg import sql

from . import db
from .config import get_settings


def _split(url: str) -> tuple[str, str]:
    """Return (server_url_pointing_at_postgres_db, target_db_name)."""
    u = urlsplit(url)
    target = (u.path or "/postgres").lstrip("/") or "postgres"
    server = urlunsplit((u.scheme, u.netloc, "/postgres", u.query, u.fragment))
    return server, target


def _ensure_database(server_url: str, target_db: str) -> bool:
    """Create the target database if it doesn't already exist."""
    with psycopg.connect(server_url, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT 1 FROM pg_database WHERE datname = %s", (target_db,))
            if cur.fetchone():
                return False
            cur.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(target_db)))
            return True


def _apply_schema(target_url: str) -> None:
    with psycopg.connect(target_url, autocommit=True) as conn:
        with conn.cursor() as cur:
            cur.execute(db.SCHEMA)


def _summary(target_url: str) -> None:
    tables = ("boards", "board_config", "timer_preset", "input_rule", "ota_session", "audit_log")
    print()
    print(f"{'table':18}  rows")
    print("-" * 30)
    with psycopg.connect(target_url, autocommit=True) as conn:
        with conn.cursor() as cur:
            for t in tables:
                cur.execute(sql.SQL("SELECT count(*) FROM {}").format(sql.Identifier(t)))
                n = cur.fetchone()[0]
                print(f"{t:18}  {n}")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--url", default=None, help="override HERMES_DATABASE_URL")
    args = p.parse_args()

    url = args.url or get_settings().database_url
    # Hide password in printed URL
    safe = url.replace(url.split("@")[0].split(":")[-1], "***", 1) if "@" in url and ":" in url.split("@")[0] else url
    print(f"target: {safe}")

    server_url, target_db = _split(url)
    try:
        created = _ensure_database(server_url, target_db)
        print(f"database '{target_db}' {'CREATED' if created else 'already exists'}")
        _apply_schema(url)
        print("schema applied (CREATE TABLE / INDEX IF NOT EXISTS)")
        _summary(url)
        return 0
    except psycopg.OperationalError as e:
        print(f"\nConnection failed: {e}", file=sys.stderr)
        print("\nThe most common causes:", file=sys.stderr)
        print("  - wrong password in HERMES_DATABASE_URL", file=sys.stderr)
        print("  - Postgres not running on that host:port", file=sys.stderr)
        print("  - pg_hba.conf rejecting your user (check 'host all all 127.0.0.1/32 md5' is present)", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
