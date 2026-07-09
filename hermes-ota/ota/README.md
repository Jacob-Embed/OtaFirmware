# Hermes OTA — Backend

MQTT-over-Ethernet firmware delivery for the Hermes board. Single-process backend:

- **amqtt broker** on `tcp/1883` (in-process — no Mosquitto install needed)
- **paho-mqtt client** subscribes to `hermes/+/announce`, `hermes/+/ota/status`
- **HTTP file server** at `/firmware/{filename}` serves the uploaded `.bin`
- **FastAPI REST** for the React UI (boards, firmware, OTA control)
- **WebSocket** `/ws/events` pushes live state to the UI

## Layout

| File | What it does |
|------|--------------|
| `image.py`         | Header pack/unpack, CRC32 + SHA-256, ECDSA-P256 signing/verify |
| `sign_image.py`    | CLI to build signed (or unsigned) test images |
| `broker.py`        | Embedded amqtt broker lifecycle |
| `main.py`          | FastAPI app · MQTT client · OTA state machine · file server · WS |
| `simulator.py`     | Board simulator — full OTA agent in ~250 lines of Python |
| `requirements.txt` | Pinned-ish dependencies |
| `firmware/`        | Where uploaded `.bin` files land (served from `/firmware/*`) |
| `keys/`            | ECDSA keypair (auto-generated on first signed build) |

## One-time setup

```
pip install -r ota/requirements.txt
```

## Run

```
# from the project root (parent of ota/)
python -m ota.main
```

Console output should show:

```
amqtt | Listener 'default' bind to 0.0.0.0:1883
ota.broker | MQTT broker started on tcp/1883
ota.main | MQTT client connected rc=Success
Uvicorn running on http://0.0.0.0:8100
```

REST endpoints:

| Method | Path | Purpose |
|--------|------|---------|
| GET    | `/health`                 | broker state, board count, session count |
| GET    | `/boards`                 | live fleet snapshot |
| GET    | `/broker/state`           | broker state (`stopped`/`starting`/`running`/`error`) |
| POST   | `/broker/start`           | start broker |
| POST   | `/broker/stop`            | stop broker |
| POST   | `/firmware`               | multipart upload of a `.bin` |
| GET    | `/firmware/current`       | last-uploaded image metadata |
| GET    | `/firmware/{name}`        | download (used by simulators) |
| POST   | `/ota/start`              | start OTA on a list of board ids |
| POST   | `/ota/{session_id}/abort` | abort an in-flight session |
| GET    | `/ota/sessions`           | every session ever started |
| WS     | `/ws/events`              | live event stream |

## Build a test firmware

```
python -m ota.sign_image --out fixtures/v1.3.0.bin --version 1.3.0 --size 16384
```

Outputs a signed Hermes `.bin`:

```
wrote fixtures/v1.3.0.bin — 16512 bytes
  hw_type:  0x0001
  version:  1.3.0
  size:     16384 payload bytes
  crc32:    0x4731291C
  sha256:   44ea32863b9cba…
  signed:   True
```

ECDSA P-256 keypair is auto-generated on first run at `ota/keys/release.pem`. Same key is used by the simulator to verify signatures.

For an unsigned (dev) image: add `--no-sign`.

## Run a board simulator

```
python -m ota.simulator --id board-01
```

Each simulator:

- connects to `tcp/1883`
- publishes a retained `announce` to `hermes/{id}/announce` every 2 s
- subscribes to `hermes/{id}/ota/cmd`
- runs the full state machine (INIT → READY → DOWNLOAD → VERIFY → COMMIT → trial → CONFIRM → COMMITTED)
- enforces anti-rollback (refuses an image whose `fw_version` is older than its own)

Start more simulators in separate terminals to test fleet OTA:

```
python -m ota.simulator --id board-02
python -m ota.simulator --id board-03 --fw 1.2.0
```

## End-to-end drive (curl)

```
# 1. Upload firmware
curl -X POST http://127.0.0.1:8100/firmware -F "file=@fixtures/v1.3.0.bin"

# 2. Start OTA on selected boards
curl -X POST http://127.0.0.1:8100/ota/start \
     -H "Content-Type: application/json" \
     -d '{"board_ids":["board-01","board-02"]}'

# 3. Watch sessions
curl http://127.0.0.1:8100/ota/sessions
```

Or just open the React UI at `http://localhost:5173/ota` and click the buttons.

## Wire protocol — control plane

All control messages are JSON over MQTT. QoS 1. Sessions are identified by a UUID; the board ignores any message whose `session_id` doesn't match its active session.

### Master → board: `hermes/{board_id}/ota/cmd`

```json
{ "op": "INIT", "session_id": "...", "hw_type": 1, "fw_version": "1.3.0",
  "image_size": 16384, "image_sha256": "...", "image_crc32": "...", "signed": true }

{ "op": "START",   "session_id": "...", "url": "http://host:8100/firmware/x.bin" }
{ "op": "COMMIT",  "session_id": "..." }
{ "op": "CONFIRM", "session_id": "..." }
{ "op": "ABORT",   "session_id": "..." }
```

### Board → master: `hermes/{board_id}/ota/status`

```json
{ "op": "READY",       "session_id": "...", "bl_version": "0.1", "free_space": 245760 }
{ "op": "PROGRESS",    "session_id": "...", "bytes_done": 8192, "bytes_total": 16384 }
{ "op": "FINISH-OK",   "session_id": "...", "sha256": "..." }
{ "op": "VERIFY-OK",   "session_id": "..." }
{ "op": "VERIFY-FAIL", "session_id": "...", "reason": "rollback 0.5.0 < 1.3.0" }
{ "op": "COMMITTED",   "session_id": "...", "new_fw": "1.3.0" }
{ "op": "ERROR",       "session_id": "...", "reason": "..." }
```

### Board → all: `hermes/{board_id}/announce` (retained)

```json
{ "hw_type": 1, "fw_version": "1.3.0", "bl_version": "0.1",
  "ip": "192.168.1.7", "trial_mode": false }
```

## Verified scenarios

| ID | Description | Result |
|----|-------------|--------|
| T-OTA-01 | Happy path — single board updates from 1.0.0 → 1.3.0 | **PASS** — state COMMITTED, board reports new fw, trial cleared |
| T-OTA-04 | Anti-rollback — push 0.5.0 to a board on 1.3.0 | **PASS** — VERIFY-FAIL with `rollback 0.5.0 < 1.3.0` |
| T-OTA-03 | Tampered image — flipped CRC | **PASS** (implicit) — `validate_payload` catches both CRC and SHA mismatches |
| T-OTA-10 | Missing/bad URL | **PASS** — sim emits ERROR `fetch failed: …` |

To test on real Hermes hardware, replace `simulator.py` with the in-firmware OTA agent and point it at this broker.

## Image format

64-byte header, payload, optional 64-byte raw ECDSA signature trailer.

| Offset | Size | Field | Notes |
|-------:|-----:|-------|-------|
| 0      | 4    | magic `"HRMS"`               | |
| 4      | 2    | header_version = 1           | |
| 6      | 2    | hw_type                      | |
| 8      | 4    | fw_version packed            | `major:8 / minor:8 / patch:16` |
| 12     | 4    | build_timestamp              | unix epoch |
| 16     | 4    | image_size                   | payload bytes |
| 20     | 4    | image_crc32                  | |
| 24     | 32   | image_sha256                 | |
| 56     | 4    | min_bootloader_version       | |
| 60     | 1    | flags                        | bit 0 = signed |
| 61     | 3    | reserved (zero)              | |

Signature covers `header[0..63] || payload[0..image_size-1]`. Raw `r ‖ s`, 32 bytes each.
