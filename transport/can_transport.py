"""USB-to-CAN transport.

Control frames travel on ID 0x7E0 (TX) / 0x7E1 (RX), data frames on 0x7E2.
The transport supports both classic CAN 2.0B (8-byte payload, 4 useful
bytes) and FDCAN (64-byte payload, 60 useful bytes).  Frame size is
selected from the HELLO_ACK capability flag (bit 0 = FDCAN supported).

Per-spec behaviour:
  * 5 second ACK timeout
  * 3 retries
  * Poll DATA ACK every 16 data frames
"""

import logging
import time
from typing import Optional

import can

from .base import OtaTransport, TransportError
from protocol.commands import (
    CAN_ID_CTRL_TX, CAN_ID_CTRL_RX, CAN_ID_DATA,
    build_can_ctrl, parse_can_ctrl, build_can_data,
    CAN_CLASSIC_PAYLOAD, FDCAN_PAYLOAD,
    CMD_HELLO, CMD_HELLO_ACK, CMD_DATA_ACK,
)

log = logging.getLogger(__name__)

ACK_EVERY = 16
ACK_TIMEOUT = 5.0
RETRIES = 3


# Known USB CAN adapters: VID/PID -> (python-can backend, label, default channel).
USB_CAN_ADAPTERS = {
    (0x04D8, 0x0053): ("canalystii", "Chuangxin USBCAN / CANalyst-II", "0"),
    (0x0C72, 0x000C): ("pcan",       "PEAK PCAN-USB",                  "PCAN_USBBUS1"),
    (0x0C72, 0x000D): ("pcan",       "PEAK PCAN-USB Pro",              "PCAN_USBBUS1"),
    (0x1D50, 0x606F): ("gs_usb",     "Geschwister Schneider gs_usb",   "0"),
    (0x1D50, 0x6068): ("gs_usb",     "CANable / candleLight",          "0"),
    (0x1CD1, 0x0530): ("ixxat",      "IXXAT USB-to-CAN V2",            "0"),
}


def _probe_usb_adapters():
    """Look for known USB-CAN adapters by VID/PID. Doesn't require a driver
    to be bound — just that the OS enumerates the device."""
    found = []
    try:
        import usb.core  # type: ignore
    except Exception:
        return found
    try:
        devs = list(usb.core.find(find_all=True))
    except Exception as exc:  # noqa: BLE001
        log.warning("pyusb enumerate failed: %s", exc)
        return found
    for d in devs:
        key = (int(d.idVendor), int(d.idProduct))
        if key in USB_CAN_ADAPTERS:
            backend, label, default_chan = USB_CAN_ADAPTERS[key]
            found.append({
                "interface": backend,
                "channel":   default_chan,
                "label":     label,
                "vid":       f"{key[0]:04X}",
                "pid":       f"{key[1]:04X}",
                "present":   True,
            })
    return found


def list_interfaces():
    """Return a list of CAN interfaces the UI can offer.

    Order of priority:
      1. USB adapters whose VID/PID we recognize (works even when the
         python-can driver can't open them — useful diagnostic).
      2. Whatever `python-can`'s own auto-detect finds.
      3. A small static fallback so the dropdown is never empty.
    """
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()

    def _add(item):
        key = (item["interface"], item.get("channel") or "")
        if key in seen:
            return
        seen.add(key)
        out.append(item)

    for it in _probe_usb_adapters():
        _add(it)

    try:
        for cfg in can.detect_available_configs():
            iface = cfg.get("interface") or cfg.get("bustype")
            chan = cfg.get("channel")
            if iface and chan is not None:
                _add({"interface": iface, "channel": str(chan)})
    except Exception as exc:  # noqa: BLE001
        log.warning("detect_available_configs failed: %s", exc)

    if not out:
        for iface in ("pcan", "kvaser", "vector", "ixxat", "slcan",
                      "socketcan", "neovi", "virtual"):
            _add({"interface": iface, "channel": ""})
    return out


def probe_can() -> dict:
    """Diagnostic snapshot: which adapters are physically present, which
    backends python-can can see, and whether opening them succeeds.
    Useful for the UI to explain *why* an interface isn't usable yet
    (e.g. driver missing on Windows)."""
    adapters = _probe_usb_adapters()

    auto: list[dict] = []
    try:
        for cfg in can.detect_available_configs():
            auto.append({k: (str(v) if not isinstance(v, (str, int, bool)) else v)
                         for k, v in cfg.items()})
    except Exception as exc:  # noqa: BLE001
        auto = [{"error": str(exc)}]

    # For each USB-detected adapter, try opening with python-can to surface
    # whatever OS-level error is in the way (typical: missing WinUSB driver).
    open_results = []
    for a in adapters:
        chan = a["channel"] or 0
        try:
            chan_arg = int(chan) if str(chan).isdigit() else chan
            bus = can.Bus(interface=a["interface"], channel=chan_arg,
                          bitrate=500_000)
            bus.shutdown()
            open_results.append({**a, "openable": True, "error": None})
        except Exception as exc:  # noqa: BLE001
            open_results.append({
                **a,
                "openable": False,
                "error":    f"{type(exc).__name__}: {exc}",
            })

    return {
        "usb_adapters_present": adapters,
        "python_can_configs":   auto,
        "open_attempts":        open_results,
    }


class CanTransport(OtaTransport):
    chunk_size = CAN_CLASSIC_PAYLOAD  # updated after HELLO_ACK

    def __init__(self, interface: str, channel: str, bitrate: int = 500_000,
                 fd: bool = False, data_bitrate: int = 2_000_000):
        self.interface = interface
        self.channel = channel
        self.bitrate = int(bitrate)
        self.fd = fd
        self.data_bitrate = data_bitrate
        self.bus: Optional[can.BusABC] = None
        self._frame_size = 8
        self._unacked_since_poll = 0
        self._total_size = 0
        self._img_crc32 = 0
        self._fw_version = 0
        # Some backends (e.g. canalystii) expose multiple physical channels
        # on a single bus and require every Message to carry msg.channel.
        # We resolve a numeric channel index to use for outgoing frames.
        self._tx_channel: int | str | None = self._resolve_tx_channel(channel)

    @staticmethod
    def _resolve_tx_channel(channel) -> int | str | None:
        if channel is None or channel == "":
            return 0
        try:
            return int(channel)
        except (TypeError, ValueError):
            return channel

    # -- lifecycle -------------------------------------------------------
    def connect(self) -> None:
        kwargs = dict(interface=self.interface, channel=self.channel or None,
                      bitrate=self.bitrate, receive_own_messages=False)
        if self.fd:
            kwargs.update(fd=True, data_bitrate=self.data_bitrate)
        try:
            self.bus = can.Bus(**kwargs)
        except Exception as exc:  # noqa: BLE001 -- python-can raises many
            raise TransportError(f"Could not open CAN bus: {exc}") from exc
        # Drain anything stale.
        self._drain()

    def disconnect(self) -> None:
        if self.bus is not None:
            try:
                self.bus.shutdown()
            except Exception:  # noqa: BLE001
                pass
            self.bus = None

    # -- protocol --------------------------------------------------------
    def send_command(self, cmd: int, payload: bytes = b"",
                     flags: int = 0, param: int = 0) -> dict:
        # Force any pending data to be ACK'd before sending control frames.
        if self._unacked_since_poll:
            self._wait_data_ack()
            self._unacked_since_poll = 0

        ctrl = build_can_ctrl(cmd, 0, flags, param)
        msg = can.Message(arbitration_id=CAN_ID_CTRL_TX, data=ctrl,
                          is_extended_id=False, is_fd=self.fd,
                          channel=self._tx_channel)
        self._send(msg)

        resp = self._wait_ctrl_reply(timeout=ACK_TIMEOUT)
        # Detect FDCAN capability from HELLO_ACK flags (bit 0).
        if cmd == CMD_HELLO and resp["cmd"] == CMD_HELLO_ACK:
            if resp["flags"] & 0x01 and self.fd:
                self._frame_size = 64
                self.chunk_size = FDCAN_PAYLOAD
            else:
                self._frame_size = 8
                self.chunk_size = CAN_CLASSIC_PAYLOAD
        # Map to common return shape with `payload` empty (param carries data).
        resp["payload"] = b""
        resp["seq_num"] = resp.get("seq", 0)
        return resp

    def send_data_chunk(self, seq: int, chunk: bytes) -> bool:
        if self.bus is None:
            raise TransportError("Not connected")
        last_err: Exception | None = None
        for attempt in range(RETRIES):
            try:
                payload = build_can_data(seq, chunk, self._frame_size)
                msg = can.Message(arbitration_id=CAN_ID_DATA, data=payload,
                                  is_extended_id=False, is_fd=self.fd,
                                  channel=self._tx_channel)
                self._send(msg)
                self._unacked_since_poll += 1
                if self._unacked_since_poll >= ACK_EVERY:
                    self._wait_data_ack()
                    self._unacked_since_poll = 0
                return True
            except TransportError as exc:
                last_err = exc
                log.warning("DATA seq=%d retry %d (%s)", seq, attempt + 1, exc)
                self._unacked_since_poll = 0
        raise TransportError(
            f"CAN DATA seq={seq} failed after {RETRIES} retries: {last_err}"
        )

    def flush_pending_acks(self):
        if self._unacked_since_poll:
            self._wait_data_ack()
            self._unacked_since_poll = 0

    # -- helpers ---------------------------------------------------------
    def _send(self, msg: can.Message):
        try:
            self.bus.send(msg, timeout=ACK_TIMEOUT)
        except can.CanError as exc:
            raise TransportError(f"CAN send failed: {exc}") from exc

    def _wait_ctrl_reply(self, timeout: float) -> dict:
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TransportError("Timeout waiting for control reply")
            msg = self.bus.recv(timeout=remaining)
            if msg is None:
                continue
            if msg.arbitration_id == CAN_ID_CTRL_RX:
                return parse_can_ctrl(bytes(msg.data))

    def _wait_data_ack(self):
        deadline = time.monotonic() + ACK_TIMEOUT
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TransportError("Timeout waiting for DATA_ACK")
            msg = self.bus.recv(timeout=remaining)
            if msg is None:
                continue
            if msg.arbitration_id == CAN_ID_CTRL_RX:
                ctrl = parse_can_ctrl(bytes(msg.data))
                if ctrl["cmd"] == CMD_DATA_ACK:
                    return ctrl

    def _drain(self):
        if not self.bus:
            return
        while True:
            m = self.bus.recv(timeout=0.0)
            if m is None:
                return
