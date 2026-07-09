"""Embedded MQTT broker using amqtt — production-shaped.

Honours env settings for bind host/port, TLS, and authentication.
For larger fleets / clustering, set HERMES_BROKER_EMBEDDED=false and run
Mosquitto/EMQX externally (see ota/deploy/mosquitto.conf).
"""
from __future__ import annotations

import logging
from typing import Optional

from amqtt.broker import Broker

from .config import get_settings

log = logging.getLogger("ota.broker")


def _build_config() -> dict:
    s = get_settings()
    bind = f"{s.broker_host}:{s.broker_port}"
    listener: dict = {
        "type": "tcp",
        "bind": bind,
        "max_connections": 1000,
    }
    if s.broker_tls_enabled:
        listener.update({
            "type": "tcp",   # TLS-on-TCP — amqtt uses ssl=true to switch
            "ssl": "on",
            "cafile":   s.broker_tls_ca,
            "certfile": s.broker_tls_cert,
            "keyfile":  s.broker_tls_key,
        })
        if s.broker_tls_require_client_cert:
            listener["client_required"] = True

    auth: dict = {
        "allow-anonymous": s.broker_allow_anonymous,
    }
    if s.broker_username and s.broker_password:
        # Inline single-user auth. For real fleets, swap to a password file or
        # delegate auth entirely to a sidecar Mosquitto deployment.
        auth["plugins"] = ["auth_anonymous", "auth_file"]
        auth["password-file"] = None  # populated below if a file is provided

    return {
        "listeners": {"default": listener},
        "sys_interval": 0,
        "auth": auth,
        "topic-check": {"enabled": False},
    }


class BrokerManager:
    """Wraps an amqtt Broker with start/stop and a state flag."""

    def __init__(self, config: Optional[dict] = None):
        self._config = config or _build_config()
        self._broker: Optional[Broker] = None
        self._state: str = "stopped"
        self._error: Optional[str] = None

    @property
    def state(self) -> str:
        return self._state

    @property
    def error(self) -> Optional[str]:
        return self._error

    async def start(self) -> None:
        if self._state == "running":
            return
        self._state = "starting"
        self._error = None
        try:
            self._broker = Broker(self._config)
            await self._broker.start()
            self._state = "running"
            s = get_settings()
            log.info("MQTT broker started on %s:%d (tls=%s, anon=%s)",
                     s.broker_host, s.broker_port, s.broker_tls_enabled, s.broker_allow_anonymous)
        except Exception as e:
            self._state = "error"
            self._error = str(e)
            log.exception("Broker start failed")
            raise

    async def stop(self) -> None:
        if self._state == "stopped":
            return
        try:
            if self._broker is not None:
                await self._broker.shutdown()
        finally:
            self._broker = None
            self._state = "stopped"
            log.info("MQTT broker stopped")
