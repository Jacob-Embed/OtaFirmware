"""Real USB-CAN adapter detection — Waveshare USB-CAN-B (CANalyst-II) via
python-can, plus the whole Waveshare/ZLG USB-CAN-FD-family via ControlCANFD.dll
(see ota/zcanfd.py — probes every known device-type code on that driver, so a
different model on the same family shows up without new code here).

This is a separate physical layer from the Hermes MQTT fleet and from
ota/serial_link.py's OTA board link: it's for the legacy Connect.tsx page,
which lets an operator put a real CAN adapter "on bus" and see/send raw
frames, independent of any Hermes board or OTA session. The actual bus
open/read/write loop lives in main.py's /ws/bus handler since it's tightly
coupled to that WebSocket's lifecycle; this module only detects hardware.

Deliberately does NOT list arbitrary serial/COM ports as CAN candidates —
an earlier version did, to catch CAN-FD dongles before real support existed
for them, but that meant any unrelated USB-serial chip (a Prolific/FTDI
adapter for some other peripheral, etc.) showed up in this list too with no
way to tell it apart from a real adapter. Now that the FD family above is
detected properly, the list only shows things confirmed to actually be CAN
hardware.
"""
from __future__ import annotations

import logging
from typing import List, Optional, TypedDict

log = logging.getLogger("ota.usb_can")

WAVESHARE_VID = 0x04D8
WAVESHARE_PID = 0x0053


class CanDeviceInfo(TypedDict):
    type: str
    port: str
    description: str
    manufacturer: str
    interface: str
    driver_ok: bool
    channel: Optional[int]


def detect_devices() -> List[CanDeviceInfo]:
    """Detect a Waveshare USB-CAN-B (both CAN1/CAN2 channels) via pyusb, a
    Waveshare USB-CAN-FD via its ControlCANFD.dll, plus every serial/COM port
    on the system as a selectable candidate (no description filtering — see
    module docstring)."""
    devices: List[CanDeviceInfo] = []

    try:
        import usb.core
        dev = usb.core.find(idVendor=WAVESHARE_VID, idProduct=WAVESHARE_PID)
        if dev is not None:
            for ch in (0, 1):
                devices.append({
                    "type": "usb-can",
                    "port": f"USB:CAN{ch + 1}",
                    "description": f"Waveshare USB-CAN-B CAN{ch + 1} (CANalyst-II)",
                    "manufacturer": "Waveshare/Chuangxin",
                    "interface": "canalystii",
                    "driver_ok": True,
                    "channel": ch,
                })
    except Exception as e:
        log.info("pyusb Waveshare detection unavailable: %s", e)

    # This whole device family doesn't enumerate over pyusb with a fixed
    # VID/PID the way USB-CAN-B does — the vendor DLL (ControlCANFD.dll)
    # opens it internally by a device-type code instead, so "detection" here
    # means actually calling ZCAN_OpenDevice and seeing if it succeeds.
    # zcanfd.probe() tries every known Waveshare/ZLG device-type code on this
    # same driver (USBCANFD-200U, USBCAN-2E-U, USBCAN-E-U, ...) — whichever
    # model is actually plugged in gets picked up without this needing to
    # know its exact type ahead of time.
    try:
        from . import zcanfd
        model = zcanfd.is_available() and zcanfd.probe()
        if model:
            for ch in (0, 1):
                devices.append({
                    "type": "usb-can-fd",
                    "port": f"USB:CANFD{ch + 1}",
                    "description": f"Waveshare {model} channel {ch} (CAN mode)",
                    "manufacturer": "Waveshare",
                    "interface": "usbcanfd",
                    "driver_ok": True,
                    "channel": ch,
                })
    except Exception as e:
        log.info("USB-CAN-FD-family detection unavailable: %s", e)

    return devices


def has_python_can() -> bool:
    try:
        import can  # noqa: F401
        return True
    except ImportError:
        return False


def has_pyserial() -> bool:
    try:
        import serial  # noqa: F401
        return True
    except ImportError:
        return False
