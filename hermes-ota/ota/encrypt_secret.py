"""Encrypt a secret for storage in .env — run:

    python -m ota.encrypt_secret "the-plaintext-value"

Prints an "enc:..." string to paste into .env as the value for
HERMES_JWT_SECRET, HERMES_SMTP_PASSWORD, HERMES_SMTP_USER, or
HERMES_UPDATE_MANIFEST_URL (config.py transparently decrypts all four
fields). This only keeps the value out of plain sight for someone
opening .env in a text editor — the decryption key ships inside this same
app, so it does not defend against someone extracting it from the packaged
exe itself (not achievable for a PyInstaller/Python build; see
OTA_MANUAL.md's security notes).
"""
from __future__ import annotations

import sys

from cryptography.fernet import Fernet

from .config import _ENC_PREFIX, _FERNET_KEY


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: python -m ota.encrypt_secret <plaintext-value>", file=sys.stderr)
        return 1
    token = Fernet(_FERNET_KEY).encrypt(sys.argv[1].encode()).decode()
    print(_ENC_PREFIX + token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
