"""Firmware file loader.

Handles both raw .bin and ELF inputs:
  * .elf  -> walk PT_LOAD segments, sort by p_paddr, fill gaps with 0xFF,
            validate every byte falls inside Slot A and pad to 32-byte alignment.
  * .bin  -> read as-is (still validated against Slot A size).

Firmware version is sourced from a `.note.fw_version` / `.fw_version` ELF
section if present, otherwise from a `v{major}.{minor}.{patch}` filename
pattern.
"""

import re
from pathlib import Path

from elftools.elf.elffile import ELFFile

from .crc import crc32

SLOT_A_START = 0x08020000
SLOT_A_END   = 0x0808FFFF          # inclusive
SLOT_A_SIZE  = SLOT_A_END - SLOT_A_START + 1   # 0x70000 = 448 KB region

# Whole on-chip flash window (used when the user opts out of Slot A enforcement).
FLASH_START  = 0x08000000
FLASH_END    = 0x080FFFFF

MAX_FW_SIZE  = 384 * 1024
ALIGN        = 32
PAD_BYTE     = 0xFF


class FirmwareError(Exception):
    """Raised for any user-visible firmware load/validation problem."""


_VERSION_RE = re.compile(r"v(\d+)\.(\d+)\.(\d+)", re.IGNORECASE)


def _version_from_filename(name: str):
    m = _VERSION_RE.search(name)
    if m:
        return f"{int(m.group(1))}.{int(m.group(2))}.{int(m.group(3))}"
    return None


def _version_from_note(elf: ELFFile):
    candidates = (".note.fw_version", ".fw_version", ".note.version")
    for section in elf.iter_sections():
        if section.name in candidates:
            blob = section.data()
            for token in blob.split(b"\x00"):
                try:
                    s = token.decode("utf-8", errors="ignore").strip()
                except Exception:
                    continue
                m = _VERSION_RE.search(s) or re.match(r"^(\d+)\.(\d+)\.(\d+)$", s)
                if m:
                    return f"{int(m.group(1))}.{int(m.group(2))}.{int(m.group(3))}"
    return None


def _pad_align(data: bytes) -> bytes:
    rem = len(data) % ALIGN
    if rem:
        data = data + bytes([PAD_BYTE] * (ALIGN - rem))
    return data


def _check_size(data: bytes):
    if len(data) > MAX_FW_SIZE:
        raise FirmwareError(
            f"Firmware too large: {len(data)} bytes (max {MAX_FW_SIZE} = 384 KB)"
        )


def load_firmware(path, allow_any_flash: bool = False):
    """Load .elf or .bin and return a descriptor dict.

    Args:
        path:           input file (.elf or .bin)
        allow_any_flash: if True, only validate that segments live somewhere in
                        on-chip flash (0x08000000-0x080FFFFF). Use this when
                        flashing a non-Slot-A image (testing / bootloader).
                        Default False enforces strict Slot A rules from spec.

    Returns:
        {
          'path':        absolute path,
          'is_elf':      bool,
          'binary':      flat bytes (already padded to 32-byte alignment),
          'size':        len(binary),
          'crc32':       0xXXXXXXXX,
          'version':     'M.m.p' or 'unknown',
          'load_address': base flash address,
          'slot_a':      True if image actually fits Slot A,
        }
    """
    p = Path(path)
    if not p.exists():
        raise FirmwareError(f"File not found: {path}")
    suffix = p.suffix.lower()
    if suffix == ".bin":
        return _load_bin(p)
    if suffix == ".elf":
        return _load_elf(p, allow_any_flash)
    raise FirmwareError(f"Unsupported file type '{suffix}'. Use .elf or .bin")


def _is_slot_a(start: int, end: int) -> bool:
    return start >= SLOT_A_START and end <= SLOT_A_END


def _validate_segment(start: int, end: int, allow_any_flash: bool):
    if allow_any_flash:
        if start < FLASH_START or end > FLASH_END:
            raise FirmwareError(
                f"Segment 0x{start:08X}-0x{end:08X} is outside the chip's flash "
                f"(0x{FLASH_START:08X}-0x{FLASH_END:08X})."
            )
        return
    if not _is_slot_a(start, end):
        raise FirmwareError(
            f"Segment 0x{start:08X}-0x{end:08X} is outside Slot A "
            f"(0x{SLOT_A_START:08X}-0x{SLOT_A_END:08X})."
        )


def _load_bin(p: Path):
    data = p.read_bytes()
    _check_size(data)
    binary = _pad_align(data)
    version = _version_from_filename(p.name) or "unknown"
    base = SLOT_A_START
    return {
        "path": str(p.resolve()),
        "is_elf": False,
        "binary": binary,
        "size": len(binary),
        "crc32": crc32(binary),
        "version": version,
        "load_address": base,
        "slot_a": _is_slot_a(base, base + len(binary) - 1),
    }


def _load_elf(p: Path, allow_any_flash: bool):
    with open(p, "rb") as fh:
        elf = ELFFile(fh)
        loadable = [
            seg for seg in elf.iter_segments()
            if seg["p_type"] == "PT_LOAD" and seg["p_filesz"] > 0
        ]
        if not loadable:
            raise FirmwareError("ELF contains no loadable PT_LOAD segments")

        # Filter to flash-resident segments only -- ignore RAM / DTCM init
        # segments that some toolchains emit (paddr in 0x20xx_xxxx etc.).
        flash_segs = [s for s in loadable
                      if FLASH_START <= s["p_paddr"] <= FLASH_END]
        if not flash_segs:
            raise FirmwareError(
                "ELF has no flash-resident PT_LOAD segments. Make sure the "
                "linker placed code in flash (origin 0x08000000+)."
            )

        flash_segs.sort(key=lambda s: s["p_paddr"])

        for seg in flash_segs:
            start = seg["p_paddr"]
            end = start + seg["p_filesz"] - 1
            _validate_segment(start, end, allow_any_flash)

        base = flash_segs[0]["p_paddr"]
        end  = max(s["p_paddr"] + s["p_filesz"] for s in flash_segs)
        size = end - base
        if size > MAX_FW_SIZE:
            raise FirmwareError(
                f"ELF span {size} bytes exceeds firmware limit ({MAX_FW_SIZE})."
            )

        buf = bytearray([PAD_BYTE] * size)
        for seg in flash_segs:
            offset = seg["p_paddr"] - base
            blob = seg.data()
            buf[offset:offset + len(blob)] = blob

        version = (_version_from_note(elf)
                   or _version_from_filename(p.name)
                   or "unknown")

    binary = _pad_align(bytes(buf))
    _check_size(binary)
    return {
        "path": str(p.resolve()),
        "is_elf": True,
        "binary": binary,
        "size": len(binary),
        "crc32": crc32(binary),
        "version": version,
        "load_address": base,
        "slot_a": _is_slot_a(base, base + len(binary) - 1),
    }


def save_bin(descriptor, out_path) -> str:
    """Save the flat binary from a descriptor to disk."""
    out = Path(out_path)
    out.write_bytes(descriptor["binary"])
    return str(out.resolve())
