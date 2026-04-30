"""CRC-32 helper used for both image integrity and frame CRC."""

import zlib


def crc32(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF
