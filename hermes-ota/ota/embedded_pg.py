"""Manage a bundled, portable PostgreSQL instance for the packaged build.

Only kicks in when a `pgsql/` folder (portable Postgres binaries — no
installer, just extracted zip) sits next to the running .exe AND the user
hasn't explicitly pointed `.env` at their own database. Lets the packaged
app be genuinely zero-setup: no separate PostgreSQL install required on the
target machine. If neither condition holds, callers get None/False back and
everything behaves exactly as it did before (external Postgres required).
"""
from __future__ import annotations

import socket
import subprocess
import sys
from pathlib import Path
from typing import Optional

PG_PORT = 5433  # dedicated port, distinct from the standard 5432 so this
                # never collides with a real system-wide Postgres install
PG_SUPERUSER = "postgres"
PG_DBNAME = "embed_io_monitoring"

# Without this, every initdb/pg_ctl/psql subprocess pops up its own visible
# console window — harmless on a console=True build (it's just another
# window next to the one already there), but glaringly out of place now that
# the packaged exe itself runs windowed (no console of its own): Windows
# creates a brand-new console for a console-subsystem child process whenever
# its parent doesn't have one to attach it to.
_NO_WINDOW_KWARGS = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}


def _app_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def find_bundled_pg_bin() -> Optional[Path]:
    candidate = _app_root() / "pgsql" / "bin"
    exe_suffix = ".exe" if sys.platform == "win32" else ""
    if (candidate / f"postgres{exe_suffix}").is_file():
        return candidate
    return None


def user_configured_own_database() -> bool:
    """True if .env next to the exe explicitly sets HERMES_DATABASE_URL —
    in that case the user has deliberately pointed at their own Postgres
    (local or shared), and the bundled one should stay out of the way."""
    env_file = _app_root() / ".env"
    if not env_file.is_file():
        return False
    for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if stripped.startswith("HERMES_DATABASE_URL") and not stripped.startswith("#"):
            return True
    return False


def _port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


def ensure_embedded_postgres(pg_bin: Path) -> str:
    """Init (first run only) + start the bundled Postgres if not already
    running. Returns the libpq URL the app should connect to."""
    app_root = _app_root()
    data_dir = app_root / "pgdata"
    log_dir = app_root / "data" / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "postgres.log"

    exe_suffix = ".exe" if sys.platform == "win32" else ""
    initdb = pg_bin / f"initdb{exe_suffix}"
    pg_ctl = pg_bin / f"pg_ctl{exe_suffix}"
    psql = pg_bin / f"psql{exe_suffix}"

    url = f"postgresql://{PG_SUPERUSER}@127.0.0.1:{PG_PORT}/{PG_DBNAME}"

    if _port_in_use("127.0.0.1", PG_PORT):
        # Already running — e.g. a previous launch of this app left it up,
        # or pg_ctl start below already succeeded once this session.
        return url

    if not (data_dir / "PG_VERSION").exists():
        data_dir.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [str(initdb), "-D", str(data_dir), "-U", PG_SUPERUSER, "-A", "trust", "--locale=C", "-E", "UTF8"],
            check=True, capture_output=True, text=True, **_NO_WINDOW_KWARGS,
        )
        # Loopback-only + trust auth: this instance is never reachable off
        # 127.0.0.1 (listen_addresses below), so a password buys nothing
        # here but setup complexity for a single-machine embedded database.
        with (data_dir / "postgresql.conf").open("a", encoding="utf-8") as f:
            f.write(f"\nlisten_addresses = '127.0.0.1'\nport = {PG_PORT}\n")

    # NOT capture_output=True here: pg_ctl start spawns postgres.exe as a
    # long-lived detached server that (on Windows) inherits pg_ctl's stdout/
    # stderr pipe handles. Since postgres.exe never exits, the pipe's write
    # end never closes, so subprocess.run()'s communicate() blocks forever
    # waiting for EOF that never comes — a silent, CPU-idle hang with no
    # error. pg_ctl already writes everything to log_file via -l, so nothing
    # is lost by sending its own stdout/stderr to DEVNULL instead of a pipe.
    # -t 120, not the previous 30: a slower machine (older hardware, an
    # antivirus scanning every new file in real time, less RAM, an HDD
    # instead of an SSD) can genuinely take longer than 30s for Postgres's
    # FIRST-time database creation specifically (far more disk I/O than a
    # normal warm restart) - 30s was tight enough to produce an intermittent,
    # otherwise-unexplained "Database not reachable" popup on a slower
    # laptop that a dev machine with a fast SSD never reproduces. There is
    # no retry if this window is missed, so it needs to be generous rather
    # than tight - same reasoning as the heartbeat-timeout fix elsewhere in
    # this app (ota/main.py's _HEARTBEAT_TIMEOUT_S).
    subprocess.run(
        [str(pg_ctl), "-D", str(data_dir), "-l", str(log_file), "-w", "-t", "120", "start"],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **_NO_WINDOW_KWARGS,
    )

    # Create the target database itself on first run (initdb only creates
    # the default 'postgres' maintenance database).
    subprocess.run(
        [str(psql), "-h", "127.0.0.1", "-p", str(PG_PORT), "-U", PG_SUPERUSER, "-d", "postgres",
         "-tc", f"SELECT 1 FROM pg_database WHERE datname = '{PG_DBNAME}'"],
        capture_output=True, text=True, **_NO_WINDOW_KWARGS,
    )
    check = subprocess.run(
        [str(psql), "-h", "127.0.0.1", "-p", str(PG_PORT), "-U", PG_SUPERUSER, "-d", "postgres",
         "-tAc", f"SELECT 1 FROM pg_database WHERE datname = '{PG_DBNAME}'"],
        capture_output=True, text=True, **_NO_WINDOW_KWARGS,
    )
    if check.stdout.strip() != "1":
        subprocess.run(
            [str(psql), "-h", "127.0.0.1", "-p", str(PG_PORT), "-U", PG_SUPERUSER, "-d", "postgres",
             "-c", f"CREATE DATABASE {PG_DBNAME}"],
            check=True, capture_output=True, text=True, **_NO_WINDOW_KWARGS,
        )

    return url


def stop_embedded_postgres(pg_bin: Path) -> None:
    data_dir = _app_root() / "pgdata"
    exe_suffix = ".exe" if sys.platform == "win32" else ""
    pg_ctl = pg_bin / f"pg_ctl{exe_suffix}"
    if data_dir.exists():
        try:
            subprocess.run([str(pg_ctl), "-D", str(data_dir), "-m", "fast", "stop"],
                            capture_output=True, timeout=15, **_NO_WINDOW_KWARGS)
        except Exception:
            pass
