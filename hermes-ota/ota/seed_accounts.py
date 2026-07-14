"""Seed the three role-based operator accounts (Engineer/Technician/Operator).

Idempotent — safe to re-run; skips any username that already exists.

    python -m ota.seed_accounts
"""
from __future__ import annotations

from . import db
from .auth import hash_password

ACCOUNTS = [
    ("engineer", "Embed@123", "Engineer"),
    ("technician", "Embed@123", "Technician"),
    ("operator", "Embed@123", "Operator"),
]


def main() -> int:
    db.init()
    for username, password, role in ACCOUNTS:
        if db.get_user_by_username(username) is not None:
            print(f"skip: '{username}' already exists")
            continue
        db.create_user(username, hash_password(password), role)
        print(f"created: '{username}' (role={role})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
