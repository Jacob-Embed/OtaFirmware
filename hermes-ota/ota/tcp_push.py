"""Raw-TCP bulk-transport server — the alternative to the HTTP file server for
shipping firmware bytes to boards that can't/won't speak HTTP.

Wire format (deliberately simple so board firmware can implement it directly):
    client -> server:  "GET <filename>\n"                         (ASCII, newline-terminated)
    server -> client:  8-byte big-endian length prefix, then the raw image bytes
    server closes the connection once the transfer completes.

Mirrors BrokerManager's start/stop/state shape so the FastAPI layer can treat
the MQTT broker and this server the same way.
"""
from __future__ import annotations

import asyncio
import logging
import struct
from pathlib import Path
from typing import Callable, Optional

log = logging.getLogger("ota.tcp_push")

MAX_FILENAME_LEN = 256


class TcpPushServer:
    """Serves a single file per connection out of a resolver callback."""

    def __init__(self, host: str, port: int, resolve: Callable[[str], Optional[Path]]) -> None:
        self._host = host
        self._port = port
        self._resolve = resolve
        self._server: Optional[asyncio.base_events.Server] = None
        self._state = "stopped"
        self._error: Optional[str] = None

    @property
    def state(self) -> str:
        return self._state

    @property
    def error(self) -> Optional[str]:
        return self._error

    @property
    def port(self) -> int:
        return self._port

    async def start(self) -> None:
        if self._state == "running":
            return
        self._state = "starting"
        self._error = None
        try:
            self._server = await asyncio.start_server(self._handle_client, self._host, self._port)
            self._state = "running"
            log.info("TCP push server listening on %s:%d", self._host, self._port)
        except Exception as e:
            self._state = "error"
            self._error = str(e)
            raise

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None
        self._state = "stopped"

    async def _handle_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        peer = writer.get_extra_info("peername")
        try:
            line = await asyncio.wait_for(reader.readline(), timeout=10.0)
            request = line.decode("ascii", errors="replace").strip()
            if not request.startswith("GET "):
                log.warning("tcp_push: bad request from %s: %r", peer, request[:64])
                return
            filename = request[4:].strip()[:MAX_FILENAME_LEN]
            path = self._resolve(filename)
            if path is None or not path.exists():
                log.warning("tcp_push: unknown file %r requested by %s", filename, peer)
                writer.write(struct.pack(">Q", 0))
                await writer.drain()
                return

            data = path.read_bytes()
            writer.write(struct.pack(">Q", len(data)))
            writer.write(data)
            await writer.drain()
            log.info("tcp_push: sent %s (%d bytes) to %s", filename, len(data), peer)
        except asyncio.TimeoutError:
            log.warning("tcp_push: client %s timed out sending request", peer)
        except Exception:
            log.exception("tcp_push: error serving %s", peer)
        finally:
            writer.close()
