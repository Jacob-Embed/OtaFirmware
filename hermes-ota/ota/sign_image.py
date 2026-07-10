"""CLI: build a Hermes firmware image (optionally signed) from a payload blob.

Usage:
    python -m ota.sign_image --out fixtures/test.bin
        # generates a 16 KB random payload, signs with ota/keys/release.pem
    python -m ota.sign_image --payload my_app.bin --out fixtures/my_app.bin --version 1.2.3
    python -m ota.sign_image --payload my_app.elf --out fixtures/my_app.bin --version 1.2.3
        # .elf is detected automatically — the loadable (PT_LOAD) segments are
        # extracted into a flat binary before wrapping/signing, same result as
        # `objcopy -O binary my_app.elf my_app.bin` would give you.
    python -m ota.sign_image --out fixtures/unsigned.bin --no-sign
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from .image import build_image, elf_to_flat_binary, generate_keypair, is_elf, split_image, validate_payload, verify_signature


def main() -> int:
    p = argparse.ArgumentParser(description="Build a Hermes firmware image")
    p.add_argument("--out", required=True, help="Output .bin path")
    p.add_argument("--payload", help="Existing payload binary to wrap (else generates random)")
    p.add_argument("--size", type=int, default=16 * 1024, help="Random payload size when --payload omitted")
    p.add_argument("--hw", type=lambda x: int(x, 0), default=1, help="hw_type (default 1)")
    p.add_argument("--version", default="1.0.0", help="fw_version major.minor.patch")
    p.add_argument("--key-dir", default="ota/keys", help="Directory holding release.pem / release.pub.pem")
    p.add_argument("--no-sign", action="store_true", help="Build an unsigned (dev) image")
    args = p.parse_args()

    if args.payload:
        raw = Path(args.payload).read_bytes()
        if is_elf(raw):
            payload = elf_to_flat_binary(raw)
            print(f"extracted {len(payload)} flat bytes from ELF load segments ({args.payload})")
        else:
            payload = raw
    else:
        payload = os.urandom(args.size)

    key_dir = Path(args.key_dir)
    key_path = None
    pub_path = None
    if not args.no_sign:
        key_path, pub_path = generate_keypair(key_dir)

    image = build_image(
        payload=payload,
        hw_type=args.hw,
        fw_version=args.version,
        sign_key_path=key_path,
    )

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(image)

    # Roundtrip self-check
    header, parsed_payload, sig = split_image(image)
    err = validate_payload(header, parsed_payload)
    if err:
        print(f"FAIL self-check: {err}", file=sys.stderr)
        return 2
    if header.signed:
        if not pub_path:
            print("FAIL: signed image but no pub key path", file=sys.stderr)
            return 2
        ok = verify_signature(image[: 64 + header.image_size], sig or b"", pub_path)
        if not ok:
            print("FAIL self-check: signature verify", file=sys.stderr)
            return 2

    print(f"wrote {out} — {len(image)} bytes")
    print(f"  hw_type:  0x{header.hw_type:04x}")
    print(f"  version:  {header.fw_version_str}")
    print(f"  size:     {header.image_size} payload bytes")
    print(f"  crc32:    0x{header.image_crc32:08X}")
    print(f"  sha256:   {header.image_sha256.hex()}")
    print(f"  signed:   {header.signed}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
