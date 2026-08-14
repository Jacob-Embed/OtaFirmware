"""ctypes wrapper for Waveshare's USB-CAN-FD adapter.

Talks to the vendor's ControlCANFD.dll via its "ZCAN_*" function API — this
is a genuinely different, modern interface from the older VCI_*-prefixed
ControlCAN.dll used by some other Chinese CAN adapters (that older one is
32-bit only and was already tried and abandoned earlier for this project).
ControlCANFD.dll ships in both 32-bit and 64-bit builds; this app bundles
and loads the 64-bit one (ota/vendor/ControlCANFD.dll), so it runs directly
in-process alongside the rest of the (64-bit) backend — no separate helper
process needed.

Function signatures and struct layouts below are transcribed directly from
Waveshare's own official x64 Python demo (not guessed/reverse-engineered):
    https://files.waveshare.com/wiki/USB-CAN-FD/Demo/USB-CAN-FD-python-demo.zip
    -> python(x64)_example_python3.8.8_v2.0/cxcanfd_x64_v2.0.docx
      (a plain .py file with a misleading .docx extension from Waveshare's
      own packaging, not a real Word document)

Only the classic-CAN path (ZCAN_Transmit/ZCAN_Receive, TYPE_CAN, 8-byte
frames) is used here — this app's own wire protocol (sequence/timing/OTA)
never sends anything larger than an 8-byte classic CAN frame, so the
adapter's CAN-FD capability (up to 64-byte frames, BRS/ESI, dual bit-rate
data phase) is simply unused. That keeps this wrapper — and main.py's
bridge — working with exactly the same 8-byte frame assumptions already
used everywhere else in this app.

UNVERIFIED AGAINST REAL HARDWARE: written from the vendor's documented API,
not confirmed against an actual adapter (none was available while writing
this). Expect to iterate once tested against the real device.
"""
from __future__ import annotations

import ctypes
import sys
from ctypes import (
    Structure,
    Union,
    byref,
    c_long,
    c_ubyte,
    c_uint,
    c_ulong,
    c_ulonglong,
    c_ushort,
    c_void_p,
)
from pathlib import Path
from typing import List, Optional, Tuple

VCI_USBCAN2 = 41  # device_type expected by ZCAN_OpenDevice for this adapter family
STATUS_OK = 1
TYPE_CAN = 0
TYPE_CANFD = 1

# Every device-type code Waveshare/ZLG document for this same ControlCANFD.dll
# API family (from the vendor's own header, ControlCANFD.h) — NOT just the one
# USB-CAN-FD-200U model this app was first written against. Trying all of them
# on open means a different model on this same driver (present now or shipped
# later) is picked up automatically instead of needing a new constant hardcoded
# in here every time.
KNOWN_DEVICE_TYPES: List[Tuple[int, str]] = [
    (41, "USBCANFD-200U"),
    (21, "USBCAN-2E-U"),
    (20, "USBCAN-E-U"),
]


class ZcanFdError(Exception):
    pass


# ── ctypes structures (bit-for-bit as in Waveshare's own demo) ─────────────

class _ZCAN_CHANNEL_CAN_INIT_CONFIG(Structure):
    _fields_ = [
        ("acc_code", c_uint), ("acc_mask", c_uint), ("reserved", c_uint),
        ("filter", c_ubyte), ("timing0", c_ubyte), ("timing1", c_ubyte), ("mode", c_ubyte),
    ]


class _ZCAN_CHANNEL_CANFD_INIT_CONFIG(Structure):
    _fields_ = [
        ("acc_code", c_uint), ("acc_mask", c_uint), ("abit_timing", c_uint),
        ("dbit_timing", c_uint), ("brp", c_uint), ("filter", c_ubyte),
        ("mode", c_ubyte), ("pad", c_ushort), ("reserved", c_uint),
    ]


class _ZCAN_CHANNEL_INIT_CONFIG_UNION(Union):
    _fields_ = [("can", _ZCAN_CHANNEL_CAN_INIT_CONFIG), ("canfd", _ZCAN_CHANNEL_CANFD_INIT_CONFIG)]


class ZCAN_CHANNEL_INIT_CONFIG(Structure):
    _fields_ = [("can_type", c_uint), ("config", _ZCAN_CHANNEL_INIT_CONFIG_UNION)]


class ZCAN_CAN_FRAME(Structure):
    _fields_ = [
        ("can_id", c_uint, 29), ("err", c_uint, 1), ("rtr", c_uint, 1), ("eff", c_uint, 1),
        ("can_dlc", c_ubyte), ("_pad", c_ubyte), ("_res0", c_ubyte), ("_res1", c_ubyte),
        ("data", c_ubyte * 8),
    ]


class ZCAN_Transmit_Data(Structure):
    _fields_ = [("frame", ZCAN_CAN_FRAME), ("transmit_type", c_uint)]


class ZCAN_Receive_Data(Structure):
    _fields_ = [("frame", ZCAN_CAN_FRAME), ("timestamp", c_ulonglong)]


def dll_path() -> Path:
    # Same frozen-vs-dev resolution as main.py's _FRONTEND_DIR — a pure
    # Python module's __file__ doesn't point to a real on-disk location once
    # bundled into the PyInstaller archive, only sys._MEIPASS (the temp
    # extraction dir) does. The DLL is read-only and doesn't need to persist
    # across runs, so unlike embedded_pg.py's data it belongs in _MEIPASS,
    # not next to the real .exe.
    if getattr(sys, "frozen", False):
        return Path(sys._MEIPASS) / "ota" / "vendor" / "ControlCANFD.dll"
    return Path(__file__).resolve().parent / "vendor" / "ControlCANFD.dll"


def _load_dll() -> ctypes.WinDLL:
    path = dll_path()
    if not path.is_file():
        raise ZcanFdError(f"ControlCANFD.dll not found at {path}")
    dll = ctypes.WinDLL(str(path))
    dll.ZCAN_OpenDevice.argtypes = (c_uint, c_uint, c_uint)
    dll.ZCAN_OpenDevice.restype = c_void_p
    dll.ZCAN_SetAbitBaud.argtypes = (c_void_p, c_ulong, c_ulong)
    dll.ZCAN_SetAbitBaud.restype = c_ulong
    dll.ZCAN_SetDbitBaud.argtypes = (c_void_p, c_ulong, c_ulong)
    dll.ZCAN_SetDbitBaud.restype = c_ulong
    dll.ZCAN_SetCANFDStandard.argtypes = (c_void_p, c_ulong, c_ulong)
    dll.ZCAN_SetCANFDStandard.restype = c_ulong
    dll.ZCAN_InitCAN.argtypes = (c_void_p, c_ulong, c_void_p)
    dll.ZCAN_InitCAN.restype = c_void_p
    dll.ZCAN_StartCAN.argtypes = (c_void_p,)
    dll.ZCAN_StartCAN.restype = c_ulong
    dll.ZCAN_Transmit.argtypes = (c_void_p, c_void_p, c_ulong)
    dll.ZCAN_Transmit.restype = c_ulong
    dll.ZCAN_GetReceiveNum.argtypes = (c_void_p, c_ulong)
    dll.ZCAN_GetReceiveNum.restype = c_ulong
    dll.ZCAN_Receive.argtypes = (c_void_p, c_void_p, c_ulong, c_long)
    dll.ZCAN_Receive.restype = c_ulong
    dll.ZCAN_ResetCAN.argtypes = (c_void_p,)
    dll.ZCAN_ResetCAN.restype = c_ulong
    dll.ZCAN_CloseDevice.argtypes = (c_void_p,)
    dll.ZCAN_CloseDevice.restype = c_ulong
    return dll


def is_available() -> bool:
    return dll_path().is_file()


def _open_any(dll):
    """Tries every known device-type code in turn and returns
    (dev_type, label, handle) for the first one that actually answers
    ZCAN_OpenDevice, or None if none of them do — this is what lets a
    different Waveshare/ZLG model on this same driver family get picked up
    automatically instead of only ever trying one hardcoded device type."""
    for dev_type, label in KNOWN_DEVICE_TYPES:
        try:
            dev = dll.ZCAN_OpenDevice(dev_type, 0, 0)
        except OSError:
            continue
        if dev:
            return dev_type, label, dev
    return None


def probe() -> Optional[str]:
    """Returns the matched model label (e.g. "USBCANFD-200U") if any known
    Waveshare/ZLG device answers ZCAN_OpenDevice right now, else None — still
    usable as a plain bool (a string is truthy, None is falsy). Opens and
    immediately closes again, so it doesn't interfere with a subsequent real
    connect."""
    try:
        dll = _load_dll()
    except ZcanFdError:
        return None
    found = _open_any(dll)
    if found is None:
        return None
    _dev_type, label, dev = found
    dll.ZCAN_CloseDevice(dev)
    return label


class ZcanFdBus:
    """One open device + one started channel, classic-CAN mode only (see
    module docstring for why FD framing isn't used)."""

    def __init__(self, channel: int, bitrate: int):
        self._dll = _load_dll()
        found = _open_any(self._dll)
        if found is None:
            raise ZcanFdError("ZCAN_OpenDevice failed — no Waveshare/ZLG USB-CAN-FD-family adapter found")
        self._dev_type, self.model_label, self._dev = found

        # Both bit-timing phases are set unconditionally, matching the
        # vendor demo — the DLL's device-level config expects both even when
        # only classic (non-FD) frames end up being sent on this channel.
        if self._dll.ZCAN_SetAbitBaud(self._dev, channel, bitrate) != STATUS_OK:
            self._safe_close()
            raise ZcanFdError(f"ZCAN_SetAbitBaud(channel={channel}, {bitrate}) failed")
        if self._dll.ZCAN_SetDbitBaud(self._dev, channel, max(bitrate, 1_000_000)) != STATUS_OK:
            self._safe_close()
            raise ZcanFdError(f"ZCAN_SetDbitBaud(channel={channel}) failed")
        if self._dll.ZCAN_SetCANFDStandard(self._dev, channel, 0) != STATUS_OK:  # 0 = ISO
            self._safe_close()
            raise ZcanFdError(f"ZCAN_SetCANFDStandard(channel={channel}) failed")

        init_config = ZCAN_CHANNEL_INIT_CONFIG()
        # TYPE_CAN (classic-only channel init) opened and started without
        # error on real hardware but silently received nothing — the vendor's
        # own reference demo (DemoCANDlg.cpp) always initializes with
        # TYPE_CANFD instead, even when only relaying classic frames; a
        # CANFD-mode channel still sends/receives plain classic CAN frames
        # fine (that's a property of the individual frame, not the channel
        # mode), so matching the vendor's exact init path is the safe fix.
        init_config.can_type = TYPE_CANFD
        # acc_code/acc_mask left at their zeroed ctypes default would filter
        # the hardware's receive acceptance to ID 0x000 only — silently
        # dropping every real frame while ZCAN_OpenDevice/InitCAN/StartCAN
        # all still report success. Vendor's own reference demo explicitly
        # sets acc_code=0, acc_mask=0xFFFFFFFF to accept every ID; this app
        # is a generic bridge/monitor, so it always wants everything.
        init_config.config.canfd.acc_code = 0
        init_config.config.canfd.acc_mask = 0xFFFFFFFF
        init_config.config.canfd.abit_timing = 0
        init_config.config.canfd.dbit_timing = 0
        init_config.config.canfd.brp = 0
        init_config.config.canfd.filter = 0
        init_config.config.canfd.mode = 0
        init_config.config.canfd.pad = 0
        init_config.config.canfd.reserved = 0
        self._chan = self._dll.ZCAN_InitCAN(self._dev, channel, byref(init_config))
        if not self._chan:
            self._safe_close()
            raise ZcanFdError(f"ZCAN_InitCAN(channel={channel}) failed")
        if self._dll.ZCAN_StartCAN(self._chan) != STATUS_OK:
            self._safe_close()
            raise ZcanFdError(f"ZCAN_StartCAN(channel={channel}) failed")

    def send(self, can_id: int, data: bytes) -> bool:
        msg = ZCAN_Transmit_Data()
        msg.transmit_type = 0  # normal send
        msg.frame.eff = 1 if can_id > 0x7FF else 0
        msg.frame.rtr = 0
        msg.frame.can_id = can_id
        msg.frame.can_dlc = min(len(data), 8)
        for i in range(msg.frame.can_dlc):
            msg.frame.data[i] = data[i]
        return self._dll.ZCAN_Transmit(self._chan, byref(msg), 1) == 1

    def recv(self, timeout_ms: int = 50) -> List[Tuple[int, bytes]]:
        n = self._dll.ZCAN_GetReceiveNum(self._chan, TYPE_CAN)
        if n <= 0:
            return []
        buf = (ZCAN_Receive_Data * n)()
        got = self._dll.ZCAN_Receive(self._chan, byref(buf), n, timeout_ms)
        out: List[Tuple[int, bytes]] = []
        for i in range(got):
            f = buf[i].frame
            out.append((f.can_id, bytes(f.data[: f.can_dlc])))
        return out

    def _safe_close(self) -> None:
        try:
            self._dll.ZCAN_CloseDevice(self._dev)
        except OSError:
            pass

    def close(self) -> None:
        try:
            self._dll.ZCAN_ResetCAN(self._chan)
        except OSError:
            pass
        self._safe_close()
