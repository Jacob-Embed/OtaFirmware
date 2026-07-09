"""Subscribe to the MQTT broker and print decoded Hermes protobuf traffic.

Use this to debug the wire — replaces the convenience of `mosquitto_sub`
which can no longer just `cat` the payloads now that they are binary protobuf.

    python -m ota.dump                        # subscribe to everything
    python -m ota.dump --topic 'hermes/board-001/#'
    python -m ota.dump --raw                  # include raw bytes hex dump
"""
from __future__ import annotations

import argparse
import sys
import time
from typing import Optional

import paho.mqtt.client as mqtt
from google.protobuf import text_format
from google.protobuf.message import DecodeError, Message

from .config import get_settings
from .proto import hermes_pb2 as pb


def _decode(topic: str, payload: bytes) -> tuple[str, Optional[Message]]:
    """Pick the right protobuf type for this topic and parse it."""
    parts = topic.split("/")
    if len(parts) < 3 or parts[0] != "hermes":
        return ("unknown", None)
    leaf = parts[-1]
    try:
        if leaf == "announce":
            m = pb.Announce(); m.ParseFromString(payload); return ("Announce", m)
        if len(parts) >= 4 and parts[2] == "can" and parts[3] in ("rx", "tx"):
            m = pb.CanFrame(); m.ParseFromString(payload); return ("CanFrame", m)
        if len(parts) >= 4 and parts[2] == "ota" and parts[3] == "cmd":
            m = pb.OtaCmd(); m.ParseFromString(payload); return ("OtaCmd", m)
        if len(parts) >= 4 and parts[2] == "ota" and parts[3] == "status":
            m = pb.OtaStatus(); m.ParseFromString(payload); return ("OtaStatus", m)
    except DecodeError as e:
        return (f"DecodeError: {e}", None)
    return ("unknown", None)


def _short(msg: Message) -> str:
    """Compact one-line representation."""
    if isinstance(msg, pb.CanFrame):
        return f"can_id=0x{msg.can_id:03X} data={bytes(msg.data).hex().upper() or '-'}"
    if isinstance(msg, pb.Announce):
        return f"hw=0x{msg.hw_type:04X} fw={msg.fw_version} bl={msg.bl_version} ip={msg.ip} trial={msg.trial_mode}"
    if isinstance(msg, pb.OtaCmd):
        op = msg.WhichOneof("op") or "?"
        detail = ""
        if op == "init":
            detail = f"fw={msg.init.fw_version} size={msg.init.image_size} signed={msg.init.signed_image}"
        elif op == "start":
            detail = f"url={msg.start.url}"
        elif op == "abort":
            detail = f"reason={msg.abort.reason}"
        return f"op={op} session={msg.session_id[:8]} {detail}"
    if isinstance(msg, pb.OtaStatus):
        op = msg.WhichOneof("op") or "?"
        detail = ""
        if op == "ready":       detail = f"bl={msg.ready.bl_version} free={msg.ready.free_space}"
        elif op == "progress":  detail = f"{msg.progress.bytes_done}/{msg.progress.bytes_total}"
        elif op == "verify_fail": detail = f"reason={msg.verify_fail.reason}"
        elif op == "committed": detail = f"new_fw={msg.committed.new_fw}"
        elif op == "error":     detail = f"reason={msg.error.reason}"
        return f"op={op} session={msg.session_id[:8]} {detail}"
    return text_format.MessageToString(msg, as_one_line=True)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--host", default=None)
    p.add_argument("--port", type=int, default=None)
    p.add_argument("--topic", default="hermes/#", help="subscription pattern")
    p.add_argument("--raw", action="store_true", help="include raw bytes hex dump")
    p.add_argument("--verbose", "-v", action="store_true", help="full message text not just summary")
    args = p.parse_args()

    s = get_settings()
    host = args.host or s.broker_client_host
    port = args.port or s.broker_client_port

    seen = {"count": 0}

    def on_message(client, userdata, msg):
        seen["count"] += 1
        kind, parsed = _decode(msg.topic, msg.payload or b"")
        ts = time.strftime("%H:%M:%S")
        prefix = f"[{ts}] {msg.topic:45} {kind:10} ({len(msg.payload or b'')}B)"
        if parsed is None:
            print(prefix + "  <undecodable>")
        elif args.verbose:
            print(prefix)
            for line in text_format.MessageToString(parsed).splitlines():
                print(f"           {line}")
        else:
            print(f"{prefix}  {_short(parsed)}")
        if args.raw and msg.payload:
            print(f"           raw: {msg.payload.hex()}")

    cli = mqtt.Client(client_id=f"hermes-dump-{int(time.time())}",
                      callback_api_version=mqtt.CallbackAPIVersion.VERSION2)
    cli.on_message = on_message
    cli.connect(host, port, keepalive=30)
    cli.subscribe(args.topic)
    print(f"# subscribed to {args.topic} on {host}:{port}  (Ctrl-C to stop)")
    print("-" * 100)
    try:
        cli.loop_forever()
    except KeyboardInterrupt:
        print(f"\n# {seen['count']} messages observed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
