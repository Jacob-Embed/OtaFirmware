"""OTA protocol command codes and frame helpers.

Implements the wire format from Appendix B of the OTA specification:

    Ethernet header (32 bytes, little-endian):
        magic(4)=0x4F544155, cmd(1), version(1)=1, reserved(2),
        payload_len(4), seq_num(4), total_size(4), img_crc32(4),
        fw_version(4), frame_crc(4)  -- frame_crc covers header(28) + payload

    CAN control frame (ID 0x7E0 TX / 0x7E1 RX, 8 bytes):
        byte0=cmd, bytes1-2=seq (little), byte3=flags, bytes4-7=param

    CAN data frame (ID 0x7E2):
        bytes0-1=chunk_index, bytes2-3=payload_len, bytes4..=firmware data
"""

import struct
import zlib

# ---- Command codes -------------------------------------------------------
CMD_HELLO         = 0x01
CMD_HELLO_ACK     = 0x02
CMD_START         = 0x03
CMD_START_ACK     = 0x04
CMD_DATA          = 0x05
CMD_DATA_ACK      = 0x06
CMD_COMPLETE      = 0x07
CMD_COMPLETE_ACK  = 0x08
CMD_ABORT         = 0x09
CMD_ABORT_ACK     = 0x0A
CMD_STATUS_REQ    = 0x0B
CMD_STATUS_RESP   = 0x0C

CMD_NAMES = {
    CMD_HELLO:        "HELLO",
    CMD_HELLO_ACK:    "HELLO_ACK",
    CMD_START:        "START",
    CMD_START_ACK:    "START_ACK",
    CMD_DATA:         "DATA",
    CMD_DATA_ACK:     "DATA_ACK",
    CMD_COMPLETE:     "COMPLETE",
    CMD_COMPLETE_ACK: "COMPLETE_ACK",
    CMD_ABORT:        "ABORT",
    CMD_ABORT_ACK:    "ABORT_ACK",
    CMD_STATUS_REQ:   "STATUS_REQ",
    CMD_STATUS_RESP:  "STATUS_RESP",
}

# ---- Ethernet frame ------------------------------------------------------
OTA_MAGIC = 0x4F544155
ETH_HEADER_FMT_NOCRC = "<IBBHIIIII"  # 28 bytes
ETH_HEADER_SIZE = 32

# ---- Flags (in OTA_CMD_START flags field) --------------------------------
FLAG_FORCE_DOWNGRADE = 0x02  # bit 1


def encode_version(v: str) -> int:
    """Encode 'major.minor.patch' into a 32-bit integer.

    Layout: 0x00MMNNPP where MM=major, NN=minor, PP=patch (all 8-bit)."""
    if not v or v == "unknown":
        return 0
    try:
        parts = [int(p) for p in v.split(".")[:3]]
        while len(parts) < 3:
            parts.append(0)
        major, minor, patch = parts
        return ((major & 0xFF) << 16) | ((minor & 0xFF) << 8) | (patch & 0xFF)
    except ValueError:
        return 0


def decode_version(v: int) -> str:
    return f"{(v >> 16) & 0xFF}.{(v >> 8) & 0xFF}.{v & 0xFF}"


def build_eth_frame(cmd: int, seq_num: int, total_size: int, img_crc32: int,
                    fw_version: int, payload: bytes = b"") -> bytes:
    payload_len = len(payload)
    header_no_crc = struct.pack(
        ETH_HEADER_FMT_NOCRC,
        OTA_MAGIC, cmd, 1, 0,
        payload_len, seq_num, total_size, img_crc32, fw_version,
    )
    frame_crc = zlib.crc32(header_no_crc + payload) & 0xFFFFFFFF
    return header_no_crc + struct.pack("<I", frame_crc) + payload


def parse_eth_header(buf: bytes):
    if len(buf) < ETH_HEADER_SIZE:
        raise ValueError("Header too short")
    magic, cmd, ver, _resv, payload_len, seq, total, img_crc, fw_ver = \
        struct.unpack(ETH_HEADER_FMT_NOCRC, buf[:28])
    frame_crc = struct.unpack("<I", buf[28:32])[0]
    if magic != OTA_MAGIC:
        raise ValueError(f"Bad magic 0x{magic:08X}")
    return {
        "cmd": cmd, "version": ver,
        "payload_len": payload_len, "seq_num": seq,
        "total_size": total, "img_crc32": img_crc,
        "fw_version": fw_ver, "frame_crc": frame_crc,
    }


# ---- CAN frame helpers ---------------------------------------------------
CAN_ID_CTRL_TX = 0x7E0
CAN_ID_CTRL_RX = 0x7E1
CAN_ID_DATA    = 0x7E2

CAN_CTRL_LEN = 8
CAN_DATA_HDR = 4  # chunk_index(2) + payload_len(2)

CAN_CLASSIC_PAYLOAD = 4   # 8 - 4 header bytes
FDCAN_PAYLOAD       = 60  # 64 - 4 header bytes


def build_can_ctrl(cmd: int, seq: int, flags: int = 0, param: int = 0) -> bytes:
    return struct.pack("<BHB I", cmd, seq & 0xFFFF, flags & 0xFF, param & 0xFFFFFFFF)


def parse_can_ctrl(data: bytes):
    if len(data) < CAN_CTRL_LEN:
        # pad with zeros
        data = data + b"\x00" * (CAN_CTRL_LEN - len(data))
    cmd, seq, flags, param = struct.unpack("<BHB I", data[:8])
    return {"cmd": cmd, "seq": seq, "flags": flags, "param": param}


def build_can_data(chunk_index: int, payload: bytes, frame_size: int) -> bytes:
    """frame_size must be 8 (CAN 2.0B) or 64 (FDCAN)."""
    max_payload = frame_size - CAN_DATA_HDR
    if len(payload) > max_payload:
        raise ValueError(f"Payload {len(payload)} exceeds frame capacity {max_payload}")
    hdr = struct.pack("<HH", chunk_index & 0xFFFF, len(payload))
    body = hdr + payload
    # Pad to exact frame size so the bus driver picks the correct DLC.
    if len(body) < frame_size:
        body = body + b"\x00" * (frame_size - len(body))
    return body
