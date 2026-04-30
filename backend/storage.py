"""Tiny thread-safe JSON store used for persistent app data.

Files live alongside the project in ``./data/`` so they survive restarts
but are easy to inspect / reset by hand.
"""

import json
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)


class JsonStore:
    def __init__(self, path: Path, default: Any):
        self.path = path
        self.default = default
        self._lock = threading.Lock()

    def load(self) -> Any:
        with self._lock:
            if not self.path.exists():
                return _clone(self.default)
            try:
                return json.loads(self.path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                return _clone(self.default)

    def save(self, data: Any) -> None:
        with self._lock:
            tmp = self.path.with_suffix(self.path.suffix + ".tmp")
            tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
            tmp.replace(self.path)


def _clone(x):
    return json.loads(json.dumps(x))


# ---- Default settings ----------------------------------------------------
DEFAULT_SETTINGS = {
    "default_eth_host": "192.168.2.10",
    "default_eth_port": 5001,
    "default_can_bitrate": 500000,
    "default_can_fd": False,
    "default_allow_any_flash": False,
    "history_retention": 200,
    "theme": "dark",
}


devices_store  = JsonStore(DATA_DIR / "devices.json",  [])
history_store  = JsonStore(DATA_DIR / "history.json",  [])
settings_store = JsonStore(DATA_DIR / "settings.json", DEFAULT_SETTINGS)


# ---- Convenience helpers -------------------------------------------------
def list_devices():
    return devices_store.load()


def save_device(payload: dict) -> dict:
    items = devices_store.load()
    if not payload.get("id"):
        payload["id"] = str(uuid.uuid4())
        payload["created_at"] = datetime.now().isoformat(timespec="seconds")
        items.append(payload)
    else:
        for i, it in enumerate(items):
            if it.get("id") == payload["id"]:
                items[i] = {**it, **payload}
                break
        else:
            items.append(payload)
    devices_store.save(items)
    return payload


def delete_device(device_id: str) -> bool:
    items = devices_store.load()
    new = [it for it in items if it.get("id") != device_id]
    if len(new) == len(items):
        return False
    devices_store.save(new)
    return True


def list_history():
    return history_store.load()


def append_history(entry: dict) -> dict:
    entry = {**entry, "id": str(uuid.uuid4())}
    items = history_store.load()
    items.append(entry)
    settings = settings_store.load()
    keep = int(settings.get("history_retention", 200))
    if len(items) > keep:
        items = items[-keep:]
    history_store.save(items)
    return entry


def clear_history() -> None:
    history_store.save([])


def get_settings() -> dict:
    s = settings_store.load()
    # Backfill any new keys that have been added since the file was written.
    return {**DEFAULT_SETTINGS, **s}


def update_settings(patch: dict) -> dict:
    s = get_settings()
    s.update({k: v for k, v in patch.items() if k in DEFAULT_SETTINGS})
    settings_store.save(s)
    return s
