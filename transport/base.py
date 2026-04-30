"""Transport ABC.

Every concrete transport (Ethernet, CAN) implements:
  * connect()
  * send_command(cmd, payload, flags=0, param=0) -> dict response
  * send_data_chunk(seq, chunk) -> bool
  * disconnect()

`chunk_size` is the maximum firmware-byte payload the transport accepts in
one `send_data_chunk` call.  The controller uses it to slice the binary.
"""

from abc import ABC, abstractmethod


class TransportError(Exception):
    """Generic transport-level failure (timeout, framing, link down)."""


class OtaTransport(ABC):
    chunk_size: int = 1024  # default; overridden by subclass

    @abstractmethod
    def connect(self) -> None: ...

    @abstractmethod
    def disconnect(self) -> None: ...

    @abstractmethod
    def send_command(self, cmd: int, payload: bytes = b"",
                     flags: int = 0, param: int = 0) -> dict: ...

    @abstractmethod
    def send_data_chunk(self, seq: int, chunk: bytes) -> bool: ...

    # ---- shared context (set by controller before transfer) -----------
    def set_context(self, total_size: int, img_crc32: int, fw_version: int):
        self._total_size = total_size
        self._img_crc32 = img_crc32
        self._fw_version = fw_version
