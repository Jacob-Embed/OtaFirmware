"""OTA Host Tool entry point.

Run with::

    python main.py                  # serve on http://127.0.0.1:8000
    python main.py --port 9000      # custom port
    python main.py --host 0.0.0.0   # listen on all interfaces

The React frontend can either be:
  * built into ``frontend/dist`` and served by this same server, or
  * run separately with ``npm run dev`` from ``./frontend`` (port 5173)
    -- the dev server proxies the API and WebSocket back here.
"""

import argparse
import logging
import sys

import uvicorn

from backend.server import create_app


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="OTA Host Tool backend")
    p.add_argument("--host", default="127.0.0.1", help="Bind host (default 127.0.0.1)")
    p.add_argument("--port", type=int, default=8000, help="Bind port (default 8000)")
    p.add_argument("--reload", action="store_true",
                   help="Enable auto-reload (development only)")
    p.add_argument("--log-level", default="info",
                   choices=["critical", "error", "warning", "info", "debug"])
    return p.parse_args()


def main() -> int:
    args = parse_args()
    logging.basicConfig(
        level=args.log_level.upper(),
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    app = create_app()
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level=args.log_level,
        reload=args.reload,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
