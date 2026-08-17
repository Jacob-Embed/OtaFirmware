"""Real USB-CAN adapter detection — Waveshare USB-CAN-B (CANalyst-II) via
python-can, the whole Waveshare/ZLG USB-CAN-FD-family via ControlCANFD.dll
(see ota/zcanfd.py — probes every known device-type code on that driver, so a
different model on the same family shows up without new code here), and any
Kvaser-branded adapter (Leaf Light, USBcan Pro, ...) via python-can's kvaser
backend (Kvaser's own CANlib, canlib32.dll).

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
# Kvaser AB's registered USB Vendor ID — shared across their whole adapter
# family (Leaf Light, Leaf Light v2, USBcan Pro, ...), each with its own PID,
# so matching on VID alone (like the Waveshare-FD-family probe above) catches
# any Kvaser-branded adapter without needing to enumerate every model's PID.
KVASER_VID = 0x0BFD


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

    devices.extend(_detect_kvaser())
    return devices


def _detect_kvaser() -> List[CanDeviceInfo]:
    """pyusb only confirms a Kvaser-branded device is physically present —
    actually talking to it needs Kvaser's own CANlib (canlib32.dll), which
    python-can's kvaser backend loads internally with no simple public
    "is the driver installed" query exposed. Same approach as zcanfd.probe()
    for the Waveshare-FD family: actually open channel 0 (then immediately
    close it) as the real test, since that's more robust across python-can
    versions than reaching into its internal CANlib bindings. If that isn't
    possible (driver not installed), still list the device (driver_ok=False,
    like the Waveshare "No Driver" case) so the operator knows it was seen
    but isn't usable yet. Assumes 1 channel — correct for Kvaser's common
    single-channel adapters (e.g. Leaf Light); a multi-channel Kvaser device
    would need real channel enumeration added here."""
    devices: List[CanDeviceInfo] = []
    try:
        import usb.core
        if usb.core.find(idVendor=KVASER_VID) is None:
            return devices
    except Exception as e:
        log.info("pyusb Kvaser detection unavailable: %s", e)
        return devices

    driver_ok = False
    try:
        import can
        probe_bus = can.Bus(interface="kvaser", channel=0, bitrate=500000)
        probe_bus.shutdown()
        driver_ok = True
    except Exception as e:
        log.info("Kvaser CANlib not available (driver likely not installed): %s", e)

    devices.append({
        "type": "usb-can-kvaser",
        "port": "USB:Kvaser0",
        "description": "Kvaser CAN Adapter, channel 0" + ("" if driver_ok else " (CANlib driver not found)"),
        "manufacturer": "Kvaser",
        "interface": "kvaser",
        "driver_ok": driver_ok,
        "channel": 0,
    })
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
