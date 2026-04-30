"""TCP transport for the OTA host tool.

Wire format is the 32-byte little-endian header from `protocol.commands`,
followed by an optional payload.  Behaviour:
  * 5 second socket timeout
  * Stop-and-wait ACK (one outstanding command at a time)
  * Up to 3 retries on data chunks
"""

import socket
import logging

from .base import OtaTransport, TransportError
from protocol.commands import (
    build_eth_frame, parse_eth_header, ETH_HEADER_SIZE,
    CMD_DATA, CMD_DATA_ACK,
)

log = logging.getLogger(__name__)


class EthernetTransport(OtaTransport):
    chunk_size = 1024

    def __init__(self, host: str = "192.168.2.10", port: int = 5001,
                 timeout: float = 5.0):
        self.host = host
        self.port = port
        self.timeout = timeout
        self.sock: socket.socket | None = None
        self._total_size = 0
        self._img_crc32 = 0
        self._fw_version = 0

    # -- lifecycle -------------------------------------------------------
    def connect(self) -> None:
        try:
            self.sock = socket.create_connection(
                (self.host, self.port), timeout=self.timeout
            )
            self.sock.settimeout(self.timeout)
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except OSError as exc:
            raise TransportError(
                f"Could not connect to {self.host}:{self.port} -- {exc}"
            ) from exc

    def disconnect(self) -> None:
        if self.sock is not None:
            try:
                self.sock.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            try:
                self.sock.close()
            except OSError:
                pass
            self.sock = None

    # -- protocol --------------------------------------------------------
    def send_command(self, cmd: int, payload: bytes = b"",
                     flags: int = 0, param: int = 0) -> dict:
        # `flags` and `param` are CAN-only fields; for Ethernet the START
        # frame carries them through the payload (first 5 bytes).
        if flags or param:
            payload = bytes([flags & 0xFF]) + param.to_bytes(4, "little") + payload
        frame = build_eth_frame(cmd, 0, self._total_size,
                                self._img_crc32, self._fw_version, payload)
        self._send_all(frame)
        return self._recv_response()

    def send_data_chunk(self, seq: int, chunk: bytes) -> bool:
        last_err: Exception | None = None
        for attempt in range(3):
            try:
                frame = build_eth_frame(CMD_DATA, seq, self._total_size,
                                        self._img_crc32, self._fw_version, chunk)
                self._send_all(frame)
                resp = self._recv_response()
                if resp["cmd"] == CMD_DATA_ACK and resp["seq_num"] == seq:
                    return True
                last_err = TransportError(
                    f"Unexpected ACK cmd=0x{resp['cmd']:02X} seq={resp['seq_num']}"
                )
            except (socket.timeout, OSError, TransportError) as exc:
                last_err = exc
                log.warning("DATA seq=%d retry %d (%s)", seq, attempt + 1, exc)
        raise TransportError(
            f"DATA seq={seq} failed after 3 retries: {last_err}"
        )

    # -- I/O helpers -----------------------------------------------------
    def _send_all(self, data: bytes):
        if self.sock is None:
            raise TransportError("Not connected")
        try:
            self.sock.sendall(data)
        except OSError as exc:
            raise TransportError(f"Send failed: {exc}") from exc

    def _recv_response(self) -> dict:
        header = self._recv_exact(ETH_HEADER_SIZE)
        info = parse_eth_header(header)
        payload = b""
        if info["payload_len"]:
            payload = self._recv_exact(info["payload_len"])
        info["payload"] = payload
        return info

    def _recv_exact(self, n: int) -> bytes:
        if self.sock is None:
            raise TransportError("Not connected")
        buf = bytearray()
        while len(buf) < n:
            try:
                chunk = self.sock.recv(n - len(buf))
            except socket.timeout as exc:
                raise TransportError(f"Timeout waiting for {n} bytes") from exc
            except OSError as exc:
                raise TransportError(f"Recv failed: {exc}") from exc
            if not chunk:
                raise TransportError("Connection closed by peer")
            buf.extend(chunk)
        return bytes(buf)
