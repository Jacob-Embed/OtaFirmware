"""OTA Controller.

Runs the protocol logic on a background `threading.Thread` so the FastAPI
event loop is never blocked.  It pushes structured events to a queue;
the server forwards those events to the React UI over a WebSocket.

Public API used by the server:
    OtaController(emitter)
    .load_firmware(path)        -> dict descriptor (synchronous, fast)
    .save_converted_bin(out)    -> str path
    .connect(transport_kind, options)  -> bool
    .disconnect()
    .start_ota(force_downgrade=False)  -> bool
    .abort()
    .snapshot()                 -> dict (state, progress, device, fw)
"""

import logging
import struct
import threading
import time
from datetime import datetime
from typing import Callable, Optional

from firmware import elf_loader
from protocol.commands import (
    CMD_HELLO, CMD_HELLO_ACK,
    CMD_START, CMD_START_ACK,
    CMD_COMPLETE, CMD_COMPLETE_ACK,
    CMD_ABORT,
    CMD_STATUS_REQ, CMD_STATUS_RESP,
    FLAG_FORCE_DOWNGRADE,
    decode_version, encode_version,
)
from transport.base import OtaTransport, TransportError
from transport.ethernet import EthernetTransport
from transport.can_transport import CanTransport

from .ota_state_machine import OtaState, OtaStateMachine

log = logging.getLogger(__name__)

EmitterFn = Callable[[dict], None]


class OtaController:
    def __init__(self, emit: EmitterFn,
                 on_history: Callable[[dict], None] | None = None):
        self._emit = emit
        self._on_history = on_history
        self._sm = OtaStateMachine()
        self._lock = threading.Lock()
        self._worker: Optional[threading.Thread] = None
        self._abort_evt = threading.Event()
        self._transport: Optional[OtaTransport] = None
        self._fw: Optional[dict] = None
        self._connection: Optional[dict] = None
        self._device = {
            "fw_version": None,
            "slot_a_crc": None,
            "ota_status": None,
            "fdcan_supported": False,
        }
        self._progress = {"sent": 0, "total": 0, "percent": 0.0}

    # =====================================================================
    # Public API
    # =====================================================================
    def load_firmware(self, path: str, allow_any_flash: bool = False) -> dict:
        fw = elf_loader.load_firmware(path, allow_any_flash=allow_any_flash)
        with self._lock:
            self._fw = fw
        slot_note = "Slot A" if fw.get("slot_a") else (
            f"flash @ 0x{fw['load_address']:08X} (NOT Slot A)"
        )
        self._log("INFO",
                  f"Loaded {'ELF' if fw['is_elf'] else 'BIN'} "
                  f"{path} -- size={fw['size']} CRC=0x{fw['crc32']:08X} "
                  f"version={fw['version']} target={slot_note}")
        if not fw.get("slot_a"):
            self._log("WARN",
                      "Image is NOT linked for Slot A. The MCU may reject "
                      "this update or fail to boot after flashing.")
        self._broadcast_state()
        return self._fw_public(fw)

    def save_converted_bin(self, out_path: str) -> str:
        with self._lock:
            fw = self._fw
        if not fw:
            raise RuntimeError("No firmware loaded")
        if not fw["is_elf"]:
            raise RuntimeError("Convert is only available for ELF firmware")
        return elf_loader.save_bin(fw, out_path)

    def connect(self, transport_kind: str, options: dict) -> None:
        if self._busy():
            raise RuntimeError("OTA worker already running")
        self._abort_evt.clear()
        self._connection = {"kind": transport_kind, "options": dict(options)}
        self._sm.transition(OtaState.CONNECTING)
        self._broadcast_state()
        self._worker = threading.Thread(
            target=self._connect_worker,
            args=(transport_kind, options),
            daemon=True,
            name="ota-connect",
        )
        self._worker.start()

    def request_status(self) -> dict:
        """Send STATUS_REQ to the connected device and return its response.

        Synchronous (this is a single round-trip), so we do it inline rather
        than via the worker thread.  Errors propagate to the caller.
        """
        t = self._transport
        if t is None or self._sm.state not in (OtaState.CONNECTED, OtaState.DONE):
            raise RuntimeError("Not connected to device")
        self._log("INFO", "Sending STATUS_REQ")
        resp = t.send_command(CMD_STATUS_REQ)
        if resp.get("cmd") != CMD_STATUS_RESP:
            raise RuntimeError(
                f"Unexpected reply 0x{resp.get('cmd', 0):02X} (expected STATUS_RESP)"
            )
        # Best-effort parsing of payload identical to HELLO_ACK shape.
        self._parse_hello_ack(resp)
        self._broadcast_state()
        return self._device.copy()

    def disconnect(self) -> None:
        self._abort_evt.set()
        t = self._transport
        if t is not None:
            try:
                t.disconnect()
            except Exception:  # noqa: BLE001
                pass
        self._transport = None
        self._sm.reset()
        self._device = {k: None for k in self._device}
        self._device["fdcan_supported"] = False
        self._progress = {"sent": 0, "total": 0, "percent": 0.0}
        self._connection = None
        self._log("INFO", "Disconnected")
        self._broadcast_state()

    def start_ota(self, force_downgrade: bool = False) -> None:
        if self._busy():
            raise RuntimeError("OTA worker already running")
        if self._fw is None:
            raise RuntimeError("Load firmware first")
        if self._transport is None or self._sm.state != OtaState.CONNECTED:
            raise RuntimeError("Not connected to device")
        self._abort_evt.clear()
        self._worker = threading.Thread(
            target=self._transfer_worker,
            args=(force_downgrade,),
            daemon=True,
            name="ota-transfer",
        )
        self._worker.start()

    def abort(self) -> None:
        if not self._busy() and self._sm.state == OtaState.IDLE:
            return
        self._abort_evt.set()
        self._log("WARN", "Abort requested by user")

    def snapshot(self) -> dict:
        return {
            "state": self._sm.state.value,
            "progress": dict(self._progress),
            "device": dict(self._device),
            "firmware": self._fw_public(self._fw) if self._fw else None,
            "connection": dict(self._connection) if self._connection else None,
            "connection_target": self._connection_target_string(),
        }

    # =====================================================================
    # Worker threads
    # =====================================================================
    def _connect_worker(self, kind: str, options: dict):
        try:
            transport = self._build_transport(kind, options)
            self._log("INFO", f"Opening {kind} transport...")
            transport.connect()
            self._transport = transport

            fw = self._fw or {"size": 0, "crc32": 0, "version": "0.0.0"}
            transport.set_context(fw["size"], fw["crc32"],
                                  encode_version(fw["version"]))
            self._log("INFO", "Sending HELLO")
            resp = transport.send_command(CMD_HELLO)
            if resp["cmd"] != CMD_HELLO_ACK:
                raise TransportError(
                    f"Unexpected reply 0x{resp['cmd']:02X} (expected HELLO_ACK)"
                )
            self._parse_hello_ack(resp)
            self._sm.transition(OtaState.CONNECTED)
            self._log("INFO",
                      f"HELLO_ACK: device fw={self._device['fw_version']} "
                      f"slot_a_crc=0x{(self._device['slot_a_crc'] or 0):08X} "
                      f"status={self._device['ota_status']}")
            self._broadcast_state()
        except Exception as exc:  # noqa: BLE001
            self._log("ERROR", f"Connect failed: {exc}")
            self._safe_close_transport()
            self._sm.transition(OtaState.ERROR)
            self._broadcast_state()
            self._emit({"type": "error", "message": str(exc),
                       "title": "Connection failed"})
            self._sm.transition(OtaState.IDLE)
            self._broadcast_state()

    def _transfer_worker(self, force_downgrade: bool):
        t = self._transport
        fw = self._fw
        assert t is not None and fw is not None
        session_start = time.monotonic()
        session_started_at = datetime.now().isoformat(timespec="seconds")
        result = "error"
        error_msg: str | None = None
        try:
            self._sm.transition(OtaState.STARTING)
            self._broadcast_state()

            flags = FLAG_FORCE_DOWNGRADE if force_downgrade else 0
            self._log("INFO",
                      f"Sending START total={fw['size']} "
                      f"crc=0x{fw['crc32']:08X} flags=0x{flags:02X}")
            resp = t.send_command(CMD_START, flags=flags, param=fw["size"])
            if resp["cmd"] != CMD_START_ACK:
                raise TransportError(
                    f"START rejected (got 0x{resp['cmd']:02X})"
                )

            # Send data
            self._sm.transition(OtaState.TRANSFERRING)
            self._broadcast_state()
            chunk_size = max(1, t.chunk_size)
            blob = fw["binary"]
            total = len(blob)
            self._progress = {"sent": 0, "total": total, "percent": 0.0}
            self._broadcast_progress()

            seq = 0
            offset = 0
            t0 = time.monotonic()
            while offset < total:
                if self._abort_evt.is_set():
                    raise TransportError("Aborted by user")
                end = min(offset + chunk_size, total)
                t.send_data_chunk(seq, blob[offset:end])
                offset = end
                seq += 1
                self._progress["sent"] = offset
                self._progress["percent"] = round(offset / total * 100, 2)
                if seq % 8 == 0 or offset == total:
                    self._broadcast_progress()
            # CAN: drain final acks
            flush = getattr(t, "flush_pending_acks", None)
            if callable(flush):
                flush()
            elapsed = time.monotonic() - t0
            self._log("INFO",
                      f"Transfer complete: {total} bytes in {elapsed:.1f}s "
                      f"({total / max(elapsed, 0.001) / 1024:.1f} KB/s)")
            self._broadcast_progress()

            # Complete
            self._sm.transition(OtaState.COMPLETING)
            self._broadcast_state()
            self._log("INFO", "Sending COMPLETE")
            resp = t.send_command(CMD_COMPLETE)
            if resp["cmd"] != CMD_COMPLETE_ACK:
                raise TransportError(
                    f"COMPLETE rejected (got 0x{resp['cmd']:02X})"
                )

            self._sm.transition(OtaState.DONE)
            self._broadcast_state()
            self._log("INFO", "OTA finished successfully -- device will reboot")
            self._emit({"type": "info", "title": "Update successful",
                       "message": "Firmware verified and committed. "
                                  "The device will reboot into Slot A."})
            result = "success"
            # Drop back to CONNECTED so the user can run another update.
            self._sm.transition(OtaState.CONNECTED)
            self._broadcast_state()
        except Exception as exc:  # noqa: BLE001
            error_msg = str(exc)
            result = "aborted" if self._abort_evt.is_set() else "error"
            self._log("ERROR", f"OTA failed: {exc}")
            self._send_abort_safely()
            self._safe_close_transport()
            self._sm.transition(OtaState.ERROR)
            self._broadcast_state()
            self._emit({"type": "error", "title": "OTA failed",
                       "message": str(exc)})
            self._sm.transition(OtaState.IDLE)
            self._broadcast_state()
        finally:
            duration = round(time.monotonic() - session_start, 2)
            self._record_history({
                "started_at":      session_started_at,
                "ended_at":        datetime.now().isoformat(timespec="seconds"),
                "duration_seconds": duration,
                "result":          result,
                "error_message":   error_msg,
                "firmware_version": fw.get("version") if fw else None,
                "firmware_size":   fw.get("size") if fw else None,
                "firmware_crc32":  f"0x{fw['crc32']:08X}" if fw else None,
                "transport":       self._connection.get("kind") if self._connection else None,
                "target":          self._connection_target_string(),
                "device_version":  self._device.get("fw_version"),
            })

    # =====================================================================
    # Helpers
    # =====================================================================
    def _build_transport(self, kind: str, opt: dict) -> OtaTransport:
        if kind == "ethernet":
            return EthernetTransport(
                host=opt.get("host", "192.168.2.10"),
                port=int(opt.get("port", 5001)),
            )
        if kind == "can":
            return CanTransport(
                interface=opt["interface"],
                channel=opt.get("channel", ""),
                bitrate=int(opt.get("bitrate", 500_000)),
                fd=bool(opt.get("fd", False)),
                data_bitrate=int(opt.get("data_bitrate", 2_000_000)),
            )
        raise ValueError(f"Unknown transport '{kind}'")

    def _parse_hello_ack(self, resp: dict):
        # Ethernet path: payload is structured as
        #   fw_version(4) | slot_a_crc(4) | ota_status(1) | flags(1)
        payload = resp.get("payload", b"")
        if len(payload) >= 9:
            buf = payload[:10] if len(payload) >= 10 else payload[:9] + b"\x00"
            fw_v, slot_crc, status, flags = struct.unpack("<IIBB", buf)
            self._device.update(
                fw_version=decode_version(fw_v),
                slot_a_crc=slot_crc,
                ota_status=int(status),
                fdcan_supported=bool(flags & 0x01),
            )
            return
        # CAN control reply: param carries fw version, flags carries caps.
        if "flags" in resp and "param" in resp:
            self._device.update(
                fw_version=decode_version(int(resp["param"])),
                slot_a_crc=None,
                ota_status=None,
                fdcan_supported=bool(resp["flags"] & 0x01),
            )

    def _send_abort_safely(self):
        t = self._transport
        if t is None:
            return
        try:
            self._sm.transition(OtaState.ABORTING)
            self._broadcast_state()
            self._log("WARN", "Sending ABORT to device")
            t.send_command(CMD_ABORT)
        except Exception as exc:  # noqa: BLE001
            self._log("WARN", f"ABORT send failed: {exc}")

    def _connection_target_string(self) -> str:
        c = self._connection
        if not c:
            return ""
        opt = c.get("options", {})
        if c.get("kind") == "ethernet":
            return f"{opt.get('host', '')}:{opt.get('port', '')}"
        if c.get("kind") == "can":
            ch = opt.get("channel") or ""
            return f"{opt.get('interface', '')}/{ch}@{opt.get('bitrate', 0)}"
        return ""

    def _record_history(self, entry: dict):
        if self._on_history is None:
            return
        try:
            self._on_history(entry)
        except Exception as exc:  # noqa: BLE001
            log.warning("history hook failed: %s", exc)

    def _safe_close_transport(self):
        t = self._transport
        if t is None:
            return
        try:
            t.disconnect()
        except Exception:  # noqa: BLE001
            pass
        self._transport = None

    def _busy(self) -> bool:
        return self._worker is not None and self._worker.is_alive()

    def _fw_public(self, fw):
        if not fw:
            return None
        return {
            "path": fw["path"],
            "is_elf": fw["is_elf"],
            "size": fw["size"],
            "crc32": fw["crc32"],
            "crc32_hex": f"0x{fw['crc32']:08X}",
            "version": fw["version"],
            "load_address": fw["load_address"],
            "slot_a": bool(fw.get("slot_a", True)),
        }

    # ---- emission shortcuts ----
    def _log(self, level: str, msg: str):
        self._emit({
            "type": "log",
            "level": level,
            "message": msg,
            "timestamp": datetime.now().strftime("%H:%M:%S"),
        })

    def _broadcast_state(self):
        self._emit({"type": "state", "snapshot": self.snapshot()})

    def _broadcast_progress(self):
        self._emit({"type": "progress", "progress": dict(self._progress)})
