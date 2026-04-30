"""FastAPI HTTP + WebSocket server for the OTA host tool.

Endpoints
---------
GET  /api/state                  - current snapshot (state, fw, device, progress)
GET  /api/can/interfaces         - enumerate python-can backends/channels
POST /api/firmware/upload        - upload a .elf or .bin file (multipart)
POST /api/firmware/convert       - save the loaded ELF as a flat .bin
POST /api/connect                - body: {kind, options}
POST /api/disconnect
POST /api/start                  - body: {force_downgrade}
POST /api/abort
POST /api/log/save               - body: {path, content}
WS   /ws                         - real-time event stream (log/state/progress/error/info)
"""

import asyncio
import logging
import tempfile
import threading
from collections import deque
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from controller.ota_controller import OtaController
from firmware.crc import crc32
from firmware.elf_loader import FirmwareError
from transport.can_transport import list_interfaces, probe_can

from . import storage
from . import db as prisma_db
from .auth import router as auth_router

log = logging.getLogger(__name__)

# Static frontend build (optional). When the React app has been built into
# ``frontend/dist`` we serve it from ``/``; otherwise the React dev server
# (Vite, port 5173) runs separately and just hits the API via CORS.
ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

UPLOAD_DIR = Path(tempfile.gettempdir()) / "ota_host_tool_uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Event bus -- bridges threaded controller events to async websocket clients
# ---------------------------------------------------------------------------
class EventBus:
    def __init__(self) -> None:
        self.loop: asyncio.AbstractEventLoop | None = None
        self.subscribers: set[asyncio.Queue] = set()
        self.history: deque[dict] = deque(maxlen=500)
        self._lock = threading.Lock()

    def bind(self, loop: asyncio.AbstractEventLoop):
        self.loop = loop

    def emit(self, event: dict):
        # Called from the OTA worker thread.
        with self._lock:
            self.history.append(event)
            subs = list(self.subscribers)
        loop = self.loop
        if loop is None:
            return
        for q in subs:
            try:
                loop.call_soon_threadsafe(q.put_nowait, event)
            except RuntimeError:
                pass

    async def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=1024)
        with self._lock:
            self.subscribers.add(q)
        return q

    async def unsubscribe(self, q: asyncio.Queue):
        with self._lock:
            self.subscribers.discard(q)


# ---------------------------------------------------------------------------
# Pydantic request models
# ---------------------------------------------------------------------------
class ConnectBody(BaseModel):
    kind: str  # "ethernet" | "can"
    options: dict[str, Any] = {}


class StartBody(BaseModel):
    force_downgrade: bool = False


class ConvertBody(BaseModel):
    out_path: str | None = None


class SaveLogBody(BaseModel):
    path: str
    content: str


class DeviceProfile(BaseModel):
    id: str | None = None
    name: str
    kind: str  # "ethernet" | "can"
    host: str | None = None
    port: int | None = None
    interface: str | None = None
    channel: str | None = None
    bitrate: int | None = None
    fd: bool = False
    notes: str | None = None


class SettingsPatch(BaseModel):
    default_eth_host: str | None = None
    default_eth_port: int | None = None
    default_can_bitrate: int | None = None
    default_can_fd: bool | None = None
    default_allow_any_flash: bool | None = None
    history_retention: int | None = None
    theme: str | None = None


# ---------------------------------------------------------------------------
# App factory
# ---------------------------------------------------------------------------
def create_app() -> FastAPI:
    app = FastAPI(title="OTA Host Tool", version="1.0.0")

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    bus = EventBus()
    controller = OtaController(
        emit=bus.emit,
        on_history=lambda entry: bus.emit({
            "type": "history",
            "entry": storage.append_history(entry),
        }),
    )
    app.state.bus = bus
    app.state.controller = controller

    @app.on_event("startup")
    async def _startup() -> None:
        bus.bind(asyncio.get_running_loop())
        try:
            await prisma_db.connect()
        except Exception as exc:  # noqa: BLE001
            log.warning("Prisma connect failed (auth endpoints will error): %s", exc)
        log.info("OTA Host Tool backend ready")

    @app.on_event("shutdown")
    async def _shutdown() -> None:
        try:
            await prisma_db.disconnect()
        except Exception as exc:  # noqa: BLE001
            log.warning("Prisma disconnect failed: %s", exc)

    app.include_router(auth_router)

    # ---- REST ----------------------------------------------------------
    @app.get("/api/state")
    async def get_state():
        return controller.snapshot()

    @app.get("/api/can/interfaces")
    async def get_can_interfaces():
        return {"interfaces": list_interfaces()}

    @app.get("/api/can/probe")
    async def get_can_probe():
        return probe_can()

    @app.post("/api/firmware/upload")
    async def upload_firmware(
        file: UploadFile = File(...),
        allow_any_flash: bool = Form(False),
    ):
        suffix = Path(file.filename or "").suffix.lower()
        if suffix not in (".elf", ".bin"):
            raise HTTPException(400, "Only .elf or .bin files are accepted")
        dest = UPLOAD_DIR / (file.filename or "firmware.bin")
        with open(dest, "wb") as fh:
            while True:
                chunk = await file.read(64 * 1024)
                if not chunk:
                    break
                fh.write(chunk)
        try:
            return controller.load_firmware(str(dest),
                                            allow_any_flash=allow_any_flash)
        except FirmwareError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/api/firmware/convert")
    async def convert_firmware(body: ConvertBody):
        snap = controller.snapshot()
        fw = snap.get("firmware")
        if not fw:
            raise HTTPException(400, "Load firmware first")
        if not fw["is_elf"]:
            raise HTTPException(400, "Convert is only available for ELF firmware")
        out = body.out_path or str(Path(fw["path"]).with_suffix(".bin"))
        try:
            saved = controller.save_converted_bin(out)
        except OSError as exc:
            raise HTTPException(500, str(exc)) from exc
        return {"path": saved}

    @app.get("/api/firmware/download")
    async def download_bin():
        snap = controller.snapshot()
        fw = snap.get("firmware")
        if not fw:
            raise HTTPException(404, "No firmware loaded")
        out = UPLOAD_DIR / (Path(fw["path"]).stem + ".bin")
        controller.save_converted_bin(str(out))
        return FileResponse(out, filename=out.name,
                            media_type="application/octet-stream")

    @app.post("/api/connect")
    async def connect(body: ConnectBody):
        try:
            controller.connect(body.kind, body.options)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True}

    @app.post("/api/disconnect")
    async def disconnect():
        controller.disconnect()
        return {"ok": True}

    @app.post("/api/start")
    async def start(body: StartBody):
        try:
            controller.start_ota(force_downgrade=body.force_downgrade)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(400, str(exc)) from exc
        return {"ok": True}

    @app.post("/api/abort")
    async def abort():
        controller.abort()
        return {"ok": True}

    @app.post("/api/log/save")
    async def save_log(body: SaveLogBody):
        try:
            target = Path(body.path).expanduser().resolve()
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(body.content, encoding="utf-8")
        except OSError as exc:
            raise HTTPException(500, str(exc)) from exc
        return {"path": str(target)}

    # ---- Devices -------------------------------------------------------
    @app.get("/api/devices")
    async def get_devices():
        return {"devices": storage.list_devices()}

    @app.post("/api/devices")
    async def upsert_device(body: DeviceProfile):
        return {"device": storage.save_device(body.model_dump(exclude_none=False))}

    @app.delete("/api/devices/{device_id}")
    async def remove_device(device_id: str):
        ok = storage.delete_device(device_id)
        if not ok:
            raise HTTPException(404, "Device not found")
        return {"ok": True}

    # ---- History -------------------------------------------------------
    @app.get("/api/history")
    async def get_history():
        return {"history": storage.list_history()}

    @app.delete("/api/history")
    async def clear_history():
        storage.clear_history()
        return {"ok": True}

    # ---- Settings ------------------------------------------------------
    @app.get("/api/settings")
    async def get_settings():
        return storage.get_settings()

    @app.put("/api/settings")
    async def put_settings(body: SettingsPatch):
        patch = {k: v for k, v in body.model_dump().items() if v is not None}
        return storage.update_settings(patch)

    # ---- Diagnostics ---------------------------------------------------
    @app.post("/api/diagnostics/status")
    async def diag_status():
        try:
            return controller.request_status()
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(400, str(exc)) from exc

    # ---- Tools: CRC ----------------------------------------------------
    @app.post("/api/tools/crc")
    async def tools_crc(file: UploadFile = File(...)):
        data = await file.read()
        return {
            "filename": file.filename,
            "size":     len(data),
            "crc32":    crc32(data),
            "crc32_hex": f"0x{crc32(data):08X}",
        }

    # ---- WebSocket -----------------------------------------------------
    @app.websocket("/ws")
    async def ws_endpoint(websocket: WebSocket):
        await websocket.accept()
        q = await bus.subscribe()
        try:
            # Send initial snapshot so the freshly-connected UI is in sync.
            await websocket.send_json({"type": "state",
                                       "snapshot": controller.snapshot()})
            # Replay only log/state/progress -- replaying old `error`/`info`
            # events would fire stale modal popups in newly opened tabs.
            for ev in list(bus.history)[-100:]:
                if ev.get("type") in ("log", "state", "progress"):
                    await websocket.send_json(ev)
            while True:
                ev = await q.get()
                await websocket.send_json(ev)
        except WebSocketDisconnect:
            pass
        except Exception as exc:  # noqa: BLE001
            log.warning("WebSocket error: %s", exc)
        finally:
            await bus.unsubscribe(q)

    # ---- Static frontend (optional) -----------------------------------
    if FRONTEND_DIST.is_dir():
        app.mount("/assets",
                  StaticFiles(directory=FRONTEND_DIST / "assets"),
                  name="assets")

        @app.get("/", include_in_schema=False)
        async def index():
            return FileResponse(FRONTEND_DIST / "index.html")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa_fallback(path: str):
            f = FRONTEND_DIST / path
            if f.is_file():
                return FileResponse(f)
            return FileResponse(FRONTEND_DIST / "index.html")
    else:
        @app.get("/", include_in_schema=False)
        async def root_msg():
            return JSONResponse({
                "name": "OTA Host Tool",
                "frontend": "Run `npm run dev` in ./frontend (Vite, port 5173)",
                "api_docs": "/docs",
            })

    return app
