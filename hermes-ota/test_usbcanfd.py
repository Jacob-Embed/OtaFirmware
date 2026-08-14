"""Standalone USB-CAN-FD diagnostic script — run this directly (not through
the packaged exe) to see exactly which step fails.

Uses the SAME ControlCANFD.dll and the SAME function calls as the app's
ota/zcanfd.py, but prints verbose step-by-step status instead of just
raising a clean error, so we can see exactly where it breaks: DLL load,
device open, bit-rate config, channel init, channel start, send, or receive.

HOW TO RUN
----------
1. Make sure this file and ControlCANFD.dll are in the SAME folder.
   (Copy it from: hermes-ota\\ota\\vendor\\ControlCANFD.dll)
2. Plug in the USB-CAN-FD adapter.
3. You need Python 3 (64-bit) installed. Check with:
       python --version
   If that's missing or shows 32-bit, get 64-bit Python 3 from python.org.
4. Open a terminal in this folder and run:
       python test_usbcanfd.py
5. Copy/paste ALL the output back — especially whichever line says "FAILED".

This script does NOT need the rest of the app (no FastAPI, no database,
nothing) — it only needs ControlCANFD.dll sitting next to it.
"""
from __future__ import annotations

import sys
import time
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
    windll,
)
from pathlib import Path

VCI_USBCAN2 = 41
STATUS_OK = 1
TYPE_CAN = 0
TYPE_CANFD = 1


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


def step(msg: str) -> None:
    print(f"\n--- {msg} ---", flush=True)


def ok(msg: str) -> None:
    print(f"    OK: {msg}", flush=True)


def fail(msg: str) -> None:
    print(f"    FAILED: {msg}", flush=True)


def main() -> int:
    print("=" * 60)
    print("USB-CAN-FD standalone diagnostic")
    print("=" * 60)
    print(f"Python: {sys.version}")
    print(f"Python bitness: {64 if sys.maxsize > 2**32 else 32}-bit")

    dll_path = Path(__file__).resolve().parent / "ControlCANFD.dll"

    step(f"Looking for ControlCANFD.dll at: {dll_path}")
    if not dll_path.is_file():
        fail("File not found. Copy ControlCANFD.dll into this same folder and re-run.")
        return 1
    ok("file exists")

    step("Loading ControlCANFD.dll")
    try:
        dll = windll.LoadLibrary(str(dll_path))
    except OSError as e:
        fail(f"windll.LoadLibrary raised: {e}")
        fail("Common cause: bitness mismatch (32-bit Python can't load a 64-bit DLL, or vice versa).")
        return 1
    ok("DLL loaded")

    step("Binding function signatures (checks every function name actually exists in the DLL)")
    try:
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
    except AttributeError as e:
        fail(f"A function name doesn't exist in this DLL: {e}")
        fail("This would mean it's a different DLL version than expected — send me this output.")
        return 1
    ok("all function signatures bound")

    step(f"Opening device (ZCAN_OpenDevice(VCI_USBCAN2={VCI_USBCAN2}, 0, 0))")
    dev = dll.ZCAN_OpenDevice(VCI_USBCAN2, 0, 0)
    print(f"    returned handle: {dev}")
    if not dev:
        fail("Handle is 0/NULL — device not found or driver not bound.")
        fail("Check Windows Device Manager: is the adapter listed under 'Custom USB Devices' or")
        fail("similar (WinUSB), or does it show a yellow warning icon / different driver?")
        return 1
    ok(f"device opened, handle=0x{dev:x}")

    CHANNEL = 0
    ABIT_BAUD = 500000
    DBIT_BAUD = 2000000

    step(f"Setting arbitration bit-rate on channel {CHANNEL}: {ABIT_BAUD} bps")
    ret = dll.ZCAN_SetAbitBaud(dev, CHANNEL, ABIT_BAUD)
    print(f"    ZCAN_SetAbitBaud returned: {ret} (STATUS_OK={STATUS_OK})")
    if ret != STATUS_OK:
        fail("Arbitration baud rate rejected.")
    else:
        ok("abit baud set")

    step(f"Setting data-phase bit-rate on channel {CHANNEL}: {DBIT_BAUD} bps")
    ret = dll.ZCAN_SetDbitBaud(dev, CHANNEL, DBIT_BAUD)
    print(f"    ZCAN_SetDbitBaud returned: {ret}")
    if ret != STATUS_OK:
        fail("Data-phase baud rate rejected.")
    else:
        ok("dbit baud set")

    step(f"Setting CAN-FD standard (ISO) on channel {CHANNEL}")
    ret = dll.ZCAN_SetCANFDStandard(dev, CHANNEL, 0)
    print(f"    ZCAN_SetCANFDStandard returned: {ret}")
    if ret != STATUS_OK:
        fail("Rejected.")
    else:
        ok("standard set")

    step(f"Initializing channel {CHANNEL} (classic CAN mode, TYPE_CAN)")
    init_config = ZCAN_CHANNEL_INIT_CONFIG()
    init_config.can_type = TYPE_CAN
    init_config.config.can.mode = 0
    chan = dll.ZCAN_InitCAN(dev, CHANNEL, byref(init_config))
    print(f"    ZCAN_InitCAN returned channel handle: {chan}")
    if not chan:
        fail("Channel handle is 0/NULL.")
        dll.ZCAN_CloseDevice(dev)
        return 1
    ok(f"channel initialized, handle=0x{chan:x}")

    step(f"Starting channel {CHANNEL}")
    ret = dll.ZCAN_StartCAN(chan)
    print(f"    ZCAN_StartCAN returned: {ret}")
    if ret != STATUS_OK:
        fail("Channel failed to start.")
        dll.ZCAN_CloseDevice(dev)
        return 1
    ok("channel started")

    step("Sending a test frame (ID=0x123, data=[1,2,3,4,5,6,7,8])")
    msg = ZCAN_Transmit_Data()
    msg.transmit_type = 0
    msg.frame.eff = 0
    msg.frame.rtr = 0
    msg.frame.can_id = 0x123
    msg.frame.can_dlc = 8
    for i in range(8):
        msg.frame.data[i] = i + 1
    sent = dll.ZCAN_Transmit(chan, byref(msg), 1)
    print(f"    ZCAN_Transmit returned (frames actually sent): {sent}")
    if sent != 1:
        fail("Frame did not send (this can be normal if nothing else is on the bus to ACK it —")
        fail("classic CAN needs at least one other node/terminator to ACK, or it'll error out).")
    else:
        ok("frame sent")

    step("Listening for incoming frames for 10 seconds (bring traffic onto the bus now if you can)")
    end_time = time.time() + 10
    total_received = 0
    while time.time() < end_time:
        n = dll.ZCAN_GetReceiveNum(chan, TYPE_CAN)
        if n > 0:
            buf = (ZCAN_Receive_Data * n)()
            got = dll.ZCAN_Receive(chan, byref(buf), n, 100)
            for i in range(got):
                f = buf[i].frame
                data_hex = " ".join(f"{f.data[j]:02X}" for j in range(f.can_dlc))
                print(f"    RX  id=0x{f.can_id:X}  dlc={f.can_dlc}  data=[{data_hex}]")
                total_received += 1
        time.sleep(0.05)
    print(f"    total frames received in 10s: {total_received}")
    if total_received == 0:
        print("    (0 received isn't necessarily a failure — it just means nothing arrived")
        print("     on the bus during this window. Real test: send from another node/tool.)")

    step("Closing channel and device")
    dll.ZCAN_ResetCAN(chan)
    dll.ZCAN_CloseDevice(dev)
    ok("closed cleanly")

    print("\n" + "=" * 60)
    print("Diagnostic complete — copy everything above back for review.")
    print("=" * 60)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
