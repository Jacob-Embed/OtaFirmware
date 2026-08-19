"""Hermes OTA backend — FastAPI app.

Single process exposing:
    - MQTT broker (amqtt) on tcp/1883
    - MQTT client (paho-mqtt) subscribing to hermes/+/announce and hermes/+/ota/status
    - HTTP file server for firmware images at /firmware/*
    - REST API for the React UI (board list, firmware upload, OTA start/abort)
    - WebSocket /ws/events for live updates to the UI

Run:
    python -m ota.main
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import sys
import time
import urllib.request
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import paho.mqtt.client as mqtt
from fastapi import Depends, FastAPI, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__
from . import db
from .auth import create_access_token, get_current_user, get_current_user_ws, hash_password, verify_password
from . import otp as otp_module
from .broker import BrokerManager
from .config import get_settings
from .image import (
    HEADER_SIZE,
    MAGIC,
    build_image,
    elf_to_flat_binary,
    is_elf,
    override_version,
    split_image,
    validate_payload,
)
from .proto import hermes_pb2 as pb
from google.protobuf.message import DecodeError
from .tcp_push import TcpPushServer
from .serial_link import SerialLink, MSG_ANNOUNCE, MSG_OTA_STATUS, MSG_OTA_CMD, list_ports as list_serial_ports
from . import usb_can

# ── Configuration ────────────────────────────────────────────────────────

_SETTINGS = get_settings()
BACKEND_PORT = _SETTINGS.api_port
MQTT_HOST = _SETTINGS.broker_client_host
MQTT_PORT = _SETTINGS.broker_client_port
TCP_PUSH_PORT = _SETTINGS.tcp_push_port
ROOT = Path(__file__).resolve().parent
FW_DIR = Path(_SETTINGS.firmware_dir)
FW_DIR.mkdir(parents=True, exist_ok=True)
ONLINE_WINDOW_S = _SETTINGS.online_window_s
STALE_BOARD_PRUNE_S = _SETTINGS.stale_board_prune_s

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-5s %(name)s | %(message)s",
)
log = logging.getLogger("ota.main")


# ── Shutdown ─────────────────────────────────────────────────────────────
# The packaged exe has no window-close hook: the browser window (Chrome/Edge
# --app mode, or a plain tab) is a separate OS process from this one, so
# closing it leaves this server running forever with nothing to notice.
# The UI (HermesContext) pings /app/heartbeat every 3s while open and fires
# /app/close (via navigator.sendBeacon) on beforeunload/pagehide; if neither
# arrives for a while (window/process killed outright) the watchdog below
# catches it anyway. Either path calls os._exit() directly — a hard stop
# guarantees the process actually leaves Task Manager, which a "graceful"
# uvicorn shutdown can't promise with long-lived /ws/bus and /ws/events
# connections potentially still open.
_last_heartbeat_ts: Optional[float] = None
# This is the ONLY shutdown signal there is — HermesContext.tsx deliberately
# does NOT fire an explicit close signal on beforeunload/pagehide (those
# fire for a plain tab refresh too, not just a real close, and there's no
# reliable way to tell the two apart from the page's side — see that
# file's own comment). So every close, real or accidental, is detected
# purely by this heartbeat lapsing, which puts this constant on both sides
# of the same trade-off at once:
#   - Too SHORT: browsers throttle setInterval in a backgrounded tab (the
#     screen locking/turning off, or switching to another window - not
#     closing this one); Chrome's "intensive throttling" of hidden tabs can
#     slow a 3s heartbeat down to roughly once per MINUTE, which blew
#     straight through the original 30s just from the screen turning off,
#     killing the whole app (Postgres included) out from under an active
#     CAN session with nobody having closed anything.
#   - Too LONG: a genuine, intentional close (clicking the window's X) now
#     takes this entire window to actually exit, since there is no faster
#     path - 180s meant a real close could sit visibly in Task Manager for
#     up to three minutes, which reads as "won't close" even though nothing
#     is actually broken.
# 60s is a middle ground: survives a normal screen-lock/alt-tab without
# false-triggering, while keeping a genuine close from taking more than a
# minute. It does NOT survive Chrome's most extreme background-throttling
# case (screen off for several minutes straight) - if that turns out to
# matter in practice, the real fix is a proper instant-close signal that
# can tell a real close apart from a refresh, not stretching this number
# further in either direction.
_HEARTBEAT_TIMEOUT_S = 60.0
_shutdown_callback = None  # set by ota.launcher before uvicorn starts — stops the bundled Postgres child process, which os._exit() would otherwise orphan


def set_shutdown_callback(cb) -> None:
    global _shutdown_callback
    _shutdown_callback = cb


def _request_shutdown(reason: str) -> None:
    log.info("Shutting down (%s).", reason)
    if _shutdown_callback is not None:
        try:
            _shutdown_callback()
        except Exception:
            log.exception("shutdown callback failed")
    os._exit(0)


async def _heartbeat_watchdog() -> None:
    while True:
        await asyncio.sleep(2.0)
        if _last_heartbeat_ts is not None and time.time() - _last_heartbeat_ts > _HEARTBEAT_TIMEOUT_S:
            _request_shutdown("no UI heartbeat")
            return


# ── App state ────────────────────────────────────────────────────────────

class Board(BaseModel):
    board_id: str
    hw_type: int = 0
    fw_version: str = ""
    bl_version: str = ""
    ip: str = ""
    last_seen: float = 0.0
    trial_mode: bool = False
    online: bool = False
    # Hercules-compat fields — populated from CAN-frame traffic so the original
    # Dashboard / BoardControl / BoardConfig pages keep working unchanged.
    inputs: List[bool] = []                        # 4 DI bits from 0x280+N
    outputs: List[bool] = []                       # 15 DO bits (host-driven, derived from TX)
    di_status: int = 0                              # raw byte from 0x280+N

    def as_legacy(self) -> dict:
        """Return a unified dict carrying BOTH the new and legacy field names so
        every page in the dashboard can read what it expects."""
        inputs = self.inputs or [False, False, False, False]
        outputs = self.outputs or [False] * 15
        d = self.model_dump()
        d.update({
            "id":             self.board_id,                  # legacy alias
            "status":         "online" if self.online else "offline",
            "last_heartbeat": int(self.last_seen * 1000) if self.last_seen else 0,
            "port":           0,
            "inputs":         inputs,
            "outputs":        outputs,
        })
        return d


class OtaSession(BaseModel):
    session_id: str
    board_id: str
    state: str = "INIT"            # INIT / READY / DOWNLOADING / VERIFY / COMMIT / COMMITTED / FAILED / ABORTED
    progress_pct: float = 0.0
    bytes_total: int = 0
    bytes_done: int = 0
    started_at: float = 0.0
    updated_at: float = 0.0
    message: Optional[str] = None
    error: Optional[str] = None


class FirmwareInfo(BaseModel):
    filename: str
    hw_type: int
    fw_version: str
    image_size: int
    image_sha256: str
    image_crc32: str
    build_timestamp: int
    signed: bool
    url: str


class SendSignupOtpReq(BaseModel):
    email: str


class SignupReq(BaseModel):
    username: str
    email: str
    password: str
    otp: str


class LoginReq(BaseModel):
    username: str
    password: str


class StartOtaReq(BaseModel):
    board_ids: List[str]
    firmware_filename: Optional[str] = None    # falls back to state.active_firmware


class SetBulkTransportReq(BaseModel):
    mode: str      # "http" | "tcp"


class OverrideVersionReq(BaseModel):
    fw_version: str


class SerialConnectReq(BaseModel):
    port: str
    baud: int = 115200
    board_id: Optional[str] = None    # one board per serial link; defaults to "serial-<port>"


class AppState:
    def __init__(self) -> None:
        self.broker = BrokerManager()
        self.mqtt_client: Optional[mqtt.Client] = None
        self.mqtt_ready = asyncio.Event()
        self.boards: Dict[str, Board] = {}

        # Firmware library — multiple images can be loaded at once.
        self.firmware_library: Dict[str, FirmwareInfo] = {}   # keyed by filename
        self.firmware_paths: Dict[str, Path] = {}
        self.active_firmware: Optional[str] = None            # filename

        # Bulk transport — how firmware bytes are fetched (control plane stays MQTT-only).
        self.bulk_transport: str = "http"      # "http" | "tcp"
        self.tcp_push = TcpPushServer(_SETTINGS.api_host, TCP_PUSH_PORT, self.resolve_firmware_path)

        # Board link — how a board's OTA traffic reaches this host.
        self.board_links: Dict[str, str] = {}   # board_id -> "mqtt" | "serial"
        self.serial_link = SerialLink(on_frame=lambda t, p: self.on_serial_frame(t, p))
        self.serial_link_board_id: Optional[str] = None

        self.sessions: Dict[str, OtaSession] = {}
        self.session_by_board: Dict[str, str] = {}     # latest session per board
        self.ws_clients: Set[WebSocket] = set()       # event-stream UI clients
        self.bus_ws_clients: Set[WebSocket] = set()   # CAN-frame bus bridge clients
        self.loop: Optional[asyncio.AbstractEventLoop] = None

    def resolve_firmware_path(self, filename: str) -> Optional[Path]:
        """Used by the TCP push server to resolve a requested filename to a path."""
        return self.firmware_paths.get(filename)

    def on_serial_frame(self, msg_type: int, payload: bytes) -> None:
        """Called from the serial reader thread — must stay thread-safe (mirrors
        how paho-mqtt's callback thread already touches this same state)."""
        board_id = self.serial_link_board_id
        if board_id is None:
            return
        try:
            if msg_type == MSG_ANNOUNCE:
                ann = pb.Announce()
                ann.ParseFromString(payload)
                self.board_links[board_id] = "serial"
                _handle_announce(board_id, ann)
            elif msg_type == MSG_OTA_STATUS:
                st = pb.OtaStatus()
                st.ParseFromString(payload)
                _handle_ota_status(board_id, st)
        except DecodeError:
            log.warning("serial_link: protobuf decode failed for board %s", board_id)

    def online_check_tick(self) -> None:
        now = time.time()
        stale_ids: List[str] = []
        for b in self.boards.values():
            new_online = (now - b.last_seen) <= ONLINE_WINDOW_S
            if new_online != b.online:
                b.online = new_online
                asyncio.create_task(self._broadcast({"type": "board_update", "board": b.model_dump()}))
            if now - b.last_seen > STALE_BOARD_PRUNE_S:
                stale_ids.append(b.board_id)
        # Boards that have been offline for a very long time (default 24h) are
        # dropped entirely rather than lingering forever — there was no TTL/
        # prune mechanism before this, so a one-off test/phantom board would
        # otherwise sit in the fleet list permanently.
        for board_id in stale_ids:
            del self.boards[board_id]
            db.delete_board(board_id)
            asyncio.create_task(self._broadcast({"type": "board_removed", "board_id": board_id}))

    async def _broadcast(self, msg: dict) -> None:
        dead: List[WebSocket] = []
        for ws in list(self.ws_clients):
            try:
                await ws.send_json(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.ws_clients.discard(ws)

    def push(self, msg: dict) -> None:
        """Thread-safe broadcast — call from any thread."""
        if self.loop is None:
            return
        self.loop.call_soon_threadsafe(asyncio.create_task, self._broadcast(msg))

    async def _broadcast_bus(self, msg: dict) -> None:
        dead: List[WebSocket] = []
        for ws in list(self.bus_ws_clients):
            try:
                await ws.send_json(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.bus_ws_clients.discard(ws)

    def push_bus(self, msg: dict) -> None:
        """Push a CAN-frame envelope to all bus-WS clients from any thread."""
        if self.loop is None:
            return
        self.loop.call_soon_threadsafe(asyncio.create_task, self._broadcast_bus(msg))

    def push_event(self, event_type: str, detail: str, board_id: Optional[str] = None) -> None:
        self.push({
            "type": "event",
            "event_type": event_type,
            "detail": detail,
            "board_id": board_id,
            "ts": time.time(),
        })


state = AppState()


# ── MQTT client (paho, runs its own thread) ──────────────────────────────

def _on_connect(client: mqtt.Client, userdata, flags, rc, properties=None) -> None:
    log.info("MQTT client connected rc=%s", rc)
    client.subscribe("hermes/+/announce", qos=1)
    client.subscribe("hermes/+/ota/status", qos=1)
    client.subscribe("hermes/+/can/rx", qos=0)
    if state.loop is not None:
        state.loop.call_soon_threadsafe(state.mqtt_ready.set)


def _on_disconnect(client, userdata, disconnect_flags=None, rc=None, properties=None) -> None:
    log.warning("MQTT client disconnected rc=%s", rc)


def _on_message(client, userdata, msg) -> None:
    """All MQTT payloads are protobuf bytes — no JSON on the wire."""
    parts = msg.topic.split("/")
    if len(parts) < 3 or parts[0] != "hermes":
        return
    board_id = parts[1]
    raw = msg.payload or b""

    try:
        if parts[-1] == "announce":
            ann = pb.Announce()
            ann.ParseFromString(raw)
            _handle_announce(board_id, ann)
        elif len(parts) >= 4 and parts[2] == "ota" and parts[3] == "status":
            st = pb.OtaStatus()
            st.ParseFromString(raw)
            _handle_ota_status(board_id, st)
        elif len(parts) >= 4 and parts[2] == "can" and parts[3] == "rx":
            f = pb.CanFrame()
            f.ParseFromString(raw)
            _handle_can_rx(board_id, f)
    except DecodeError as e:
        log.warning("protobuf decode failed on %s: %s (first 32 bytes: %r)",
                    msg.topic, e, raw[:32])


def _handle_can_rx(board_id: str, f: "pb.CanFrame") -> None:
    """A board → host CAN frame. Update backend mirror state (DI/DO) and
    forward the frame to all WS bus clients so the Hercules pages render it."""
    can_id = f.can_id
    data_bytes = bytes(f.data)

    if 0x281 <= can_id <= 0x2E4 and data_bytes:
        # Input status — byte 0 bits [3:0] = DI4..DI1
        di = data_bytes[0] & 0x0F
        b = state.boards.get(board_id)
        if b is not None:
            new_inputs = [(di >> i) & 1 == 1 for i in range(4)]
            if new_inputs != b.inputs or di != b.di_status:
                b.inputs = new_inputs
                b.di_status = di
                state.push({"type": "board_update", "board": b.model_dump()})
    elif 0x301 <= can_id <= 0x364 and len(data_bytes) >= 2:
        # Output echo (DO state confirmation) — SRS extension.
        lo = data_bytes[0]
        hi = data_bytes[1]
        new_outputs = [
            *[((lo >> i) & 1) == 1 for i in range(8)],
            *[((hi >> i) & 1) == 1 for i in range(7)],
        ]
        b = state.boards.get(board_id)
        if b is not None and new_outputs != b.outputs:
            b.outputs = new_outputs
            state.push({"type": "board_update", "board": b.model_dump()})

    # ── WebSocket bridge: the React pages still speak the legacy
    # "ID#DATA\n" text format (we did not rewrite every page to protobuf).
    # Reconstruct that string here so SequenceControl, BoardControl etc.
    # keep working unchanged.
    frame_str = f"{can_id:03X}#{data_bytes.hex().upper()}\n"
    msg_out = {
        "message": frame_str.encode("utf-8").hex(),
        "format": "hex",
        "timestamp": _iso_now(),
        "board_id": board_id,
    }
    state.push_bus(msg_out)


def _iso_now() -> str:
    import datetime as _dt
    return _dt.datetime.now(_dt.timezone.utc).isoformat()


def _semver_tuple(v: str) -> tuple:
    """Best-effort 'M.m.p' → (M, m, p). Non-numeric segments compare as 0."""
    parts = (v or "0.0.0").split(".")
    out = []
    for p in parts[:3]:
        try:
            out.append(int(p))
        except ValueError:
            out.append(0)
    while len(out) < 3:
        out.append(0)
    return tuple(out)


def _semver_lt(a: str, b: str) -> bool:
    """True if semver `a` is strictly less than `b`. Powers anti-rollback."""
    return _semver_tuple(a) < _semver_tuple(b)


def _handle_announce(board_id: str, ann: "pb.Announce") -> None:
    now = time.time()
    b = state.boards.get(board_id)
    is_new = b is None
    if is_new:
        b = Board(board_id=board_id, last_seen=now, online=True)
        state.boards[board_id] = b
        state.push_event("BOARD_ONLINE", f"discovered {board_id}", board_id)
    b.hw_type    = int(ann.hw_type) if ann.hw_type else b.hw_type
    b.fw_version = ann.fw_version    or b.fw_version
    b.bl_version = ann.bl_version    or b.bl_version
    b.ip         = ann.ip            or b.ip
    b.trial_mode = bool(ann.trial_mode)
    b.last_seen  = now
    b.online     = True
    # Persist to SQLite — last_committed_fw ratchet is updated whenever the
    # board announces with trial_mode=false (i.e. confirms a commit).
    try:
        db.upsert_board(board_id, b.hw_type, b.fw_version, b.bl_version, b.ip, b.trial_mode)
    except Exception:
        log.exception("db.upsert_board failed for %s", board_id)
    state.push({"type": "board_update", "board": b.model_dump()})


def _handle_ota_status(board_id: str, st: "pb.OtaStatus") -> None:
    session_id = st.session_id
    if not session_id:
        log.warning("OTA status without session_id from %s", board_id)
        return
    s = state.sessions.get(session_id)
    if s is None:
        log.warning("OTA status for unknown session %s from %s", session_id, board_id)
        return
    s.updated_at = time.time()
    op = st.WhichOneof("op")

    if op == "ready":
        s.state = "READY"
        s.message = f"bootloader v{st.ready.bl_version} ready, free={st.ready.free_space}"
    elif op == "progress":
        s.state = "DOWNLOADING"
        s.bytes_done = int(st.progress.bytes_done)
        s.bytes_total = int(st.progress.bytes_total) or s.bytes_total
        if s.bytes_total:
            s.progress_pct = round(100 * s.bytes_done / s.bytes_total, 1)
    elif op == "finish_ok":
        s.state = "VERIFY"
        s.progress_pct = 100.0
        s.message = "image downloaded, verifying"
    elif op == "verify_ok":
        s.state = "VERIFY"
        s.message = "signature OK — sending COMMIT"
        _send_cmd_commit(board_id, session_id)
    elif op == "verify_fail":
        s.state = "FAILED"
        s.error = f"verify failed: {st.verify_fail.reason}"
        state.push_event("OTA_FAIL", s.error, board_id)
    elif op == "committed":
        s.state = "COMMITTED"
        s.message = f"new fw {st.committed.new_fw}"
        state.push_event("OTA_COMMITTED", s.message, board_id)
        _send_cmd_confirm(board_id, session_id)
    elif op == "error":
        s.state = "FAILED"
        s.error = st.error.reason or "unknown"
        state.push_event("OTA_FAIL", s.error, board_id)
    else:
        log.info("Unhandled status op=%s from %s", op, board_id)

    # Persist the latest snapshot. Terminal states close out the row.
    try:
        finished_at = time.time() if s.state in ("COMMITTED", "FAILED", "ABORTED") else None
        db.update_ota_session(
            session_id,
            state=s.state,
            progress_pct=s.progress_pct,
            bytes_done=s.bytes_done,
            message=s.message,
            error=s.error,
            finished_at=finished_at,
        )
    except Exception:
        log.exception("db.update_ota_session failed for %s", session_id)

    state.push({"type": "session", "session": s.model_dump()})


def _publish_cmd(board_id: str, cmd: "pb.OtaCmd") -> None:
    """Route an outbound OtaCmd to whichever link this board is on. Every
    board defaults to MQTT; boards bridged over ota/serial_link.py get their
    commands written to the serial port instead."""
    if state.board_links.get(board_id) == "serial" and state.serial_link.state == "connected":
        state.serial_link.send(MSG_OTA_CMD, cmd.SerializeToString())
        log.info("→ serial(%s) %s", state.serial_link.port, cmd.WhichOneof("op"))
        return
    if state.mqtt_client is None:
        return
    topic = f"hermes/{board_id}/ota/cmd"
    state.mqtt_client.publish(topic, cmd.SerializeToString(), qos=1)
    log.info("→ %s %s", topic, cmd.WhichOneof("op"))


def _send_cmd_init(board_id: str, session_id: str, fw: "FirmwareInfo") -> None:
    cmd = pb.OtaCmd(session_id=session_id)
    cmd.init.hw_type      = fw.hw_type
    cmd.init.fw_version   = fw.fw_version
    cmd.init.image_size   = fw.image_size
    cmd.init.image_sha256 = fw.image_sha256
    cmd.init.image_crc32  = fw.image_crc32
    cmd.init.signed_image = fw.signed
    _publish_cmd(board_id, cmd)


def _send_cmd_start(board_id: str, session_id: str, url: str, etag: str = "") -> None:
    cmd = pb.OtaCmd(session_id=session_id)
    cmd.start.url  = url
    cmd.start.etag = etag
    _publish_cmd(board_id, cmd)


def _send_cmd_commit(board_id: str, session_id: str) -> None:
    cmd = pb.OtaCmd(session_id=session_id)
    cmd.commit.SetInParent()                # ensures empty message is set
    _publish_cmd(board_id, cmd)


def _send_cmd_confirm(board_id: str, session_id: str) -> None:
    cmd = pb.OtaCmd(session_id=session_id)
    cmd.confirm.SetInParent()
    _publish_cmd(board_id, cmd)


def _send_cmd_abort(board_id: str, session_id: str, reason: str = "") -> None:
    cmd = pb.OtaCmd(session_id=session_id)
    cmd.abort.reason = reason
    _publish_cmd(board_id, cmd)


# ── Background tasks ─────────────────────────────────────────────────────

async def _online_check_loop() -> None:
    while True:
        await asyncio.sleep(1.0)
        state.online_check_tick()


# ── Lifespan ─────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    state.loop = asyncio.get_running_loop()

    # Initialize database (creates schema if missing, opens WAL connection).
    db.init()
    db.audit("BACKEND_START", f"version=0.1.0 api={_SETTINGS.api_port}")

    # Rehydrate the in-memory board cache from disk so the fleet doesn't
    # appear empty before the first announce after a restart.
    for row in db.list_boards():
        state.boards[row["board_id"]] = Board(
            board_id=row["board_id"],
            hw_type=row["hw_type"],
            fw_version=row["fw_version"],
            bl_version=row["bl_version"],
            ip=row["ip"],
            last_seen=row["last_seen"],
            trial_mode=bool(row["trial_mode"]),
            online=False,                 # marked online on next heartbeat
        )

    # Start broker (only if running embedded)
    if _SETTINGS.broker_embedded:
        try:
            await state.broker.start()
        except Exception:
            log.exception("Broker did not start — continuing; UI can retry manually.")

    # Start MQTT client (paho, threaded). Honours username/password + TLS when set.
    client = mqtt.Client(client_id="hermes-backend", protocol=mqtt.MQTTv311,
                         callback_api_version=mqtt.CallbackAPIVersion.VERSION2)
    if _SETTINGS.broker_username:
        client.username_pw_set(_SETTINGS.broker_username, _SETTINGS.broker_password or "")
    if _SETTINGS.broker_tls_enabled:
        import ssl as _ssl
        client.tls_set(
            ca_certs=_SETTINGS.broker_tls_ca,
            certfile=_SETTINGS.broker_tls_cert,
            keyfile=_SETTINGS.broker_tls_key,
            cert_reqs=_ssl.CERT_REQUIRED,
            tls_version=_ssl.PROTOCOL_TLS_CLIENT,
        )
    client.on_connect = _on_connect
    client.on_disconnect = _on_disconnect
    client.on_message = _on_message
    state.mqtt_client = client

    try:
        client.connect_async(MQTT_HOST, MQTT_PORT, keepalive=30)
        client.loop_start()
    except Exception:
        log.exception("MQTT client failed to start")

    task = asyncio.create_task(_online_check_loop())
    watchdog_task = asyncio.create_task(_heartbeat_watchdog())

    try:
        yield
    finally:
        task.cancel()
        watchdog_task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        try:
            await watchdog_task
        except asyncio.CancelledError:
            pass
        try:
            client.loop_stop()
            client.disconnect()
        except Exception:
            pass
        try:
            await state.broker.stop()
        except Exception:
            log.exception("Broker shutdown failed")
        try:
            await state.tcp_push.stop()
        except Exception:
            log.exception("TCP push server shutdown failed")
        if state.serial_link.state == "connected":
            state.serial_link.disconnect()
        db.audit("BACKEND_STOP", "")
        db.close()


# ── App & routes ─────────────────────────────────────────────────────────

app = FastAPI(title="Hermes OTA", version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_SETTINGS.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health():
    return {
        "ok": True,
        "broker": state.broker.state,
        "boards": len(state.boards),
        "sessions": len(state.sessions),
        "firmware_loaded": state.active_firmware is not None,
    }


_update_cache: Dict[str, Any] = {"checked_at": 0.0, "result": None}
_UPDATE_CACHE_SECONDS = 3600  # re-check the manifest at most once an hour


def _version_tuple(v: str) -> tuple:
    return tuple(int(p) for p in v.split(".") if p.isdigit())


def _fetch_update_manifest(url: str) -> Dict[str, Any]:
    # urllib handles http://, https://, and ftp:// natively; a bare path with
    # no "://" (including a UNC path like \\FILESERVER\releases\manifest.json)
    # is read directly as a local/network filesystem path instead.
    if "://" in url:
        with urllib.request.urlopen(url, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))
    return json.loads(Path(url).read_text(encoding="utf-8"))


@app.get("/app/update-check")
async def update_check():
    """Phase 1 update notification (see INSTALLER_ARCHITECTURE.md §4). Compares
    the running version against a manifest published wherever new builds get
    dropped (LAN share, static HTTP folder, or FTP server) and reports whether
    a newer build exists. Never downloads or installs anything itself — this
    only tells the UI whether to show an "update available" banner."""
    manifest_url = _SETTINGS.update_manifest_url.strip()
    if not manifest_url:
        return {"enabled": False}

    now = time.time()
    cached = _update_cache["result"]
    if cached is not None and (now - _update_cache["checked_at"]) < _UPDATE_CACHE_SECONDS:
        return cached

    try:
        manifest = _fetch_update_manifest(manifest_url)
        latest = str(manifest.get("latest_version", "")).strip()
        update_available = bool(latest) and _version_tuple(latest) > _version_tuple(__version__)
        result: Dict[str, Any] = {
            "enabled": True,
            "current_version": __version__,
            "latest_version": latest or __version__,
            "update_available": update_available,
            "windows_installer_url": manifest.get("windows_installer_url"),
            "linux_installer_url": manifest.get("linux_installer_url"),
            "notes_url": manifest.get("notes_url"),
            "released": manifest.get("released"),
        }
    except Exception as e:
        log.warning("Update check failed (%s) — continuing without it", e)
        result = {"enabled": True, "current_version": __version__, "update_available": False, "error": str(e)}

    _update_cache["result"] = result
    _update_cache["checked_at"] = now
    return result


@app.post("/app/heartbeat")
async def app_heartbeat():
    global _last_heartbeat_ts
    _last_heartbeat_ts = time.time()
    return {"ok": True}


@app.post("/app/close")
async def app_close():
    _request_shutdown("UI closed")
    return {"ok": True}  # unreachable once os._exit() runs; harmless if it ever isn't


# ── Auth ──────────────────────────────────────────────────────────────────

MIN_PASSWORD_LEN = 8


@app.post("/auth/signup/send-otp")
async def auth_signup_send_otp(req: SendSignupOtpReq):
    email = req.email.strip().lower()
    if "@" not in email or "." not in email.split("@")[-1]:
        raise HTTPException(400, "invalid email address")
    if db.get_user_by_email(email) is not None:
        raise HTTPException(409, "an account with this email already exists")
    code = otp_module.generate_and_store_otp(email)
    # OTP is keyed by (and verified against) the signup email regardless —
    # only the actual SMTP recipient changes when this override is set.
    recipient = get_settings().otp_static_recipient.strip() or email
    try:
        otp_module.send_otp_email(recipient, code)
    except Exception as e:
        raise HTTPException(500, f"failed to send verification email: {e}")
    # The UI shows this back to the operator ("code sent to ___") — must be
    # the real recipient, not the signup email, or the two visibly disagree
    # whenever HERMES_OTP_STATIC_RECIPIENT is set.
    return {"ok": True, "sent_to": recipient}


@app.post("/auth/signup")
async def auth_signup(req: SignupReq):
    username = req.username.strip()
    email = req.email.strip().lower()
    if len(username) < 3:
        raise HTTPException(400, "username must be at least 3 characters")
    if "@" not in email:
        raise HTTPException(400, "invalid email address")
    if len(req.password) < MIN_PASSWORD_LEN:
        raise HTTPException(400, f"password must be at least {MIN_PASSWORD_LEN} characters")
    if db.get_user_by_username(username) is not None:
        raise HTTPException(409, "username already taken")
    if db.get_user_by_email(email) is not None:
        raise HTTPException(409, "an account with this email already exists")
    if not otp_module.verify_otp(email, req.otp):
        raise HTTPException(400, "invalid or expired verification code")
    # Every signup becomes Engineer directly — the OTP gate (verified above,
    # possibly redirected to one admin inbox via HERMES_OTP_STATIC_RECIPIENT)
    # is this app's actual approval step, not a role picker on the form.
    row = db.create_user(username, hash_password(req.password), email=email, role="engineer")
    token = create_access_token(row["id"], row["username"], row["role"])
    return {"token": token, "user": {"id": row["id"], "username": row["username"], "role": row["role"]}}


@app.post("/auth/login")
async def auth_login(req: LoginReq):
    row = db.get_user_by_username(req.username.strip())
    if row is None or not verify_password(req.password, row["password_hash"]):
        raise HTTPException(401, "invalid username or password")
    token = create_access_token(row["id"], row["username"], row["role"])
    return {"token": token, "user": {"id": row["id"], "username": row["username"], "role": row["role"]}}


@app.post("/auth/logout")
async def auth_logout():
    # Stateless JWT — nothing to invalidate server-side. The client drops its
    # token; this endpoint exists so the frontend has something to call.
    return {"ok": True}


@app.get("/auth/me")
async def auth_me(user: dict = Depends(get_current_user)):
    return user


@app.get("/boards")
async def list_boards(user: dict = Depends(get_current_user)):
    return [b.as_legacy() for b in state.boards.values()]


@app.delete("/boards/{board_id}")
async def remove_board(board_id: str, user: dict = Depends(get_current_user)):
    if board_id not in state.boards:
        raise HTTPException(404, "board not found")
    del state.boards[board_id]
    db.delete_board(board_id)
    state.push({"type": "board_removed", "board_id": board_id})
    return {"ok": True}


# ── Persisted config (SQLite via ota.db). Replaces the in-memory stubs.

def _config_dict(board_id: str) -> dict:
    cfg = db.ensure_board_config(board_id)
    cfg["timer_presets"] = db.list_timer_presets(board_id)
    cfg["input_rules"] = db.list_input_rules(board_id)
    return cfg


@app.get("/config")
async def get_all_configs(user: dict = Depends(get_current_user)):
    out: dict = {}
    # Include every discovered board so the UI sees a row even before any
    # config edits.
    for bid in state.boards.keys():
        out[bid] = _config_dict(bid)
    # Also include boards that exist in the DB but haven't been seen this run
    # (e.g. operator labelled a board, restarted the backend before the board
    # next came online).
    for row in db.list_boards():
        out.setdefault(row["board_id"], _config_dict(row["board_id"]))
    return out


@app.post("/config")
async def update_config(payload: dict, user: dict = Depends(get_current_user)):
    bid = payload.get("board_id")
    if not bid:
        raise HTTPException(400, "board_id required")
    cfg = db.update_board_config(
        bid,
        board_name=payload.get("board_name"),
        output_names=payload.get("output_names"),
        input_names=payload.get("input_names"),
    )
    cfg["timer_presets"] = db.list_timer_presets(bid)
    cfg["input_rules"] = db.list_input_rules(bid)
    return {"status": "ok", "config": cfg}


@app.get("/timers/{board_id}")
async def get_timers(board_id: str, user: dict = Depends(get_current_user)):
    return db.list_timer_presets(board_id)


@app.post("/timers")
async def create_timer(payload: dict, user: dict = Depends(get_current_user)):
    bid = payload.get("board_id")
    if not bid:
        raise HTTPException(400, "board_id required")
    timer = db.create_timer_preset(
        bid,
        name=payload.get("name", ""),
        outputs=payload.get("outputs", []),
        enabled=bool(payload.get("enabled", True)),
    )
    return {"status": "ok", "timer": timer}


@app.delete("/timers/{timer_id}")
async def delete_timer(timer_id: int, user: dict = Depends(get_current_user)):
    db.delete_timer_preset(timer_id)
    return {"status": "deleted"}


@app.patch("/timers/{timer_id}/toggle")
async def toggle_timer(timer_id: int, user: dict = Depends(get_current_user)):
    db.toggle_timer_preset(timer_id)
    return {"status": "toggled"}


@app.get("/rules/{board_id}")
async def get_rules(board_id: str, user: dict = Depends(get_current_user)):
    return db.list_input_rules(board_id)


@app.post("/rules")
async def create_rule(payload: dict, user: dict = Depends(get_current_user)):
    bid = payload.get("board_id")
    if not bid:
        raise HTTPException(400, "board_id required")
    rule = db.create_input_rule(
        bid,
        name=payload.get("name", ""),
        input_index=int(payload.get("input_index", 0)),
        trigger=payload.get("trigger", "high"),
        actions=payload.get("actions", []),
        enabled=bool(payload.get("enabled", True)),
        linked_timer_id=payload.get("linked_timer_id"),
    )
    return {"status": "ok", "rule": rule}


@app.delete("/rules/{rule_id}")
async def delete_rule(rule_id: int, user: dict = Depends(get_current_user)):
    db.delete_input_rule(rule_id)
    return {"status": "deleted"}


@app.patch("/rules/{rule_id}/toggle")
async def toggle_rule(rule_id: int, user: dict = Depends(get_current_user)):
    db.toggle_input_rule(rule_id)
    return {"status": "toggled"}


# ── Audit log endpoint — surfaces every persisted change to the UI ──

@app.get("/audit")
async def get_audit(limit: int = 200, event_type: Optional[str] = None,
                    board_id: Optional[str] = None, user: dict = Depends(get_current_user)):
    return db.audit_tail(limit=limit, event_type=event_type, board_id=board_id)


@app.get("/broker/state")
async def broker_state(user: dict = Depends(get_current_user)):
    return {"state": state.broker.state, "error": state.broker.error}


@app.post("/broker/start")
async def broker_start(user: dict = Depends(get_current_user)):
    try:
        await state.broker.start()
    except Exception as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
    state.push({"type": "broker_state", "state": state.broker.state})
    # reconnect MQTT client
    if state.mqtt_client is not None:
        try:
            state.mqtt_client.reconnect()
        except Exception:
            pass
    return {"ok": True, "state": state.broker.state}


@app.post("/broker/stop")
async def broker_stop(user: dict = Depends(get_current_user)):
    await state.broker.stop()
    state.push({"type": "broker_state", "state": state.broker.state})
    return {"ok": True, "state": state.broker.state}


# ── Firmware library — multiple images can be loaded at once ────────────

def _push_firmware_library() -> None:
    state.push({
        "type": "firmware_library",
        "items": [f.model_dump() for f in state.firmware_library.values()],
        "active": state.active_firmware,
    })


def _build_firmware_url(fname: str) -> str:
    if state.bulk_transport == "tcp":
        return f"tcp://{MQTT_HOST}:{TCP_PUSH_PORT}/{fname}"
    return f"http://{MQTT_HOST}:{BACKEND_PORT}/firmware/{fname}"


@app.post("/firmware", response_model=FirmwareInfo)
async def upload_firmware(file: UploadFile = File(...), user: dict = Depends(get_current_user)):
    raw = await file.read()
    if len(raw) < HEADER_SIZE:
        raise HTTPException(400, f"file too short ({len(raw)} bytes)")

    fname = file.filename or "firmware.bin"

    # Accept a raw .elf or a raw flat .bin directly, not just an already
    # signed/wrapped Hermes image — auto-extract (ELF PT_LOAD segments) and
    # wrap it as an UNSIGNED image so operators don't have to run
    # `ota/sign_image.py` by hand just to try a file out. This does NOT
    # bypass the signed-firmware policy below: an auto-wrapped image is
    # unsigned, so it's refused there exactly like any other unsigned
    # upload when require_signed_firmware is on.
    if raw[:4] != MAGIC:
        try:
            payload_in = elf_to_flat_binary(raw) if is_elf(raw) else raw
            raw = build_image(payload=payload_in, hw_type=1, fw_version="0.0.0")
            fname = f"{Path(fname).stem}.bin"
        except Exception as e:
            raise HTTPException(400, f"could not process firmware file: {e}")

    try:
        header, payload, _sig = split_image(raw)
    except Exception as e:
        raise HTTPException(400, f"invalid Hermes image: {e}")

    err = validate_payload(header, payload)
    if err:
        raise HTTPException(400, f"image integrity check failed: {err}")

    # SRS R2 — mandatory in production: refuse unsigned firmware.
    if _SETTINGS.require_signed_firmware and not header.signed:
        db.audit("FW_REJECTED", "unsigned image rejected by policy")
        raise HTTPException(400,
            "unsigned firmware refused by policy (HERMES_REQUIRE_SIGNED_FIRMWARE=true). "
            "Sign with: python -m ota.sign_image --out <file>")

    out_path = FW_DIR / fname
    out_path.write_bytes(raw)

    info = FirmwareInfo(
        filename=fname,
        hw_type=header.hw_type,
        fw_version=header.fw_version_str,
        image_size=header.image_size,
        image_sha256=header.image_sha256.hex(),
        image_crc32=f"{header.image_crc32:08X}",
        build_timestamp=header.build_timestamp,
        signed=header.signed,
        url=_build_firmware_url(fname),
    )
    state.firmware_library[fname] = info
    state.firmware_paths[fname] = out_path
    state.active_firmware = fname
    state.push({"type": "firmware", "firmware": info.model_dump()})
    _push_firmware_library()
    state.push_event("FW_LOADED", f"{fname} v{info.fw_version} ({info.image_size} B, signed={info.signed})")
    db.audit("FIRMWARE_UPLOAD", f"file={fname} v{info.fw_version} signed={info.signed} sha256={info.image_sha256[:16]}…")
    return info


@app.get("/firmware/list")
async def firmware_list(user: dict = Depends(get_current_user)):
    return {
        "items": [f.model_dump() for f in state.firmware_library.values()],
        "active": state.active_firmware,
    }


@app.post("/firmware/{filename}/activate")
async def firmware_activate(filename: str, user: dict = Depends(get_current_user)):
    if filename not in state.firmware_library:
        raise HTTPException(404, "not found in library")
    state.active_firmware = filename
    info = state.firmware_library[filename]
    state.push({"type": "firmware", "firmware": info.model_dump()})
    _push_firmware_library()
    db.audit("FIRMWARE_ACTIVATE", f"file={filename}")
    return {"ok": True, "active": filename}


# Manual version override (UI-F-34) — only ever safe on an unsigned image: the
# detached signature covers header bytes || payload, so patching fw_version on
# a signed image would silently invalidate a signature check without anyone
# noticing. Dev/unsigned images have no such guarantee to break.
@app.post("/firmware/{filename}/override-version")
async def firmware_override_version(filename: str, req: OverrideVersionReq, user: dict = Depends(get_current_user)):
    if filename not in state.firmware_library:
        raise HTTPException(404, "not found in library")
    path = state.firmware_paths[filename]
    raw = path.read_bytes()
    try:
        new_raw = override_version(raw, req.fw_version)
    except ValueError as e:
        raise HTTPException(400, str(e))
    path.write_bytes(new_raw)
    header, _payload, _sig = split_image(new_raw)
    old_version = state.firmware_library[filename].fw_version
    state.firmware_library[filename] = state.firmware_library[filename].model_copy(
        update={"fw_version": header.fw_version_str}
    )
    info = state.firmware_library[filename]
    state.push({"type": "firmware", "firmware": info.model_dump()})
    _push_firmware_library()
    db.audit("FIRMWARE_VERSION_OVERRIDE", f"file={filename} {old_version} -> {info.fw_version}")
    return {"ok": True, "fw_version": info.fw_version}


@app.delete("/firmware/{filename}")
async def firmware_delete(filename: str, user: dict = Depends(get_current_user)):
    if filename not in state.firmware_library:
        raise HTTPException(404, "not found in library")
    state.firmware_library.pop(filename, None)
    path = state.firmware_paths.pop(filename, None)
    if path is not None and path.exists():
        try:
            path.unlink()
        except Exception:
            log.exception("failed to delete firmware file %s", path)
    if state.active_firmware == filename:
        state.active_firmware = next(iter(state.firmware_library), None)
    _push_firmware_library()
    db.audit("FIRMWARE_DELETE", f"file={filename}")
    return {"ok": True, "active": state.active_firmware}


@app.get("/firmware/current")
async def firmware_current(user: dict = Depends(get_current_user)):
    if state.active_firmware is None:
        return JSONResponse({"ok": False, "detail": "no firmware loaded"}, status_code=404)
    return state.firmware_library[state.active_firmware]


# NOTE: deliberately NOT behind get_current_user — this is the board-facing
# HTTP bulk-transfer download (a board fetches its .bin directly from `fw.url`,
# built in _build_firmware_url). Boards have no JWT; they're a different kind
# of client than the operator browser session, same as MQTT boards authenticate
# via broker credentials instead of this API's tokens.
@app.get("/firmware/{filename}")
async def get_firmware(filename: str, request: Request):
    path = FW_DIR / filename
    if not path.exists():
        raise HTTPException(404, "not found")
    return FileResponse(path, media_type="application/octet-stream", filename=filename)


# ── Bulk transport (HTTP vs raw TCP) ─────────────────────────────────────

@app.get("/transport/tcp/state")
async def tcp_push_state(user: dict = Depends(get_current_user)):
    return {"state": state.tcp_push.state, "error": state.tcp_push.error, "port": state.tcp_push.port}


@app.post("/transport/tcp/start")
async def tcp_push_start(user: dict = Depends(get_current_user)):
    try:
        await state.tcp_push.start()
    except Exception as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
    state.push({"type": "tcp_push_state", "state": state.tcp_push.state})
    return {"ok": True, "state": state.tcp_push.state, "port": state.tcp_push.port}


@app.post("/transport/tcp/stop")
async def tcp_push_stop(user: dict = Depends(get_current_user)):
    await state.tcp_push.stop()
    state.push({"type": "tcp_push_state", "state": state.tcp_push.state})
    return {"ok": True, "state": state.tcp_push.state}


@app.post("/transport/bulk")
async def set_bulk_transport(req: SetBulkTransportReq, user: dict = Depends(get_current_user)):
    if req.mode not in ("http", "tcp"):
        raise HTTPException(400, "mode must be 'http' or 'tcp'")
    state.bulk_transport = req.mode
    # Re-derive URLs for the whole library so a subsequent OTA start uses the new transport.
    for fname, info in state.firmware_library.items():
        info.url = _build_firmware_url(fname)
    state.push({"type": "bulk_transport", "mode": state.bulk_transport})
    _push_firmware_library()
    db.audit("BULK_TRANSPORT_SET", f"mode={req.mode}")
    return {"ok": True, "mode": state.bulk_transport}


# ── Board link — USB / UART serial gateway (CAN uses /ws/bus below) ─────

@app.get("/link/serial/ports")
async def serial_ports(user: dict = Depends(get_current_user)):
    return {"ports": list_serial_ports()}


# ── Legacy CAN bus bridge (Connect.tsx) — real USB-CAN adapters ─────────
# Separate physical layer from the Hermes fleet/OTA link above: this is for
# putting an actual USB-CAN adapter "on bus" and watching/sending raw frames.

@app.get("/serial/detect")
async def serial_detect(user: dict = Depends(get_current_user)):
    return {
        "devices": usb_can.detect_devices(),
        "has_python_can": usb_can.has_python_can(),
        "has_serial": usb_can.has_pyserial(),
        "has_usb": True,
    }


@app.get("/link/serial/state")
async def serial_state(user: dict = Depends(get_current_user)):
    return {
        "state": state.serial_link.state,
        "error": state.serial_link.error,
        "port": state.serial_link.port,
        "baud": state.serial_link.baud,
        "board_id": state.serial_link_board_id,
    }


@app.post("/link/serial/connect")
async def serial_connect(req: SerialConnectReq, user: dict = Depends(get_current_user)):
    board_id = req.board_id or f"serial-{req.port}"
    try:
        state.serial_link.connect(req.port, req.baud)
    except Exception as e:
        return JSONResponse({"ok": False, "error": str(e)}, status_code=500)
    state.serial_link_board_id = board_id
    state.board_links[board_id] = "serial"
    state.push({"type": "serial_link_state", "state": state.serial_link.state, "board_id": board_id})
    state.push_event("SERIAL_LINK_UP", f"{req.port} @ {req.baud} baud -> {board_id}", board_id)
    return {"ok": True, "state": state.serial_link.state, "board_id": board_id}


@app.post("/link/serial/disconnect")
async def serial_disconnect(user: dict = Depends(get_current_user)):
    board_id = state.serial_link_board_id
    state.serial_link.disconnect()
    if board_id is not None:
        state.board_links.pop(board_id, None)
        state.push_event("SERIAL_LINK_DOWN", "operator disconnect", board_id)
    state.serial_link_board_id = None
    state.push({"type": "serial_link_state", "state": state.serial_link.state, "board_id": None})
    return {"ok": True, "state": state.serial_link.state}


# ── OTA control ─────────────────────────────────────────────────────────

@app.post("/ota/start")
async def ota_start(req: StartOtaReq, user: dict = Depends(get_current_user)):
    target_filename = req.firmware_filename or state.active_firmware
    if target_filename is None or target_filename not in state.firmware_library:
        raise HTTPException(400, "load (or select) a firmware image first")
    if not req.board_ids:
        raise HTTPException(400, "no boards selected")

    fw = state.firmware_library[target_filename]  # local alias

    # ── UI-F-34 — re-validate from disk immediately before every push ──
    # Metadata was parsed once at upload time; re-read + re-check now so a
    # push never ships against stale/incorrect cached metadata (e.g. the
    # stored file was edited or corrupted after upload).
    path = state.firmware_paths[target_filename]
    raw = path.read_bytes()
    try:
        header, payload, _sig = split_image(raw)
    except Exception as e:
        raise HTTPException(409, f"stored firmware file is unreadable — re-upload {target_filename}: {e}")
    err = validate_payload(header, payload)
    if err:
        raise HTTPException(409, f"stored firmware file no longer matches its own metadata — re-upload {target_filename}: {err}")
    if (header.hw_type, header.fw_version_str, header.image_size, header.signed) != (
        fw.hw_type, fw.fw_version, fw.image_size, fw.signed,
    ):
        raise HTTPException(409, f"stored firmware file changed since upload — re-upload {target_filename} before starting OTA")

    # ── SRS R3 — server-side anti-rollback gate ────────────────────────
    # Server-side check stops a rollback BEFORE we waste bandwidth shipping
    # the image. The board still re-checks (defense in depth).
    if _SETTINGS.enforce_anti_rollback:
        conflicts: List[str] = []
        for board_id in req.board_ids:
            row = db.get_board(board_id)
            current = (row or {}).get("last_committed_fw", "") or ""
            # Refuse only when target is strictly older than what the board
            # is known to be running. Empty current = no known fw, allow.
            if current and _semver_lt(fw.fw_version, current):
                conflicts.append(f"{board_id}: target {fw.fw_version} < current {current}")
        if conflicts:
            db.audit("OTA_ROLLBACK_BLOCKED", "; ".join(conflicts))
            raise HTTPException(409, {
                "code": "ROLLBACK_REFUSED",
                "detail": "anti-rollback policy refused this image",
                "conflicts": conflicts,
            })

    sessions: List[OtaSession] = []
    now = time.time()
    for board_id in req.board_ids:
        sid = uuid.uuid4().hex
        s = OtaSession(
            session_id=sid,
            board_id=board_id,
            state="INIT",
            bytes_total=fw.image_size,
            started_at=now,
            updated_at=now,
        )
        state.sessions[sid] = s
        state.session_by_board[board_id] = sid
        sessions.append(s)
        # Persist the session row so the history survives backend restarts.
        try:
            db.insert_ota_session(sid, board_id, "INIT", fw.image_size,
                                  fw.fw_version, fw.filename)
        except Exception:
            log.exception("db.insert_ota_session failed for %s", board_id)
        state.push({"type": "session", "session": s.model_dump()})

        _send_cmd_init(board_id, sid, fw)
        # Fire START immediately too — boards will pick it up after they
        # process INIT (they handle messages in order, same session_id).
        _send_cmd_start(board_id, sid, fw.url)

    state.push_event("OTA_STARTED", f"{len(sessions)} session(s) for {fw.filename}")
    return {"sessions": [s.model_dump() for s in sessions]}


@app.post("/ota/{session_id}/abort")
async def ota_abort(session_id: str, user: dict = Depends(get_current_user)):
    s = state.sessions.get(session_id)
    if s is None:
        raise HTTPException(404, "session not found")
    if s.state in ("COMMITTED", "FAILED", "ABORTED"):
        return {"ok": True, "state": s.state}
    _send_cmd_abort(s.board_id, session_id, reason="operator abort")
    s.state = "ABORTED"
    s.updated_at = time.time()
    s.error = "aborted by operator"
    state.push({"type": "session", "session": s.model_dump()})
    state.push_event("OTA_ABORTED", "operator abort", s.board_id)
    return {"ok": True, "state": s.state}


@app.get("/ota/sessions")
async def list_sessions(board_id: Optional[str] = None, limit: int = 200, user: dict = Depends(get_current_user)):
    """Returns the persisted OTA session history from SQLite, newest first.
    Live in-flight sessions are merged in so the UI sees consistent state."""
    rows = db.list_ota_sessions(board_id=board_id, limit=limit)
    # Merge in-memory state — paho callbacks may have updated a session a tick
    # before the DB write completed; prefer the live value if present.
    live = {s.session_id: s.model_dump() for s in state.sessions.values()}
    out = []
    seen = set()
    for r in rows:
        out.append({**r, **live.get(r["session_id"], {})})
        seen.add(r["session_id"])
    for sid, s in live.items():
        if sid not in seen:
            out.append(s)
    return out


# ── CAN-over-MQTT bus bridge (Hercules pages talk through here) ──────────

def _frame_to_mqtt(frame_str: str) -> None:
    """Parse 'ID#DATA' frame string, derive NodeID, publish to that board."""
    if state.mqtt_client is None:
        return
    if "#" not in frame_str:
        return
    id_part, data_part = frame_str.split("#", 1)
    id_part = id_part.strip()
    data_part = data_part.strip().split("\n")[0].split("\r")[0]
    try:
        can_id = int(id_part, 16)
    except ValueError:
        return

    # Derive NodeID/board_id from the CAN ID per SRS §9.1.
    # 0x200+N or 0x600+N → unicast to board N
    # 0x100 / 0x200 / 0x600 / 0x6FF / 0x7F0 → broadcast to all boards
    nid: Optional[int] = None
    if 0x201 <= can_id <= 0x264:
        nid = can_id - 0x200
    elif 0x601 <= can_id <= 0x664:
        nid = can_id - 0x600

    payload = {"frame": frame_str.strip()}
    payload_bytes = json.dumps(payload).encode("utf-8")

    if nid is None:
        # broadcast
        state.mqtt_client.publish("hermes/all/can/tx", payload_bytes, qos=0)
    else:
        board_id = f"board-{nid:03d}"
        state.mqtt_client.publish(f"hermes/{board_id}/can/tx", payload_bytes, qos=0)


async def _run_hardware_can_bridge(ws: WebSocket, iface: str, cfg: dict) -> None:
    """Bridges a real USB-CAN adapter — Waveshare CANalyst-II via python-can,
    Waveshare USB-CAN-FD via ControlCANFD.dll (ota/zcanfd.py), or a generic
    serial/slcan adapter via pyserial — to this WebSocket, using the same
    'ID#DATA' hex-frame wire format the MQTT bridge already speaks, so
    TcpContext.tsx needs no changes to how it renders or sends frames.
    Blocking adapter calls run in a thread executor so they never stall the
    event loop; this session owns the adapter exclusively until disconnect."""
    loop = asyncio.get_running_loop()
    bus = None
    ser = None
    zfd = None

    if iface == "canalystii":
        channel = int(cfg.get("channel", 0))
        bitrate = int(cfg.get("bitrate", 500000))
        await ws.send_json({"status": f"Opening USB-CAN-B CAN{channel + 1} at {bitrate} bps..."})
        try:
            import can
            bus = can.Bus(interface="canalystii", channel=channel, bitrate=bitrate)
        except Exception as e:
            await ws.send_json({"error": f"Failed to open USB-CAN-B: {e}"})
            return
        await ws.send_json({"status": "SERIAL_CONNECTED", "message": f"USB-CAN-B CAN{channel + 1} @ {bitrate} bps"})
    elif iface == "kvaser":
        channel = int(cfg.get("channel", 0))
        bitrate = int(cfg.get("bitrate", 500000))
        await ws.send_json({"status": f"Opening Kvaser channel {channel} at {bitrate} bps..."})
        try:
            import can
            # Same python-can Bus API as canalystii above — the generic
            # `bus is not None` recv/send loops below already handle it with
            # no further changes needed.
            bus = can.Bus(interface="kvaser", channel=channel, bitrate=bitrate)
        except Exception as e:
            await ws.send_json({"error": f"Failed to open Kvaser adapter: {e}"})
            return
        await ws.send_json({"status": "SERIAL_CONNECTED", "message": f"Kvaser channel {channel} @ {bitrate} bps"})
    elif iface == "usbcanfd":
        channel = int(cfg.get("channel", 0))
        bitrate = int(cfg.get("bitrate", 500000))
        await ws.send_json({"status": f"Opening USB-CAN-FD channel {channel} at {bitrate} bps..."})
        try:
            from . import zcanfd
            zfd = zcanfd.ZcanFdBus(channel=channel, bitrate=bitrate)
        except Exception as e:
            await ws.send_json({"error": f"Failed to open USB-CAN-FD: {e}"})
            return
        await ws.send_json({"status": "SERIAL_CONNECTED", "message": f"USB-CAN-FD channel {channel} @ {bitrate} bps"})
    else:
        com_port = cfg.get("com_port", "")
        baud_rate = int(cfg.get("baud_rate", 115200))
        if not com_port:
            await ws.send_json({"error": "No COM port specified"})
            return
        await ws.send_json({"status": f"Opening {com_port} at {baud_rate} baud..."})
        try:
            import serial
            ser = serial.Serial(port=com_port, baudrate=baud_rate, timeout=0.1, write_timeout=1)
        except Exception as e:
            await ws.send_json({"error": f"Failed to open {com_port}: {e}"})
            return
        await ws.send_json({"status": "SERIAL_CONNECTED", "message": f"Serial CAN link on {com_port}"})

    bridge_open = True
    ZFD_STALL_TIMEOUT_S = 3.0  # zfd.recv() should return within ~100-150ms even
    # with nothing to read (that's its own internal wait) — reported symptom
    # was the adapter going silent after ~2h of continuous uptime with no
    # error, only fixed by a full app restart. That fits a vendor-DLL receive
    # call that gets wedged in the background thread and simply never returns
    # again: the WebSocket stays open (still "connected") but no frame ever
    # follows. A stuck call can't be cancelled (ctypes has no interrupt), so
    # instead of waiting forever this abandons that call and opens a fresh
    # device handle — self-healing without needing a restart.
    async def _reopen_zfd(ws_status_prefix: str) -> bool:
        nonlocal zfd
        await ws.send_json({"status": f"USB-CAN-FD channel {channel} {ws_status_prefix} — reopening..."})
        try:
            from . import zcanfd
            zfd = zcanfd.ZcanFdBus(channel=channel, bitrate=bitrate)
        except Exception as e:
            await ws.send_json({"error": f"USB-CAN-FD recovery failed: {e}"})
            return False
        await ws.send_json({
            "status": "SERIAL_CONNECTED",
            "message": f"USB-CAN-FD channel {channel} @ {bitrate} bps (recovered)",
        })
        return True

    async def bus_to_ws() -> None:
        nonlocal bridge_open, zfd
        try:
            while bridge_open:
                if bus is not None:
                    msg = await loop.run_in_executor(None, lambda: bus.recv(timeout=0.1))
                    if msg is None:
                        continue
                    frame_texts = [f"{msg.arbitration_id:03X}#{msg.data.hex().upper()}"]
                elif zfd is not None:
                    try:
                        frames = await asyncio.wait_for(
                            loop.run_in_executor(None, lambda: zfd.recv(timeout_ms=100)),
                            timeout=ZFD_STALL_TIMEOUT_S,
                        )
                    except asyncio.TimeoutError:
                        log.warning(
                            "USB-CAN-FD recv() stalled for %.0fs on channel %s — reopening device handle",
                            ZFD_STALL_TIMEOUT_S, channel,
                        )
                        if not await _reopen_zfd("stalled"):
                            break
                        continue
                    if not frames:
                        continue
                    frame_texts = [f"{can_id:03X}#{data.hex().upper()}" for can_id, data in frames]
                else:
                    chunk = await loop.run_in_executor(None, lambda: ser.read(ser.in_waiting or 1))
                    if not chunk:
                        continue
                    frame_text = chunk.decode("utf-8", errors="replace").strip()
                    if "#" not in frame_text:
                        continue
                    frame_texts = [frame_text]
                for frame_text in frame_texts:
                    await ws.send_json({
                        "message": (frame_text + "\n").encode("utf-8").hex(),
                        "format": "hex",
                        "timestamp": _iso_now(),
                    })
        except Exception:
            log.exception("usb-can bus_to_ws error")
        finally:
            bridge_open = False

    async def ws_to_bus() -> None:
        nonlocal bridge_open
        try:
            while bridge_open:
                data = await ws.receive_text()
                for line in data.splitlines():
                    line = line.strip()
                    if not line or "#" not in line:
                        continue
                    id_part, data_part = line.split("#", 1)
                    hex_data = "".join(c for c in data_part.strip() if c in "0123456789abcdefABCDEF")
                    try:
                        can_id = int(id_part.strip(), 16)
                        payload = bytes.fromhex(hex_data)
                    except ValueError:
                        continue
                    if bus is not None:
                        import can
                        msg = can.Message(arbitration_id=can_id, data=payload, is_extended_id=False)
                        await loop.run_in_executor(None, lambda m=msg: bus.send(m))
                    elif zfd is not None:
                        sent_ok = await loop.run_in_executor(None, lambda cid=can_id, p=payload: zfd.send(cid, p))
                        if not sent_ok:
                            # ZCAN_Transmit reports whether the frame was
                            # actually ACKed on the bus, not just handed to
                            # the driver — classic CAN requires at least one
                            # other live node to ACK for this to succeed.
                            # Silently dropping this made every downstream
                            # "no response" look like a board problem when
                            # the real failure was our own frame never
                            # getting onto the bus in the first place.
                            # Server-side log only — NOT pushed to the frontend
                            # as a status update. A single Single Read cycles
                            # through 6 registers x up to 3 retries, so pushing
                            # a status message per failed TX flooded the UI's
                            # connection-status text with up to 18 rapid
                            # updates per click — the actual "glitch during
                            # Read" being reported, self-inflicted by this
                            # diagnostic in the first place.
                            log.warning("USB-CAN-FD TX not acknowledged on bus: %03X#%s", can_id, payload.hex().upper())
                    elif ser is not None:
                        await loop.run_in_executor(None, lambda l=line: ser.write((l + "\n").encode()))
        except WebSocketDisconnect:
            pass
        except Exception:
            log.exception("usb-can ws_to_bus error")
        finally:
            bridge_open = False

    try:
        await asyncio.gather(bus_to_ws(), ws_to_bus())
    finally:
        if bus is not None:
            try:
                bus.shutdown()
            except Exception:
                pass
        if zfd is not None:
            try:
                zfd.close()
            except Exception:
                pass
        if ser is not None:
            try:
                ser.close()
            except Exception:
                pass


@app.websocket("/ws/bus")
async def ws_bus(ws: WebSocket, token: Optional[str] = Query(None)):
    await ws.accept()
    if await get_current_user_ws(ws, token) is None:
        return
    state.bus_ws_clients.add(ws)
    try:
        # Send a status banner so the frontend shows "Streaming..."
        await ws.send_json({"status": f"Streaming (MQTT bridge — {len(state.boards)} boards)"})

        # First message is always the connection config from TcpContext.
        first = await ws.receive_text()
        cfg: dict = {}
        if first.startswith("{"):
            try:
                cfg = json.loads(first)
            except Exception:
                cfg = {}
            log.info("bus bridge config: %s", first[:120])

        iface = cfg.get("interface", "mqtt")
        if iface in ("canalystii", "serial", "usbcanfd", "kvaser"):
            await _run_hardware_can_bridge(ws, iface, cfg)
            return

        # MQTT bridge — unchanged behaviour. If the first message wasn't a
        # config for some reason, treat it as a frame line (matches old code).
        if not first.startswith("{"):
            for line in first.splitlines():
                line = line.strip()
                if line:
                    _frame_to_mqtt(line)
        while True:
            data = await ws.receive_text()
            if data.startswith("{"):
                log.info("bus bridge config: %s", data[:120])
                continue
            for line in data.splitlines():
                line = line.strip()
                if not line:
                    continue
                _frame_to_mqtt(line)
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("ws/bus error")
    finally:
        state.bus_ws_clients.discard(ws)


# ── WebSocket ────────────────────────────────────────────────────────────

@app.websocket("/ws/events")
async def ws_events(ws: WebSocket, token: Optional[str] = Query(None)):
    await ws.accept()
    if await get_current_user_ws(ws, token) is None:
        return
    state.ws_clients.add(ws)
    # bootstrap snapshot
    try:
        await ws.send_json({"type": "broker_state", "state": state.broker.state})
        await ws.send_json({"type": "boards", "boards": [b.model_dump() for b in state.boards.values()]})
        await ws.send_json({
            "type": "firmware_library",
            "items": [f.model_dump() for f in state.firmware_library.values()],
            "active": state.active_firmware,
        })
        if state.active_firmware:
            await ws.send_json({"type": "firmware", "firmware": state.firmware_library[state.active_firmware].model_dump()})
        await ws.send_json({"type": "bulk_transport", "mode": state.bulk_transport})
        await ws.send_json({"type": "tcp_push_state", "state": state.tcp_push.state})
        await ws.send_json({
            "type": "serial_link_state",
            "state": state.serial_link.state,
            "board_id": state.serial_link_board_id,
        })
        for s in state.sessions.values():
            await ws.send_json({"type": "session", "session": s.model_dump()})
        while True:
            await ws.receive_text()        # we don't expect any client messages
    except WebSocketDisconnect:
        pass
    except Exception:
        log.exception("ws error")
    finally:
        state.ws_clients.discard(ws)


# ── Serve the built frontend (single-process deployment: exe / .deb) ──────
# Registered LAST so it never shadows an API/WS route above. Not present in
# plain `python -m ota.main` dev mode unless `npm run build` has been run.
_FRONTEND_DIR = Path(sys._MEIPASS) / "dist" if getattr(sys, "frozen", False) else ROOT.parent / "dist"

if _FRONTEND_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_FRONTEND_DIR / "assets")), name="frontend-assets")

    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        candidate = _FRONTEND_DIR / full_path
        if full_path and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_FRONTEND_DIR / "index.html")


# ── Entrypoint ───────────────────────────────────────────────────────────

def main() -> int:
    import uvicorn
    uvicorn.run("ota.main:app", host="0.0.0.0", port=BACKEND_PORT, log_level="info")
    return 0


if __name__ == "__main__":
    sys.exit(main())
