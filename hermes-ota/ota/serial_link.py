"""USB / UART board link — lets the Hermes host reach a board that can't join
the IP network directly by bridging OTA protobuf traffic over a serial port
instead of MQTT. USB and UART are the same code path here: both are ordinary
OS COM ports, the only difference is which physical adapter the operator
picked in the UI.

Wire format (frame = 2-byte little-endian length + payload), payload = 1-byte
message type + protobuf bytes. Board firmware must implement this exact
framing to receive OTA over a serial link — it is intentionally minimal.

    0x01  Announce    (board -> host)
    0x02  OtaStatus   (board -> host)
    0x10  OtaCmd      (host -> board)

Reads happen on a dedicated background thread (pyserial is blocking); the
`on_frame` callback is invoked from that thread, same as paho-mqtt's callback
thread already is elsewhere in this backend — callers must be thread-safe
(e.g. via `loop.call_soon_threadsafe`, see AppState.push in main.py).
"""
from __future__ import annotations

import logging
import threading
from typing import Callable, List, Optional, TypedDict

log = logging.getLogger("ota.serial_link")

MSG_ANNOUNCE = 0x01
MSG_OTA_STATUS = 0x02
MSG_OTA_CMD = 0x10


class SerialPortInfo(TypedDict):
    port: str
    description: str
    manufacturer: str


def list_ports() -> List[SerialPortInfo]:
    try:
        from serial.tools import list_ports as _lp
    except ImportError:
        return []
    return [
        {"port": p.device, "description": p.description or "", "manufacturer": p.manufacturer or ""}
        for p in _lp.comports()
    ]


class SerialLink:
    """Opens one COM port at a time. Not for CAN — CAN goes over the existing
    MQTT bus bridge (`/ws/bus` in main.py); this is purely the USB/UART path."""

    def __init__(self, on_frame: Callable[[int, bytes], None]) -> None:
        self._on_frame = on_frame
        self._ser = None
        self._thread: Optional[threading.Thread] = None
        self._stop_evt = threading.Event()
        self._write_lock = threading.Lock()
        self._port: Optional[str] = None
        self._baud: Optional[int] = None
        self._state = "disconnected"
        self._error: Optional[str] = None

    @property
    def state(self) -> str:
        return self._state

    @property
    def error(self) -> Optional[str]:
        return self._error

    @property
    def port(self) -> Optional[str]:
        return self._port

    @property
    def baud(self) -> Optional[int]:
        return self._baud

    def connect(self, port: str, baud: int = 115200) -> None:
        if self._ser is not None:
            self.disconnect()
        try:
            import serial
        except ImportError as e:
            self._state = "error"
            self._error = "pyserial not installed (pip install pyserial)"
            raise RuntimeError(self._error) from e
        try:
            self._ser = serial.Serial(port, baudrate=baud, timeout=1)
        except Exception as e:
            self._state = "error"
            self._error = str(e)
            raise
        self._port = port
        self._baud = baud
        self._stop_evt.clear()
        self._thread = threading.Thread(target=self._read_loop, name="serial-link-rx", daemon=True)
        self._thread.start()
        self._state = "connected"
        self._error = None
        log.info("serial_link: connected %s @ %d baud", port, baud)

    def disconnect(self) -> None:
        self._stop_evt.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
        if self._ser is not None:
            try:
                self._ser.close()
            except Exception:
                pass
        self._ser = None
        self._thread = None
        self._state = "disconnected"
        log.info("serial_link: disconnected")

    def send(self, msg_type: int, payload: bytes) -> None:
        if self._ser is None:
            return
        frame = (len(payload) + 1).to_bytes(2, "little") + bytes([msg_type]) + payload
        with self._write_lock:
            try:
                self._ser.write(frame)
            except Exception:
                log.exception("serial_link: write failed")

    def _read_loop(self) -> None:
        buf = b""
        while not self._stop_evt.is_set():
            try:
                chunk = self._ser.read(4096)
            except Exception:
                log.exception("serial_link: read failed, closing link")
                self._state = "error"
                self._error = "read failed — device disconnected?"
                break
            if not chunk:
                continue
            buf += chunk
            while len(buf) >= 2:
                n = int.from_bytes(buf[0:2], "little")
                if len(buf) < 2 + n or n < 1:
                    break
                body = buf[2:2 + n]
                buf = buf[2 + n:]
                try:
                    self._on_frame(body[0], body[1:])
                except Exception:
                    log.exception("serial_link: on_frame handler failed")
