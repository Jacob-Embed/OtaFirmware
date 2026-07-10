"""Hermes firmware image: header layout, integrity, and signing.

Layout per ESS-ENG-SRS-003 / HERMES_OTA_PLAN.md §4:

    [ 64 B header ][ N B payload ][ optional 64 B ECDSA P-256 signature ]

Header (64 bytes, little-endian):
    off  size  field
      0    4   magic = b"HRMS"
      4    2   header_version = 1
      6    2   hw_type
      8    4   fw_version (semver packed: major:8 / minor:8 / patch:16)
     12    4   build_timestamp (unix epoch)
     16    4   image_size (payload bytes only)
     20    4   image_crc32
     24   32   image_sha256
     56    4   min_bootloader_version
     60    1   flags (bit 0 = signed)
     61    3   reserved (must be zero)

The detached signature covers `header[0..63] || payload[0..image_size-1]`.
"""
from __future__ import annotations

import hashlib
import io
import json
import struct
import time
import zlib
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Optional

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils as ec_utils
from elftools.elf.elffile import ELFFile

MAGIC = b"HRMS"
ELF_MAGIC = b"\x7fELF"
HEADER_SIZE = 64
SIGNATURE_SIZE = 64
HEADER_VERSION = 1
FLAG_SIGNED = 0x01

HEADER_STRUCT = "<4sHHIIII32sIB3s"   # = 64 bytes


@dataclass
class FirmwareHeader:
    magic: bytes
    header_version: int
    hw_type: int
    fw_version: int
    build_timestamp: int
    image_size: int
    image_crc32: int
    image_sha256: bytes
    min_bootloader_version: int
    flags: int

    @property
    def fw_version_str(self) -> str:
        major = (self.fw_version >> 24) & 0xFF
        minor = (self.fw_version >> 16) & 0xFF
        patch = self.fw_version & 0xFFFF
        return f"{major}.{minor}.{patch}"

    @property
    def signed(self) -> bool:
        return bool(self.flags & FLAG_SIGNED)

    def to_summary(self) -> dict:
        return {
            "hw_type": self.hw_type,
            "fw_version": self.fw_version_str,
            "image_size": self.image_size,
            "image_crc32": f"{self.image_crc32:08X}",
            "image_sha256": self.image_sha256.hex(),
            "build_timestamp": self.build_timestamp,
            "min_bootloader_version": self.min_bootloader_version,
            "signed": self.signed,
        }


def pack_fw_version(major: int, minor: int, patch: int) -> int:
    return ((major & 0xFF) << 24) | ((minor & 0xFF) << 16) | (patch & 0xFFFF)


def parse_fw_version(s: str) -> int:
    parts = s.split(".")
    if len(parts) != 3:
        raise ValueError(f"fw_version must be 'major.minor.patch', got {s!r}")
    return pack_fw_version(int(parts[0]), int(parts[1]), int(parts[2]))


def pack_header(h: FirmwareHeader) -> bytes:
    return struct.pack(
        HEADER_STRUCT,
        h.magic,
        h.header_version,
        h.hw_type,
        h.fw_version,
        h.build_timestamp,
        h.image_size,
        h.image_crc32,
        h.image_sha256,
        h.min_bootloader_version,
        h.flags,
        b"\x00\x00\x00",
    )


def unpack_header(data: bytes) -> FirmwareHeader:
    if len(data) < HEADER_SIZE:
        raise ValueError(f"need {HEADER_SIZE} bytes for header, got {len(data)}")
    fields = struct.unpack(HEADER_STRUCT, data[:HEADER_SIZE])
    h = FirmwareHeader(
        magic=fields[0],
        header_version=fields[1],
        hw_type=fields[2],
        fw_version=fields[3],
        build_timestamp=fields[4],
        image_size=fields[5],
        image_crc32=fields[6],
        image_sha256=fields[7],
        min_bootloader_version=fields[8],
        flags=fields[9],
    )
    if h.magic != MAGIC:
        raise ValueError(f"bad magic: {h.magic!r}")
    if h.header_version != HEADER_VERSION:
        raise ValueError(f"unsupported header version: {h.header_version}")
    return h


# ── ELF extraction ───────────────────────────────────────────────────────

def is_elf(data: bytes) -> bool:
    return data[:4] == ELF_MAGIC


def elf_to_flat_binary(data: bytes) -> bytes:
    """Extract the loadable (PT_LOAD) segments of an ELF file into a single
    flat binary, equivalent to `objcopy -O binary`. Segments are placed at
    offsets relative to the lowest load address, with any gaps between them
    zero-filled — this is the actual flash image; the ELF's own headers,
    section/symbol tables, and debug info are discarded.
    """
    elf = ELFFile(io.BytesIO(data))
    segments = [seg for seg in elf.iter_segments() if seg["p_type"] == "PT_LOAD" and seg["p_filesz"] > 0]
    if not segments:
        raise ValueError("ELF file has no loadable (PT_LOAD) segments")

    base = min(seg["p_paddr"] for seg in segments)
    end = max(seg["p_paddr"] + seg["p_filesz"] for seg in segments)
    flat = bytearray(end - base)
    for seg in segments:
        offset = seg["p_paddr"] - base
        flat[offset:offset + seg["p_filesz"]] = seg.data()
    return bytes(flat)


# ── Image construction ───────────────────────────────────────────────────

def build_image(
    payload: bytes,
    hw_type: int = 1,
    fw_version: str = "1.0.0",
    min_bl_version: int = 0,
    sign_key_path: Optional[Path] = None,
    build_timestamp: Optional[int] = None,
) -> bytes:
    """Pack header + payload + optional ECDSA-P256 signature into a single .bin."""
    timestamp = build_timestamp if build_timestamp is not None else int(time.time())
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    sha = hashlib.sha256(payload).digest()

    flags = 0
    if sign_key_path is not None:
        flags |= FLAG_SIGNED

    header = FirmwareHeader(
        magic=MAGIC,
        header_version=HEADER_VERSION,
        hw_type=hw_type,
        fw_version=parse_fw_version(fw_version),
        build_timestamp=timestamp,
        image_size=len(payload),
        image_crc32=crc,
        image_sha256=sha,
        min_bootloader_version=min_bl_version,
        flags=flags,
    )
    header_bytes = pack_header(header)
    image = header_bytes + payload

    if sign_key_path is not None:
        sig = sign_blob(image, sign_key_path)
        image += sig

    return image


def override_version(image: bytes, new_version: str) -> bytes:
    """Rewrite the fw_version field in an already-built image's header, keeping
    the payload byte-for-byte identical (CRC32/SHA-256 are payload-only, so they
    stay valid). Refuses signed images: the detached signature covers
    header[0..63] || payload, so patching the header would silently invalidate
    a signature check that (if ever enforced) is meant to guarantee the header
    came from the release key — there's no safe way to "override" a signed
    image's declared version without re-signing it.
    """
    header = unpack_header(image)
    if header.signed:
        raise ValueError("cannot override the version of a signed image — re-sign with the new version instead")
    new_header = replace(header, fw_version=parse_fw_version(new_version))
    header_bytes = pack_header(new_header)
    return header_bytes + image[HEADER_SIZE:]


def split_image(image: bytes) -> tuple[FirmwareHeader, bytes, Optional[bytes]]:
    header = unpack_header(image)
    end = HEADER_SIZE + header.image_size
    if len(image) < end:
        raise ValueError(f"image truncated: header.image_size={header.image_size}, got {len(image) - HEADER_SIZE} bytes after header")
    payload = image[HEADER_SIZE:end]
    sig: Optional[bytes] = None
    if header.signed:
        sig_end = end + SIGNATURE_SIZE
        if len(image) < sig_end:
            raise ValueError("signed image is missing signature trailer")
        sig = image[end:sig_end]
    return header, payload, sig


# ── Validation ───────────────────────────────────────────────────────────

def validate_payload(header: FirmwareHeader, payload: bytes) -> Optional[str]:
    """Returns None if payload matches header CRC + SHA-256; else error string."""
    if len(payload) != header.image_size:
        return f"size mismatch: header={header.image_size}, actual={len(payload)}"
    crc = zlib.crc32(payload) & 0xFFFFFFFF
    if crc != header.image_crc32:
        return f"crc32 mismatch: header=0x{header.image_crc32:08X}, actual=0x{crc:08X}"
    sha = hashlib.sha256(payload).digest()
    if sha != header.image_sha256:
        return f"sha256 mismatch: header={header.image_sha256.hex()[:16]}…, actual={sha.hex()[:16]}…"
    return None


# ── ECDSA signing ────────────────────────────────────────────────────────

def generate_keypair(out_dir: Path) -> tuple[Path, Path]:
    """Create an ECDSA-P256 keypair in out_dir if not already present.
    Returns (private_key_path, public_key_path)."""
    out_dir.mkdir(parents=True, exist_ok=True)
    priv_path = out_dir / "release.pem"
    pub_path = out_dir / "release.pub.pem"
    if priv_path.exists() and pub_path.exists():
        return priv_path, pub_path

    priv = ec.generate_private_key(ec.SECP256R1())
    priv_path.write_bytes(
        priv.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.PKCS8,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    pub_path.write_bytes(
        priv.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        )
    )
    return priv_path, pub_path


def load_private_key(path: Path) -> ec.EllipticCurvePrivateKey:
    key = serialization.load_pem_private_key(path.read_bytes(), password=None)
    if not isinstance(key, ec.EllipticCurvePrivateKey):
        raise ValueError("private key is not ECDSA")
    return key


def load_public_key(path: Path) -> ec.EllipticCurvePublicKey:
    key = serialization.load_pem_public_key(path.read_bytes())
    if not isinstance(key, ec.EllipticCurvePublicKey):
        raise ValueError("public key is not ECDSA")
    return key


def sign_blob(blob: bytes, priv_key_path: Path) -> bytes:
    """Returns raw r||s (32+32 = 64 bytes), matching what the bootloader expects."""
    priv = load_private_key(priv_key_path)
    der_sig = priv.sign(blob, ec.ECDSA(hashes.SHA256()))
    r, s = ec_utils.decode_dss_signature(der_sig)
    return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def verify_signature(blob: bytes, signature_raw: bytes, pub_key_path: Path) -> bool:
    """Verify raw r||s signature with the bootloader's public key."""
    if len(signature_raw) != SIGNATURE_SIZE:
        return False
    pub = load_public_key(pub_key_path)
    r = int.from_bytes(signature_raw[:32], "big")
    s = int.from_bytes(signature_raw[32:], "big")
    der_sig = ec_utils.encode_dss_signature(r, s)
    try:
        pub.verify(der_sig, blob, ec.ECDSA(hashes.SHA256()))
        return True
    except InvalidSignature:
        return False
