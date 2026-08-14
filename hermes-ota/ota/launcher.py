"""Entrypoint for the packaged build (Windows .exe / Linux .deb).

Unlike `python -m ota.main` (dev mode — assumes you already ran
`python -m ota.init_db` yourself), this is meant for a one-click, first-run
experience: create the database if it's missing, apply the schema, start the
server, and open the browser automatically.

Run: python -m ota.launcher
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path


def _redirect_stdio_if_windowed() -> None:
    """In a PyInstaller windowed build (console=False, no terminal window),
    sys.stdout/stderr are None — any print() call (ours, or one buried in a
    dependency) would crash with AttributeError the instant it runs. Route
    both to a log file next to the exe instead, so removing the console
    window doesn't also silently break every print(). Must run before
    anything else in this module prints or imports something that does —
    hence no dependency on .config here, which itself may log at import time.
    """
    if sys.stdout is not None and sys.stderr is not None:
        return
    base = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent.parent
    out_dir = base / "data" / "logs"
    out_dir.mkdir(parents=True, exist_ok=True)
    log_file = open(out_dir / "console.log", "a", buffering=1, encoding="utf-8", errors="replace")
    sys.stdout = log_file
    sys.stderr = log_file


_redirect_stdio_if_windowed()

from .config import get_settings

# Chrome/Edge "app mode" opens the page in a chromeless window (no tabs, no
# address bar) — looks like a native desktop app without needing a Tauri/
# Electron rebuild. Falls back to a normal browser tab if neither is found.
_APP_MODE_CANDIDATES = [
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge",
]


def _find_app_mode_browser() -> str | None:
    for candidate in _APP_MODE_CANDIDATES:
        if os.path.isabs(candidate):
            if os.path.isfile(candidate):
                return candidate
        else:
            found = shutil.which(candidate)
            if found:
                return found
    return None


def _report_fatal(title: str, message: str) -> None:
    print(f"\n{title}\n{'-' * len(title)}\n{message}\n", file=sys.stderr)
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.user32.MessageBoxW(0, message, title, 0x10)  # MB_ICONERROR
        except Exception:
            pass


def _ensure_database() -> bool:
    """Create the target DB + apply schema if missing. Returns False on failure."""
    from . import init_db as init_db_module
    settings = get_settings()
    try:
        server_url, target_db = init_db_module._split(settings.database_url)
        init_db_module._ensure_database(server_url, target_db)
        init_db_module._apply_schema(settings.database_url)
        return True
    except Exception as e:  # noqa: BLE001 — this is the top-level, must not crash silently
        _report_fatal(
            "Embed I/O Monitoring — Database not reachable",
            "Could not connect to PostgreSQL.\n\n"
            f"{e}\n\n"
            "Install PostgreSQL (postgresql.org/download) and make sure it's "
            "running, then place a .env file next to this program with "
            "HERMES_DATABASE_URL set — or use the default "
            "postgresql://postgres:postgres@127.0.0.1:5432/embed_io_monitoring.",
        )
        return False


def _open_browser_later(url: str) -> None:
    def _run() -> None:
        time.sleep(1.5)
        browser = _find_app_mode_browser()
        if browser:
            try:
                subprocess.Popen([browser, f"--app={url}", "--window-size=1400,900"])
                return
            except Exception:
                pass  # fall through to a normal tab below
        try:
            webbrowser.open(url)
        except Exception:
            pass
    threading.Thread(target=_run, daemon=True).start()


def _start_bundled_postgres_if_present():
    """If a portable pgsql/ folder ships next to this program and the user
    hasn't pointed .env at their own database, init (first run) + start it
    and point HERMES_DATABASE_URL at it — must run before get_settings() is
    called anywhere, so the override actually takes effect. Returns the
    pg_bin path (for stopping it later) or None if bundled Postgres wasn't
    used, since the caller — not atexit — is now responsible for stopping it
    (see main() below)."""
    from . import embedded_pg
    pg_bin = embedded_pg.find_bundled_pg_bin()
    if pg_bin is None or embedded_pg.user_configured_own_database():
        return None
    try:
        print("Starting bundled PostgreSQL...")
        url = embedded_pg.ensure_embedded_postgres(pg_bin)
        os.environ["HERMES_DATABASE_URL"] = url
        print(f"Bundled PostgreSQL ready on 127.0.0.1:{embedded_pg.PG_PORT}")
        return pg_bin
    except Exception as e:  # noqa: BLE001 — don't block startup; _ensure_database() below reports clearly either way
        print(f"Bundled PostgreSQL failed to start: {e}", file=sys.stderr)
        return None


def main() -> int:
    pg_bin = _start_bundled_postgres_if_present()

    if not _ensure_database():
        return 1

    settings = get_settings()
    url = f"http://127.0.0.1:{settings.api_port}"
    print(f"Embed I/O Monitoring starting — opening {url}")
    _open_browser_later(url)

    if pg_bin is not None:
        from . import embedded_pg
        from . import main as app_module
        # main.py's shutdown path is a hard os._exit() (see its comment) —
        # atexit never runs, so it needs this callback to stop the bundled
        # Postgres child process itself on the way out instead of orphaning it.
        app_module.set_shutdown_callback(lambda: embedded_pg.stop_embedded_postgres(pg_bin))

    import uvicorn
    # Default ws_ping_timeout (20s) is tight enough that a single missed
    # pong — a brief hiccup, not a real disconnect — kills the WebSocket
    # outright, which is exactly what dropped a live CAN-FD session with a
    # "keepalive ping timeout" error and no other cause. Long-lived bridge
    # connections (the CAN bus WS, the events WS) need real tolerance here.
    uvicorn.run(
        "ota.main:app", host="0.0.0.0", port=settings.api_port, log_level="info",
        ws_ping_interval=60, ws_ping_timeout=60,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
