"""Real USB-CAN adapter detection — Waveshare USB-CAN-B (CANalyst-II) via
python-can, plus generic serial/slcan CAN adapters via pyserial.

This is a separate physical layer from the Hermes MQTT fleet and from
ota/serial_link.py's OTA board link: it's for the legacy Connect.tsx page,
which lets an operator put a real CAN adapter "on bus" and see/send raw
frames, independent of any Hermes board or OTA session. The actual bus
open/read/write loop lives in main.py's /ws/bus handler since it's tightly
coupled to that WebSocket's lifecycle; this module only detects hardware.
"""
from __future__ import annotations

import logging
from typing import List, Optional, TypedDict

log = logging.getLogger("ota.usb_can")

WAVESHARE_VID = 0x04D8
WAVESHARE_PID = 0x0053

_SERIAL_CAN_KEYWORDS = ("can", "slcan", "canable", "usb-can", "gs_usb", "candlelight")


class CanDeviceInfo(TypedDict):
    type: str
    port: str
    description: str
    manufacturer: str
    interface: str
    driver_ok: bool
    channel: Optional[int]


def detect_devices() -> List[CanDeviceInfo]:
    """Detect a Waveshare USB-CAN-B (both CAN1/CAN2 channels) via pyusb, and any
    COM port that looks like a serial/slcan CAN adapter."""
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

    try:
        from serial.tools import list_ports
        for p in list_ports.comports():
            desc = (p.description or "").lower()
            if p.vid is not None and any(k in desc for k in _SERIAL_CAN_KEYWORDS):
                devices.append({
                    "type": "serial",
                    "port": p.device,
                    "description": p.description or p.device,
                    "manufacturer": p.manufacturer or "",
                    "interface": "serial",
                    "driver_ok": True,
                    "channel": None,
                })
    except Exception as e:
        log.info("serial port scan failed: %s", e)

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
