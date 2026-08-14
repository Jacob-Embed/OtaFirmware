"""PostgreSQL persistence for Hermes — production storage.

Schema:
    boards          — fleet membership, last-known fw, anti-rollback ratchet
    board_config    — operator-assigned name + DI/DO labels
    timer_preset    — automation timers per board
    input_rule      — input-emitter rules per board
    ota_session     — every OTA attempt (alive + historical)
    audit_log       — append-only event log for compliance / debugging
    users           — operator accounts (see ota/auth.py for hashing/JWT)

Connection: psycopg 3, one long-lived connection in autocommit mode, guarded
by a re-entrant lock so MQTT callbacks (running in paho's thread) and FastAPI
request handlers (running in asyncio's threadpool) cannot collide on the
cursor. For multi-process / multi-host deployments, swap in `psycopg_pool` —
the API surface here doesn't change.

First-time setup:
    python -m ota.init_db          # creates database + applies schema
"""
from __future__ import annotations

import json
import threading
import time
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

import psycopg
from psycopg.rows import dict_row

from .config import get_settings

_LOCK = threading.RLock()
_CONN: Optional[psycopg.Connection] = None


SCHEMA = """
CREATE TABLE IF NOT EXISTS boards (
    board_id            TEXT        PRIMARY KEY,
    hw_type             INTEGER     NOT NULL DEFAULT 0,
    fw_version          TEXT        NOT NULL DEFAULT '',
    bl_version          TEXT        NOT NULL DEFAULT '',
    ip                  TEXT        NOT NULL DEFAULT '',
    first_seen          DOUBLE PRECISION NOT NULL,
    last_seen           DOUBLE PRECISION NOT NULL,
    trial_mode          BOOLEAN     NOT NULL DEFAULT FALSE,
    last_committed_fw   TEXT        NOT NULL DEFAULT ''  -- anti-rollback ratchet
);

CREATE TABLE IF NOT EXISTS board_config (
    board_id        TEXT PRIMARY KEY REFERENCES boards(board_id) ON DELETE CASCADE,
    board_name      TEXT NOT NULL DEFAULT '',
    output_names    JSONB NOT NULL DEFAULT '[]'::jsonb,    -- 15 strings
    input_names     JSONB NOT NULL DEFAULT '[]'::jsonb,    -- 4 strings
    updated_at      DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS timer_preset (
    id              BIGSERIAL PRIMARY KEY,
    board_id        TEXT      NOT NULL REFERENCES boards(board_id) ON DELETE CASCADE,
    name            TEXT      NOT NULL DEFAULT '',
    outputs         JSONB     NOT NULL DEFAULT '[]'::jsonb,
    enabled         BOOLEAN   NOT NULL DEFAULT TRUE,
    created_at      DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timer_preset_board ON timer_preset(board_id);

CREATE TABLE IF NOT EXISTS input_rule (
    id              BIGSERIAL PRIMARY KEY,
    board_id        TEXT      NOT NULL REFERENCES boards(board_id) ON DELETE CASCADE,
    name            TEXT      NOT NULL DEFAULT '',
    input_index     INTEGER   NOT NULL DEFAULT 0,
    trigger         TEXT      NOT NULL DEFAULT 'high',
    actions         JSONB     NOT NULL DEFAULT '[]'::jsonb,
    enabled         BOOLEAN   NOT NULL DEFAULT TRUE,
    linked_timer_id BIGINT    REFERENCES timer_preset(id) ON DELETE SET NULL,
    created_at      DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_input_rule_board ON input_rule(board_id);

CREATE TABLE IF NOT EXISTS ota_session (
    session_id      TEXT      PRIMARY KEY,
    board_id        TEXT      NOT NULL,
    state           TEXT      NOT NULL,
    progress_pct    DOUBLE PRECISION NOT NULL DEFAULT 0,
    bytes_total     BIGINT    NOT NULL DEFAULT 0,
    bytes_done      BIGINT    NOT NULL DEFAULT 0,
    fw_version      TEXT      NOT NULL DEFAULT '',
    fw_filename     TEXT      NOT NULL DEFAULT '',
    started_at      DOUBLE PRECISION NOT NULL,
    updated_at      DOUBLE PRECISION NOT NULL,
    finished_at     DOUBLE PRECISION,
    message         TEXT,
    error           TEXT
);
CREATE INDEX IF NOT EXISTS idx_ota_session_board ON ota_session(board_id);
CREATE INDEX IF NOT EXISTS idx_ota_session_state ON ota_session(state);

CREATE TABLE IF NOT EXISTS audit_log (
    id              BIGSERIAL PRIMARY KEY,
    ts              DOUBLE PRECISION NOT NULL,
    event_type      TEXT NOT NULL,
    board_id        TEXT,
    actor           TEXT,
    detail          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log(ts);
CREATE INDEX IF NOT EXISTS idx_audit_log_event ON audit_log(event_type);

CREATE TABLE IF NOT EXISTS users (
    id              BIGSERIAL PRIMARY KEY,
    username        TEXT      NOT NULL UNIQUE,
    password_hash   TEXT      NOT NULL,
    created_at      DOUBLE PRECISION NOT NULL
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'operator';
-- Nullable: pre-existing accounts created before email/OTP signup was added
-- have no email on file. Only new signups are required (enforced in the API
-- layer, not here) to provide one.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email) WHERE email IS NOT NULL;
"""


def init() -> None:
    """Open the connection (autocommit), create schema if missing."""
    global _CONN
    with _LOCK:
        if _CONN is not None and not _CONN.closed:
            return
        s = get_settings()
        _CONN = psycopg.connect(s.database_url, autocommit=True, row_factory=dict_row)
        with _CONN.cursor() as cur:
            cur.execute(SCHEMA)


def close() -> None:
    global _CONN
    with _LOCK:
        if _CONN is not None and not _CONN.closed:
            _CONN.close()
        _CONN = None


@contextmanager
def conn():
    """Yield the global connection under the lock. Autocommit is on."""
    if _CONN is None or _CONN.closed:
        init()
    assert _CONN is not None
    with _LOCK:
        yield _CONN


def _q(sql: str, params: tuple = ()) -> List[Dict[str, Any]]:
    with conn() as c, c.cursor() as cur:
        cur.execute(sql, params)
        if cur.description:
            return list(cur.fetchall())
        return []


def _q_one(sql: str, params: tuple = ()) -> Optional[Dict[str, Any]]:
    rows = _q(sql, params)
    return rows[0] if rows else None


def _exec(sql: str, params: tuple = ()) -> None:
    with conn() as c, c.cursor() as cur:
        cur.execute(sql, params)


# ── audit log ────────────────────────────────────────────────────────────

def audit(event_type: str, detail: str = "", board_id: Optional[str] = None,
          actor: Optional[str] = "system") -> None:
    _exec(
        "INSERT INTO audit_log (ts, event_type, board_id, actor, detail) VALUES (%s, %s, %s, %s, %s)",
        (time.time(), event_type, board_id, actor, detail),
    )


def audit_tail(limit: int = 200, event_type: Optional[str] = None,
               board_id: Optional[str] = None) -> List[Dict[str, Any]]:
    where: List[str] = []
    args: List[Any] = []
    if event_type:
        where.append("event_type = %s")
        args.append(event_type)
    if board_id:
        where.append("board_id = %s")
        args.append(board_id)
    sql = "SELECT * FROM audit_log"
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY id DESC LIMIT %s"
    args.append(limit)
    return _q(sql, tuple(args))


# ── boards ──────────────────────────────────────────────────────────────

def upsert_board(board_id: str, hw_type: int, fw_version: str, bl_version: str,
                 ip: str, trial_mode: bool) -> Dict[str, Any]:
    now = time.time()
    with conn() as c, c.cursor() as cur:
        cur.execute("SELECT board_id, last_committed_fw FROM boards WHERE board_id=%s", (board_id,))
        existed = cur.fetchone()
        if existed is None:
            cur.execute(
                "INSERT INTO boards (board_id, hw_type, fw_version, bl_version, ip, first_seen, last_seen, trial_mode, last_committed_fw)"
                " VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                (board_id, hw_type, fw_version, bl_version, ip, now, now, trial_mode, fw_version),
            )
            # Inline audit (recursive call would deadlock the cursor)
            cur.execute(
                "INSERT INTO audit_log (ts, event_type, board_id, actor, detail) VALUES (%s,%s,%s,%s,%s)",
                (now, "BOARD_DISCOVERED", board_id, "system", f"hw=0x{hw_type:04x} fw={fw_version}"),
            )
        else:
            cur.execute(
                "UPDATE boards SET hw_type=%s, fw_version=%s, bl_version=%s, ip=%s, last_seen=%s, trial_mode=%s WHERE board_id=%s",
                (hw_type, fw_version, bl_version, ip, now, trial_mode, board_id),
            )
        # Anti-rollback ratchet — only advances; bumped on a confirmed commit.
        if not trial_mode:
            cur.execute(
                "UPDATE boards SET last_committed_fw=%s"
                " WHERE board_id=%s AND (last_committed_fw='' OR %s > last_committed_fw)",
                (fw_version, board_id, fw_version),
            )
        cur.execute("SELECT * FROM boards WHERE board_id=%s", (board_id,))
        return dict(cur.fetchone() or {})


def get_board(board_id: str) -> Optional[Dict[str, Any]]:
    return _q_one("SELECT * FROM boards WHERE board_id=%s", (board_id,))


def list_boards() -> List[Dict[str, Any]]:
    return _q("SELECT * FROM boards ORDER BY board_id")


def delete_board(board_id: str) -> None:
    _exec("DELETE FROM boards WHERE board_id=%s", (board_id,))
    audit("BOARD_REMOVED", "pruned or manually deleted", board_id=board_id)


# ── board_config ────────────────────────────────────────────────────────

def ensure_board_config(board_id: str) -> Dict[str, Any]:
    with conn() as c, c.cursor() as cur:
        cur.execute("SELECT * FROM board_config WHERE board_id=%s", (board_id,))
        row = cur.fetchone()
        if row is None:
            cur.execute(
                "INSERT INTO board_config (board_id, board_name, output_names, input_names, updated_at)"
                " VALUES (%s,%s,%s::jsonb,%s::jsonb,%s)",
                (board_id, board_id, json.dumps([""] * 15), json.dumps([""] * 4), time.time()),
            )
            cur.execute("SELECT * FROM board_config WHERE board_id=%s", (board_id,))
            row = cur.fetchone()
        return _decode_config(dict(row))


def _decode_config(row: Dict[str, Any]) -> Dict[str, Any]:
    # psycopg returns JSONB as already-parsed Python lists/dicts — no json.loads needed.
    row["output_names"] = row.get("output_names") or []
    row["input_names"] = row.get("input_names") or []
    return row


def update_board_config(board_id: str, board_name: Optional[str] = None,
                        output_names: Optional[List[str]] = None,
                        input_names: Optional[List[str]] = None) -> Dict[str, Any]:
    ensure_board_config(board_id)
    now = time.time()
    if board_name is not None:
        _exec("UPDATE board_config SET board_name=%s, updated_at=%s WHERE board_id=%s",
              (board_name, now, board_id))
    if output_names is not None:
        _exec("UPDATE board_config SET output_names=%s::jsonb, updated_at=%s WHERE board_id=%s",
              (json.dumps(output_names[:15]), now, board_id))
    if input_names is not None:
        _exec("UPDATE board_config SET input_names=%s::jsonb, updated_at=%s WHERE board_id=%s",
              (json.dumps(input_names[:4]), now, board_id))
    audit("CONFIG_UPDATE",
          f"name={board_name} outs={'yes' if output_names else 'no'} ins={'yes' if input_names else 'no'}",
          board_id=board_id)
    row = _q_one("SELECT * FROM board_config WHERE board_id=%s", (board_id,))
    return _decode_config(dict(row)) if row else {}


# ── timer presets ───────────────────────────────────────────────────────

def list_timer_presets(board_id: str) -> List[Dict[str, Any]]:
    return [_decode_timer(r) for r in _q(
        "SELECT * FROM timer_preset WHERE board_id=%s ORDER BY id", (board_id,))]


def _decode_timer(row: Dict[str, Any]) -> Dict[str, Any]:
    row["outputs"] = row.get("outputs") or []
    row["enabled"] = bool(row.get("enabled"))
    return row


def create_timer_preset(board_id: str, name: str, outputs: List[dict],
                        enabled: bool = True) -> Dict[str, Any]:
    with conn() as c, c.cursor() as cur:
        cur.execute(
            "INSERT INTO timer_preset (board_id, name, outputs, enabled, created_at)"
            " VALUES (%s,%s,%s::jsonb,%s,%s) RETURNING *",
            (board_id, name, json.dumps(outputs), enabled, time.time()),
        )
        row = cur.fetchone()
    audit("TIMER_CREATE", f"name={name}", board_id=board_id)
    return _decode_timer(dict(row))


def delete_timer_preset(timer_id: int) -> None:
    _exec("DELETE FROM timer_preset WHERE id=%s", (timer_id,))
    audit("TIMER_DELETE", f"id={timer_id}")


def toggle_timer_preset(timer_id: int) -> None:
    _exec("UPDATE timer_preset SET enabled = NOT enabled WHERE id=%s", (timer_id,))


# ── input rules ─────────────────────────────────────────────────────────

def list_input_rules(board_id: str) -> List[Dict[str, Any]]:
    return [_decode_rule(r) for r in _q(
        "SELECT * FROM input_rule WHERE board_id=%s ORDER BY id", (board_id,))]


def _decode_rule(row: Dict[str, Any]) -> Dict[str, Any]:
    row["actions"] = row.get("actions") or []
    row["enabled"] = bool(row.get("enabled"))
    return row


def create_input_rule(board_id: str, name: str, input_index: int, trigger: str,
                      actions: List[dict], enabled: bool = True,
                      linked_timer_id: Optional[int] = None) -> Dict[str, Any]:
    with conn() as c, c.cursor() as cur:
        cur.execute(
            "INSERT INTO input_rule (board_id, name, input_index, trigger, actions, enabled, linked_timer_id, created_at)"
            " VALUES (%s,%s,%s,%s,%s::jsonb,%s,%s,%s) RETURNING *",
            (board_id, name, input_index, trigger, json.dumps(actions), enabled,
             linked_timer_id, time.time()),
        )
        row = cur.fetchone()
    audit("RULE_CREATE", f"name={name} input={input_index} trigger={trigger}", board_id=board_id)
    return _decode_rule(dict(row))


def delete_input_rule(rule_id: int) -> None:
    _exec("DELETE FROM input_rule WHERE id=%s", (rule_id,))
    audit("RULE_DELETE", f"id={rule_id}")


def toggle_input_rule(rule_id: int) -> None:
    _exec("UPDATE input_rule SET enabled = NOT enabled WHERE id=%s", (rule_id,))


# ── OTA sessions ────────────────────────────────────────────────────────

def insert_ota_session(session_id: str, board_id: str, state: str,
                       bytes_total: int, fw_version: str, fw_filename: str) -> Dict[str, Any]:
    now = time.time()
    with conn() as c, c.cursor() as cur:
        cur.execute(
            "INSERT INTO ota_session (session_id, board_id, state, bytes_total, fw_version, fw_filename, started_at, updated_at)"
            " VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
            (session_id, board_id, state, bytes_total, fw_version, fw_filename, now, now),
        )
        row = cur.fetchone()
    audit("OTA_START", f"fw={fw_version} file={fw_filename}", board_id=board_id)
    return dict(row)


def update_ota_session(session_id: str, **fields: Any) -> Optional[Dict[str, Any]]:
    allowed = {"state", "progress_pct", "bytes_done", "message", "error", "finished_at"}
    fields = {k: v for k, v in fields.items() if k in allowed}
    if not fields:
        return None
    sets = ", ".join(f"{k} = %s" for k in fields.keys())
    args: List[Any] = list(fields.values())
    args.extend([time.time(), session_id])
    sql = f"UPDATE ota_session SET {sets}, updated_at = %s WHERE session_id = %s RETURNING *"
    with conn() as c, c.cursor() as cur:
        cur.execute(sql, tuple(args))
        row = cur.fetchone()
    return dict(row) if row else {}


def list_ota_sessions(board_id: Optional[str] = None, limit: int = 200) -> List[Dict[str, Any]]:
    if board_id:
        return _q("SELECT * FROM ota_session WHERE board_id=%s ORDER BY started_at DESC LIMIT %s",
                  (board_id, limit))
    return _q("SELECT * FROM ota_session ORDER BY started_at DESC LIMIT %s", (limit,))


def get_ota_session(session_id: str) -> Optional[Dict[str, Any]]:
    return _q_one("SELECT * FROM ota_session WHERE session_id=%s", (session_id,))


# ── users ───────────────────────────────────────────────────────────────

def create_user(username: str, password_hash: str, email: Optional[str] = None, role: str = "operator") -> Dict[str, Any]:
    row = _q_one(
        "INSERT INTO users (username, password_hash, email, role, created_at) VALUES (%s, %s, %s, %s, %s) "
        "RETURNING id, username, email, role, created_at",
        (username, password_hash, email, role, time.time()),
    )
    audit("USER_SIGNUP", f"username={username} role={role}")
    return dict(row) if row else {}


def get_user_by_username(username: str) -> Optional[Dict[str, Any]]:
    return _q_one("SELECT * FROM users WHERE username=%s", (username,))


def get_user_by_email(email: str) -> Optional[Dict[str, Any]]:
    return _q_one("SELECT * FROM users WHERE email=%s", (email,))


def get_user_by_id(user_id: int) -> Optional[Dict[str, Any]]:
    return _q_one("SELECT id, username, role, created_at FROM users WHERE id=%s", (user_id,))
