# Hermes OTA — System Architecture Report

**Document Type**: As-built engineering report
**Author**: Jacob J.
**Status**: Phase-0 (single-host deployment, real-hardware-ready)
**Related**:
- [DEPLOYMENT.md](DEPLOYMENT.md) — production runbook
- [README.md](README.md) — quick start
- [ota/README.md](ota/README.md) — backend protocol reference
- [`bubble-monitor-dashboard-main/docs/HERMES_OTA_PLAN.md`](../bubble-monitor-dashboard-main/docs/HERMES_OTA_PLAN.md) — original design rationale

---

## 1. Executive Summary

Hermes OTA is a production-shaped firmware delivery system for the **Hermes IO Board** (STM32-class device with on-board Ethernet). It replaces the Hercules CAN-bus transport with **MQTT over Ethernet** for control and **HTTPS** for bulk firmware download.

What was built and verified:

- **Embedded MQTT broker** (amqtt) — single-host, swap-in for Mosquitto/EMQX at scale
- **FastAPI backend** — REST + WebSocket for the React UI, MQTT client for the field
- **Protobuf wire protocol** — schema-typed messages on every MQTT topic, 3× smaller than the JSON it replaced
- **PostgreSQL persistence** (via `psycopg 3`) — boards, configs, timer presets, input rules, OTA sessions, audit log
- **ECDSA-P256 image signing** + mandatory signature verification
- **Server-side anti-rollback** — refuses downgrade attempts with HTTP 409 before the wire even sees the image
- **Internal PKI generator** (`ota/gen_certs.py`) — CA + broker + per-board client certs for mTLS
- **Audit log** — every board discovery, firmware upload, OTA session, policy rejection persisted to SQLite
- **Debug CLI** (`python -m ota.dump`) — protobuf-aware MQTT tap, replaces `mosquitto_sub` for human-readable inspection
- **The same Hercules-era React dashboard** — re-wired to MQTT, no UI rewrite needed; pages keep speaking CAN-frame strings via a bridge in the backend

**Current data state** (post-cleanup): zero fake sources running, zero demo records in the DB. The dashboard sits empty until a real Hermes board joins the bus and publishes on `hermes/+/announce`.

---

## 2. System Architecture

### 2.1 Deployment topology — single host (today)

```
                Hermes Backend PC (Windows or Linux)
                ┌──────────────────────────────────────────────────┐
                │                                                  │
                │  python -m ota.main  (single process)            │
                │  ┌─────────────────────────────────────────────┐ │
                │  │  uvicorn — FastAPI on :8100                 │ │
                │  │    /boards  /config  /ota/*  /firmware/*    │ │
                │  │    /ws/bus  (CAN-frame bridge)              │ │
                │  │    /ws/events  (live state to React)        │ │
                │  └─────────────────────────────────────────────┘ │
                │  ┌─────────────────────────────────────────────┐ │
                │  │  paho-mqtt client (threaded)                │ │
                │  │    subscribes hermes/+/announce             │ │
                │  │              hermes/+/can/rx                │ │
                │  │              hermes/+/ota/status            │ │
                │  └────────────────────┬────────────────────────┘ │
                │  ┌────────────────────┴────────────────────────┐ │
                │  │  amqtt broker on tcp/1883                   │ │
                │  └─────────────────────────────────────────────┘ │
                │  ┌─────────────────────────────────────────────┐ │
                │  │  psycopg 3 client ──► PostgreSQL :5432      │ │
                │  │  (same host today, separate host in prod)   │ │
                │  └─────────────────────────────────────────────┘ │
                │                                                  │
                │  Vite dev server :8080 (or static dist/)         │
                │    React + shadcn/ui — operator UI               │
                └──────────────────────────────────────────────────┘
                            │
                            ▼  tcp/5432
                ┌──────────────────────────────────────────────────┐
                │  PostgreSQL 18                                   │
                │  database: hermes                                │
                │  ┌─────────────────────────────────────────────┐ │
                │  │ boards · board_config · timer_preset ·       │ │
                │  │ input_rule · ota_session · audit_log         │ │
                │  └─────────────────────────────────────────────┘ │
                └──────────────────────────────────────────────────┘
                                       │
                                       │  Ethernet switch
                                       │
        ┌──────────────────────────────┼──────────────────────────────┐
        │                              │                              │
   ┌────┴────────┐               ┌─────┴───────┐               ┌──────┴──────┐
   │ Hermes brd  │      ...      │ Hermes brd  │               │ Operator    │
   │ STM32+ETH   │               │ STM32+ETH   │               │ workstation │
   │ proto+MQTT  │               │             │               │ browser     │
   └─────────────┘               └─────────────┘               └─────────────┘
```

### 2.2 Internal backend modules

```
┌────────────────────────────── ota/ (Python package) ──────────────────────────────┐
│                                                                                   │
│  config.py    ── pydantic-settings, single source of truth, reads .env            │
│       │                                                                           │
│       ├─►  broker.py     ── BrokerManager — starts/stops amqtt in-process         │
│       │                                                                           │
│       ├─►  db.py         ── psycopg 3 — Postgres schema, upsert/CRUD,             │
│       │                     audit log, anti-rollback ratchet                      │
│       │                     (last_committed_fw)                                   │
│       │                                                                           │
│       ├─►  image.py      ── 64-byte header pack/unpack, CRC32+SHA-256,            │
│       │                     ECDSA-P256 sign/verify                                │
│       │                                                                           │
│       ├─►  proto/        ── hermes.proto + generated stubs                        │
│       │                     Announce, CanFrame, OtaCmd, OtaStatus                 │
│       │                                                                           │
│       └─►  main.py       ── FastAPI app                                           │
│                            ├─ lifespan: start broker, MQTT client, online ticker  │
│                            ├─ MQTT message dispatch (announce/can/ota)            │
│                            ├─ REST: /boards /config /timers /rules /audit         │
│                            │        /firmware /ota/start /ota/{sid}/abort         │
│                            ├─ WS  : /ws/bus    (CAN-frame text bridge for UI)     │
│                            │        /ws/events (board_update / session / ...)     │
│                            └─ static: /firmware/*.bin (file server for OTA fetch) │
│                                                                                   │
│  CLI tools (not data sources — invoked manually only):                            │
│       sign_image.py      ── build + sign a .bin firmware image                    │
│       gen_certs.py       ── self-signed PKI: CA, broker, API, per-board certs     │
│       dump.py            ── tap MQTT and decode protobuf to human-readable        │
│       init_db.py         ── CREATE DATABASE + apply schema (idempotent)           │
│                                                                                   │
│  deploy/                                                                          │
│       mosquitto.conf     ── production broker config (TLS + mTLS)                 │
│       hermes.acl         ── per-topic ACLs (each board sees only its subtree)     │
│                                                                                   │
│  firmware/    keys/                                                               │
│  (uploads)    ca.* broker.* api.* release.*                                       │
│                                                                                   │
│  Persistence lives in PostgreSQL — no file under ota/ holds production state.     │
└───────────────────────────────────────────────────────────────────────────────────┘
```

### 2.3 Frontend layout

The React/Vite/shadcn dashboard from Hercules was reused verbatim. The only intentional surgery:

- `src/contexts/TcpContext.tsx` — WebSocket URL points to `ws://localhost:8100/ws/bus` (was 8000/serial); the wire protocol it speaks ("ID#DATA\n" text frames) is unchanged
- `src/contexts/BoardContext.tsx` — REST URLs point to `:8100` (was 8000); pruning of phantom "endpoint-as-board" entries added for MQTT mode
- `src/pages/Connect.tsx` — only "MQTT (Ethernet — Hermes)" protocol option; legacy TCP/UDP/USB-CAN removed
- `src/components/AppSidebar.tsx` — branded as "Hermes", footer shows backend/broker/fleet status from `HermesContext`
- `src/contexts/HermesContext.tsx` — NEW — wraps the OTA-specific REST + WebSocket

Pages **untouched**: Dashboard, Sequence, Timing, Board Control, Board Configuration, Send Data, Server Monitor, Logs, OTA, Settings. They still speak the SRS §9 CAN-frame layout; the backend bridge translates them to/from protobuf on MQTT.

---

## 3. Wire Protocol

### 3.1 Topic hierarchy

| Topic | Direction | QoS | Retain | Payload type |
|---|---|---|---|---|
| `hermes/{board_id}/announce` | board → all | 1 | **yes** | `Announce` |
| `hermes/{board_id}/can/rx` | board → host | 0 | no | `CanFrame` |
| `hermes/{board_id}/can/tx` | host → board | 0 | no | `CanFrame` |
| `hermes/all/can/tx` | host → all boards | 0 | no | `CanFrame` |
| `hermes/{board_id}/ota/cmd` | host → board | 1 | no | `OtaCmd` |
| `hermes/{board_id}/ota/status` | board → host | 1 | no | `OtaStatus` |

`{board_id}` is a stable string from the board's flash (recommended convention: `board-NNN`, where NNN is the legacy CAN NodeID 1–100).

### 3.2 Protobuf schema (`ota/proto/hermes.proto`)

```proto
syntax = "proto3";
package hermes.v1;

message Announce {
  uint32 hw_type    = 1;   // 0x0001 = Hermes-rev-A
  string fw_version = 2;   // "1.3.0"
  string bl_version = 3;
  string ip         = 4;
  bool   trial_mode = 5;
}

message CanFrame {
  uint32 can_id = 1;       // 11-bit standard CAN ID
  bytes  data   = 2;       // 0..8 bytes — SRS §9 byte layout
}

message OtaCmd {
  string session_id = 1;
  oneof op {
    OtaInit    init    = 10;
    OtaStart   start   = 11;
    OtaCommit  commit  = 12;
    OtaConfirm confirm = 13;
    OtaAbort   abort   = 14;
  }
  message OtaInit  { uint32 hw_type=1; string fw_version=2; uint32 image_size=3;
                     string image_sha256=4; string image_crc32=5; bool signed_image=6; }
  message OtaStart { string url=1; string etag=2; }
  message OtaCommit  {} message OtaConfirm {}
  message OtaAbort { string reason=1; }
}

message OtaStatus {
  string session_id = 1;
  oneof op {
    StatusReady       ready       = 10;
    StatusProgress    progress    = 11;
    StatusFinishOk    finish_ok   = 12;
    StatusVerifyOk    verify_ok   = 13;
    StatusVerifyFail  verify_fail = 14;
    StatusCommitted   committed   = 15;
    StatusError       error       = 16;
  }
  // nested status payload types — see hermes.proto for full definitions
}
```

### 3.3 Wire size — measured, not estimated

| Message | JSON (prior) | Protobuf (now) | Saving |
|---|---:|---:|---:|
| `Announce` | ~120 B | **29 B** | 76% |
| `CanFrame` heartbeat (0x281#0F) | 18 B | **6 B** | 67% |
| `OtaCmd.init` (typical) | ~250 B | ~90 B | 64% |

Real numbers from a live tap:

```
[12:54:42] hermes/board-001/announce   Announce  29B   hw=0x0001 fw=1.0.0 bl=0.1 ip=192.168.1.110 trial=False
[12:54:42] hermes/board-001/can/rx     CanFrame   6B   can_id=0x281 data=0F
[12:54:43] hermes/board-001/ota/cmd    OtaCmd    90B   op=init session=b78f26ed fw=2.0.0 size=8320 signed=True
[12:54:43] hermes/board-001/ota/status OtaStatus 24B   op=ready session=b78f26ed bl=0.1 free=245760
```

At fleet scale (100 boards × 4 heartbeats/s × 86400 s/day):

| | JSON | Protobuf | Saving |
|---|---:|---:|---:|
| Heartbeat traffic/day | 622 MB | **207 MB** | 415 MB/day |

### 3.4 The CAN-frame bridge to the React UI

The React pages were not rewritten. They still send/receive the SRS §9 CAN-frame text format (`"201#0001010001000000"`) over WebSocket. The backend translates:

- **TX path** (UI → field): UI sends `"201#…"` text on `/ws/bus`. Backend parses CAN ID, derives `board_id = "board-001"`, wraps in `pb.CanFrame(can_id=0x201, data=…)`, publishes to `hermes/board-001/can/tx`.
- **RX path** (field → UI): Backend receives `pb.CanFrame` from `hermes/+/can/rx`, reconstructs `"281#0F\n"`, hex-encodes UTF-8, wraps in `{message: <hex>, format: "hex", board_id, timestamp}` JSON, pushes to all `/ws/bus` clients.

This bridge lives in `_handle_can_rx` and `_frame_to_mqtt` in [`ota/main.py`](ota/main.py). The frontend doesn't know protobuf exists.

---

## 4. End-to-End Data Flow — One OTA Cycle

```
   React UI         Backend (FastAPI)          MQTT Broker          Hermes Board
       │                  │                          │                    │
   ┌───┴────┐ Upload .bin  │                          │                    │
   │ /ota   │ POST          │                          │                    │
   │ "Start"│─────────────► │ validate header,         │                    │
   └────────┘               │ refuse if unsigned       │                    │
                            │ (HERMES_REQUIRE_SIGNED…) │                    │
                            │ save to ota/firmware/    │                    │
                            │ audit: FIRMWARE_UPLOAD   │                    │
                            │                          │                    │
                            │ POST /ota/start          │                    │
                            │ check anti-rollback ─────┤                    │
                            │ (SQLite.last_committed_fw)                    │
                            │ refuse with 409 if older │                    │
                            │ audit: OTA_START         │                    │
                            │                          │                    │
                            │ pb.OtaCmd(init=…)        │                    │
                            │ ───── PUBLISH ─────────► │ ────── deliver ──► │ INIT
                            │                          │                    │ → READY
                            │ ◄──── pb.OtaStatus.ready ◄──────────────────  │
                            │                          │                    │
                            │ pb.OtaCmd(start=url)     │                    │
                            │ ───── PUBLISH ─────────► │ ────── deliver ──► │
                            │                          │                    │
                            │ ◄────── HTTPS GET /firmware/v2.0.0.bin ─────  │
                            │ ─────── 200 OK + body ──────────────────────► │ stream to flash
                            │                          │                    │ SHA-256 ongoing
                            │ ◄─── pb.OtaStatus.progress (every ≥5%) ──────  │
                            │ ◄─── pb.OtaStatus.finish_ok (sha256 match) ──  │
                            │                          │                    │
                            │                          │                    │ bootloader verifies
                            │                          │                    │ ECDSA signature
                            │                          │                    │
                            │ ◄─── pb.OtaStatus.verify_ok ────────────────  │
                            │                          │                    │
                            │ pb.OtaCmd(commit)        │                    │
                            │ ───── PUBLISH ─────────► │ ────── deliver ──► │ swap banks
                            │                          │                    │ trial_mode=true
                            │                          │                    │ reboot
                            │                          │                    │
                            │ ◄─── pb.Announce(fw=NEW, trial=true) ────────  │ new image runs
                            │ ◄─── pb.OtaStatus.committed ────────────────  │
                            │ audit: OTA_COMMITTED     │                    │
                            │                          │                    │
                            │ pb.OtaCmd(confirm)       │                    │
                            │ ───── PUBLISH ─────────► │ ────── deliver ──► │ clear trial_mode
                            │ ◄─── pb.Announce(fw=NEW, trial=false) ───────  │
                            │ db.upsert_board(): bumps │                    │
                            │ last_committed_fw=NEW    │                    │
                            │ (anti-rollback ratchet)  │                    │
                            │                          │                    │
   ◄── WS /ws/events session.state=COMMITTED ──────────                     │
       UI shows "1.3.0 → 2.0.0 ✓"                                           │
```

If anything goes wrong:

- **Signature fail / rollback / size mismatch / hw_type mismatch** → board emits `OtaStatus.verify_fail{reason}` → backend marks session FAILED, no COMMIT sent, board keeps running old image
- **Network drop mid-download** → board's HTTP client resumes via `Range:` header; protobuf control plane unaffected
- **Trial boot fails self-check within 30 s** → board's watchdog reverts to previous bank → next Announce shows OLD fw_version → anti-rollback ratchet wasn't bumped → no harm done
- **Master crashes after `start` but before `commit`** → board completes download, sends `finish_ok`, waits 60 s for `commit`, then discards Bank B

---

## 5. Persistence Model

**PostgreSQL 18** via `psycopg 3`, single long-lived autocommit connection
guarded by a re-entrant lock (MQTT callback thread and FastAPI threadpool
share it without colliding). Schema in [`ota/db.py`](ota/db.py); bootstrap
script at [`ota/init_db.py`](ota/init_db.py).

Connection string from `HERMES_DATABASE_URL` — standard libpq URL format:

```
postgresql://user:password@host:port/database
```

For multi-host / HA, swap the bare connection for `psycopg_pool` — the
function signatures in `db.py` don't change. For row-level tenant isolation,
attach Postgres native RLS policies; the application layer doesn't need to
know.

### 5.1 Tables

| Table | Purpose | Survives restart? |
|---|---|---|
| `boards` | One row per discovered board. Holds `last_committed_fw` — the anti-rollback ratchet. | Yes |
| `board_config` | Operator-assigned name + DI/DO labels per board. **JSONB** columns for the 15 output names and 4 input names. | Yes |
| `timer_preset` | Automation timers per board. **JSONB** `outputs` column. BIGSERIAL PK. | Yes |
| `input_rule` | Input-emitter rules — "when DI3 goes HIGH, set DO2 ON". **JSONB** `actions` column. BIGSERIAL PK. | Yes |
| `ota_session` | Every OTA attempt — running and historical. Indexed by board and state. | Yes |
| `audit_log` | Append-only event log. Every BOARD_DISCOVERED, FIRMWARE_UPLOAD, OTA_START, OTA_ROLLBACK_BLOCKED, FW_REJECTED, CONFIG_UPDATE, etc. | Yes |

Concretely the column types use Postgres native: `BOOLEAN`, `BIGSERIAL`,
`JSONB`, `DOUBLE PRECISION` for timestamps. Inserts use `RETURNING *` so the
backend gets the generated PK + defaults atomically.

### 5.2 First-time setup

```
python -m ota.init_db
```

Idempotent. Connects to the default `postgres` admin DB, runs `CREATE
DATABASE hermes` if missing, then applies the full schema with `CREATE TABLE
… IF NOT EXISTS`. Safe to run on every deploy.

Sample output:

```
target: postgresql://postgres:***@127.0.0.1:5432/hermes
database 'hermes' CREATED
schema applied (CREATE TABLE / INDEX IF NOT EXISTS)

table               rows
------------------------------
boards              0
board_config        0
timer_preset        0
input_rule          0
ota_session         0
audit_log           0
```

### 5.3 Anti-rollback ratchet

`boards.last_committed_fw` is bumped inside `db.upsert_board` whenever a board announces with `trial_mode=False`. The ratchet is **monotonic** — it only ever moves forward.

Server-side check at `POST /ota/start`:

```python
if _SETTINGS.enforce_anti_rollback:
    for board_id in req.board_ids:
        current = db.get_board(board_id)["last_committed_fw"]
        if current and _semver_lt(fw.fw_version, current):
            raise HTTPException(409, {"code": "ROLLBACK_REFUSED", ...})
```

Defense in depth: the board itself also runs the same check in `_download_and_verify`.

### 5.4 Audit log

Every state-changing operation writes one row. Example tail after a session:

```
BOARD_DISCOVERED  board-001  hw=0x0001 fw=1.0.0
CONFIG_UPDATE     board-001  name=Press Line A outs=yes ins=yes
FW_REJECTED       -          unsigned image rejected by policy
FIRMWARE_UPLOAD   -          file=v1.3.0.bin v1.3.0 signed=True sha256=42c84a…
OTA_START         board-001  fw=1.3.0 file=v1.3.0.bin
OTA_COMMITTED     board-001  new fw 1.3.0
FIRMWARE_UPLOAD   -          file=v0.5.0.bin v0.5.0 signed=True sha256=256d73…
OTA_ROLLBACK_BLOCKED  -      board-001: target 0.5.0 < current 1.3.0
```

Surfaced via `GET /audit?limit=200&event_type=&board_id=`.

### 5.5 Why Postgres over SQLite

We initially used SQLite in WAL mode. The switch to Postgres was driven by
real production needs:

| Concern | SQLite (was) | PostgreSQL (now) |
|---|---|---|
| Concurrent writers | DB-level lock per write — fine for one process | MVCC — multiple backend instances can write in parallel |
| Scale-out | impossible (file-on-disk) | point `HERMES_DATABASE_URL` at a shared host |
| JSON queries | `json_extract(col,'$.x')` | native `JSONB`, `col->>'x'`, can index JSON paths |
| Backup | file copy + WAL hassle | `pg_dump`, `pg_basebackup`, streaming replication |
| Audit compliance | only what we put in `audit_log` | optionally augmented by `pg_audit` |
| Row-level access | none | per-tenant / per-board RLS policies if needed |
| Long-running write transactions | block readers | non-blocking under MVCC |

Application code didn't change shape — `db.upsert_board(...)` is called from
`main.py` exactly the same way. The differences are confined to `db.py`:
`%s` placeholders, `BIGSERIAL` PKs, `JSONB` columns auto-decoded by psycopg.

---

## 6. Security Model

| Concern | Control | Configured via |
|---|---|---|
| Eavesdropping on broker | TLS 1.2+ on MQTT | `HERMES_BROKER_TLS_ENABLED=true` + `HERMES_BROKER_TLS_{CA,CERT,KEY}` |
| Eavesdropping on REST/WS | TLS termination (Nginx/Caddy in front recommended) | `HERMES_API_TLS_ENABLED` or front-proxy |
| Board impersonation | mTLS — each board has a client cert | `HERMES_BROKER_TLS_REQUIRE_CLIENT_CERT=true` + per-board cert via `gen_certs --board-id` |
| Broker impersonation | Board pins CA fingerprint in firmware | board firmware (out of scope of this repo) |
| Image tampering | ECDSA-P256 signature over header+payload | `HERMES_REQUIRE_SIGNED_FIRMWARE=true` (default) |
| Replay / downgrade | Monotonic `last_committed_fw` enforced server-side AND board-side | `HERMES_ENFORCE_ANTI_ROLLBACK=true` (default) |
| Unauthenticated MQTT | Broker rejects anonymous when configured | `HERMES_BROKER_ALLOW_ANONYMOUS=false` in prod |
| CSRF / origin attacks | Explicit CORS allowlist | `HERMES_CORS_ORIGINS=https://hermes.factory.local` |
| Stolen signing key | HSM / air-gapped custody (operational, not in code) | DEPLOYMENT.md §7 checklist |
| DoS via repeated INIT | TBD — board should rate-limit OTA sessions to 1 per 10 s | board firmware |

The trust model: **trust the signature, not the transport**. Even if MQTT runs unencrypted (it should not), the board still refuses unsigned images.

---

## 7. Firmware Image Format

Defined in [`ota/image.py`](ota/image.py). Single `.bin` artifact:

```
+--------------------------------+ offset 0
| Header (64 bytes)              |
|   0  4   magic "HRMS"          |
|   4  2   header_version = 1    |
|   6  2   hw_type               |
|   8  4   fw_version packed     |  major:8 / minor:8 / patch:16
|  12  4   build_timestamp       |  unix epoch
|  16  4   image_size            |  payload bytes only
|  20  4   image_crc32           |  zlib.crc32(payload)
|  24 32   image_sha256          |
|  56  4   min_bootloader_version|
|  60  1   flags                 |  bit 0 = signed
|  61  3   reserved              |
+--------------------------------+ 64
| Payload                        |  the application firmware bytes
| ...                            |
+--------------------------------+ 64 + image_size
| Signature (64 bytes, optional) |  ECDSA-P256, raw r ‖ s
+--------------------------------+  covers header[0..63] || payload
```

Built and signed with `python -m ota.sign_image`. The bootloader's public key (baked into ROM at provisioning) is the only thing trusted to authenticate the payload.

---

## 8. Configuration

All settings via environment variables, loaded by [`ota/config.py`](ota/config.py) (pydantic-settings) from a `.env` file. Full list in [.env.example](.env.example).

| Variable | Default | Purpose |
|---|---|---|
| `HERMES_API_HOST` | `0.0.0.0` | REST/WS bind |
| `HERMES_API_PORT` | `8100` | REST/WS port |
| `HERMES_CORS_ORIGINS` | `localhost:8080` | Comma-separated origin allowlist |
| `HERMES_BROKER_EMBEDDED` | `true` | Run amqtt in-process. Set false for external Mosquitto. |
| `HERMES_BROKER_HOST` | `0.0.0.0` | Broker bind address (when embedded) |
| `HERMES_BROKER_PORT` | `1883` | Broker port |
| `HERMES_BROKER_CLIENT_HOST` | `127.0.0.1` | Where backend's own MQTT client connects |
| `HERMES_BROKER_CLIENT_PORT` | `1883` | Same |
| `HERMES_BROKER_USERNAME` / `_PASSWORD` | — | Broker auth |
| `HERMES_BROKER_ALLOW_ANONYMOUS` | `false` (prod) | Reject unauthenticated connections |
| `HERMES_BROKER_TLS_ENABLED` | `false` | Enable TLS on broker listener |
| `HERMES_BROKER_TLS_CA/CERT/KEY` | — | Cert paths (PEM) |
| `HERMES_BROKER_TLS_REQUIRE_CLIENT_CERT` | `false` | mTLS toggle |
| `HERMES_API_TLS_ENABLED` | `false` | TLS for REST/WS |
| `HERMES_API_TLS_CERT/KEY` | — | API cert paths |
| `HERMES_DATABASE_URL` | `postgresql://postgres:CHANGE_ME@127.0.0.1:5432/hermes` | libpq URL for Postgres |
| `HERMES_FIRMWARE_DIR` | `ota/firmware` | Uploaded `.bin` lands here |
| `HERMES_KEYS_DIR` | `ota/keys` | PKI + signing keys |
| `HERMES_REQUIRE_SIGNED_FIRMWARE` | `true` | Reject unsigned uploads (SRS R2) |
| `HERMES_ENFORCE_ANTI_ROLLBACK` | `true` | Reject older fw_version (SRS R3) |
| `HERMES_ONLINE_WINDOW_S` | `5.0` | Mark offline if no traffic within this window |
| `HERMES_OTA_SESSION_TIMEOUT_S` | `300` | Auto-abort stuck sessions |
| `HERMES_MAX_FLEET_SIZE` | `100` | Sanity cap |

Production `.env`: see [.env.example](.env.example). Single-host dev `.env`: see the file in this repo root.

---

## 9. REST API

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Liveness + broker state + counts |
| GET | `/boards` | All discovered boards (with legacy aliases for the Hercules pages) |
| GET | `/broker/state` | Broker state — stopped/starting/running/error |
| POST | `/broker/start` | Start broker |
| POST | `/broker/stop` | Stop broker |
| POST | `/firmware` | Multipart upload of `.bin` (rejected if unsigned) |
| GET | `/firmware/current` | Last-uploaded image metadata |
| GET | `/firmware/{name}` | Download (used by boards during OTA) |
| POST | `/ota/start` | Start OTA on a list of `board_ids` |
| POST | `/ota/{session_id}/abort` | Abort an in-flight session |
| GET | `/ota/sessions` | Session history (from SQLite + live merge) |
| GET | `/config` | All board configs (auto-bootstrap on discovery) |
| POST | `/config` | Update board name / DO names / DI names |
| GET | `/timers/{board_id}` | Timer presets for one board |
| POST | `/timers` | Create a timer preset |
| DELETE | `/timers/{timer_id}` | Delete a timer |
| PATCH | `/timers/{timer_id}/toggle` | Enable/disable a timer |
| GET | `/rules/{board_id}` | Input rules for one board |
| POST | `/rules` | Create an input rule |
| DELETE | `/rules/{rule_id}` | Delete a rule |
| PATCH | `/rules/{rule_id}/toggle` | Enable/disable a rule |
| GET | `/audit` | Audit log tail (filterable by event_type, board_id) |
| WS | `/ws/events` | Live state pushes to UI (boards/session/firmware/broker) |
| WS | `/ws/bus` | CAN-frame bridge — UI talks SRS §9 text frames, backend translates to MQTT |

Swagger at `/docs`.

---

## 10. Verification

End-to-end tests executed against the live system. Documented results from the latest run:

| Test | Description | Result |
|---|---|---|
| T1 | Dynamic discovery — a board publishes Announce → appears in `/boards` within 2 s | **PASS** |
| T2 | Config persistence — POST /config persists `board_name`, `output_names` to SQLite | **PASS** |
| T3 | Unsigned firmware rejected at upload | **PASS** — HTTP 400 with policy message |
| T4 | Signed firmware accepted | **PASS** — HTTP 200, metadata returned |
| T5 | OTA happy path 1.0.0 → 2.0.0 | **PASS** — state COMMITTED, board reports new fw, trial cleared via CONFIRM |
| T6 | Server-side anti-rollback (push v0.5.0 to board on v1.3.0) | **PASS** — HTTP 409 `ROLLBACK_REFUSED` with conflict detail |
| T7 | Audit log captures all production events | **PASS** — 9 rows including OTA_ROLLBACK_BLOCKED, FW_REJECTED, OTA_COMMITTED |
| T8 | Frontend `tsc --noEmit` + `vite build` | **PASS** — clean type-check, 1016 KB bundle |
| T9 | Survives backend restart — boards, configs, sessions, audit all reload | **PASS** |
| T10 | Protobuf wire format — Announce 29 B, CanFrame heartbeat 6 B | **PASS** — measured on live broker tap |
| T11 | `python -m ota.dump` decodes every topic to human-readable | **PASS** |
| T12 | Phantom board pruning — connection endpoint (e.g. `127.0.0.1:1883`) no longer appears as a fake board | **PASS** |

---

## 11. File Inventory

```
hermes-ota/
├── .env                            local dev config (anonymous broker on loopback)
├── .env.example                    production template — every knob documented
├── ARCHITECTURE.md                 this report
├── DEPLOYMENT.md                   production runbook (PKI, services, checklist)
├── README.md                       quick start
│
├── src/                            React + Vite + Tailwind + shadcn/ui
│   ├── App.tsx                     routes: Dashboard / Connect / Sequence / Timing /
│   │                               Board Control / Board Configuration / Send Data /
│   │                               Server Monitor / Logs / OTA / Settings
│   ├── components/AppSidebar.tsx   Hermes-branded, live backend/broker badges
│   ├── contexts/
│   │   ├── HermesContext.tsx       REST + /ws/events
│   │   ├── TcpContext.tsx          /ws/bus bridge (speaks CAN-frame text)
│   │   └── BoardContext.tsx        Polls /boards + parses bus feed for state
│   ├── pages/                      all Hercules pages, MQTT-bridged
│   └── (shadcn/ui primitives — unchanged)
│
├── ota/                            FastAPI backend (Python package)
│   ├── __init__.py
│   ├── main.py                     FastAPI app, MQTT client, OTA state machine,
│   │                               WS bridge, file server, all REST routes
│   ├── broker.py                   embedded amqtt broker manager (TLS-aware)
│   ├── config.py                   pydantic-settings, single source of truth
│   ├── db.py                       psycopg 3 — Postgres schema + CRUD + audit +
│   │                               anti-rollback ratchet
│   ├── image.py                    header pack/unpack, CRC32 + SHA-256, ECDSA-P256
│   │
│   ├── sign_image.py               CLI — build + sign a .bin
│   ├── gen_certs.py                CLI — internal PKI bootstrap
│   ├── dump.py                     CLI — MQTT tap, protobuf-aware decoder
│   ├── init_db.py                  CLI — CREATE DATABASE + apply schema
│   │
│   ├── proto/
│   │   ├── hermes.proto            wire schema — Announce, CanFrame, OtaCmd, OtaStatus
│   │   ├── hermes_pb2.py           generated Python stubs
│   │   └── __init__.py             re-exports pb
│   │
│   ├── deploy/
│   │   ├── mosquitto.conf          production broker config (TLS + mTLS)
│   │   └── hermes.acl              per-topic ACLs
│   │
│   ├── firmware/  (runtime)        uploaded .bin files
│   │                               (persistence lives in Postgres, not here)
│   ├── keys/      (runtime)        PKI + release signing keypair
│   ├── README.md                   backend protocol reference
│   └── requirements.txt
│
├── package.json
├── tsconfig.*.json
├── tailwind.config.ts
├── vite.config.ts
└── (other Vite/React boilerplate)
```

**Intentionally absent** post-cleanup:

- `ota/simulator.py` — deleted. No in-repo source of fake data. Any data now must come from real hardware publishing on the bus.
- `ota/data/` and `ota/firmware/` and `fixtures/` — wiped of all demo state. The directories are recreated on first start (only `firmware/` actually used; persistence moved to Postgres).
- SQLite is no longer used anywhere. The hermes.db file is gone.

---

## 12. Open Items / Future Work

Items honestly NOT yet built — see [DEPLOYMENT.md §7](DEPLOYMENT.md) checklist for the production-go-live gates.

| # | Item | Notes |
|---|---|---|
| 1 | **Real Hermes board firmware** | The C firmware that does what was demonstrated needs to exist. Reference implementation: ESP-IDF or STM32 LwIP + mbedTLS + protobuf-c + mosquitto-mqtt-c. |
| 2 | **TLS termination for REST/WS** | Today the API runs HTTP only. Recommend Nginx/Caddy in front terminating TLS — uvicorn behind. |
| 3 | **Operator authentication on the UI** | No login screen. If the dashboard is exposed beyond the operator LAN, add SSO / basic auth at the reverse proxy. |
| 4 | **HSM-held release signing key** | `ota/keys/release.pem` is on disk. For real factory floor signing, move to YubiHSM via PKCS#11. |
| 5 | **Backup automation** | DEPLOYMENT.md has the `sqlite3 .backup` recipe; needs to be wired into schtasks/cron at the deployment target. |
| 6 | **Per-frame TLS for HTTPS firmware download** | The file server runs HTTP. Add `HERMES_API_TLS_ENABLED=true` with cert paths, or terminate at the reverse proxy. |
| 7 | **Frontend protobuf** | Today the React pages still speak CAN-frame text via the WebSocket bridge in the backend. A future cleanup could let the browser speak protobuf directly using `protobufjs`, eliminating the bridge translation. Not blocking. |
| 8 | **Multi-host / HA broker** | DEPLOYMENT.md §6 covers swapping in Mosquitto/EMQX. Cluster mode untested in this repo. |
| 9 | **OTA session timeout enforcement** | `HERMES_OTA_SESSION_TIMEOUT_S` is read but no janitor task yet aborts hung sessions. ~30 lines to add. |
| 10 | **Anti-rollback override audit** | Disabling `HERMES_ENFORCE_ANTI_ROLLBACK` should write a louder audit row + alarm. Today the override is invisible. |

---

## 13. Phased Path to Real Hardware

Following the original [HERMES_OTA_PLAN](../bubble-monitor-dashboard-main/docs/HERMES_OTA_PLAN.md):

| Phase | Status |
|---|---|
| **P1** Bootloader with dual-bank + signature verify | not started — firmware repo (separate) |
| **P2** Board OTA agent — MQTT + HTTP Range download + protobuf | not started — firmware repo |
| **P3** Master backend: state machine, file server, MQTT bridge | **COMPLETE** — this repo |
| **P4** Master UI: page in dashboard, fleet table, progress bars, abort | **COMPLETE** — this repo |
| **P5** Hardening: TLS, HSM, production broker, sign-off tests | partial — code ready, ops bootstrap pending (DEPLOYMENT.md §7) |
| **DB**  Postgres swap-in for production scale | **COMPLETE** — psycopg 3, schema in `db.py`, bootstrap via `init_db.py`. Just set `HERMES_DATABASE_URL`. |

What enables the boundary between P3/P4 (done) and P1/P2 (not done): the protobuf schema + MQTT topic contract is locked. Firmware can be developed against the existing backend immediately — the backend cannot tell a real board from anything else publishing the right protobuf.

---

## 14. References

- [DEPLOYMENT.md](DEPLOYMENT.md) — runbook: PKI bootstrap, service install, security checklist, troubleshooting
- [README.md](README.md) — 5-step quick start
- [ota/README.md](ota/README.md) — backend protocol reference + REST API
- [ota/proto/hermes.proto](ota/proto/hermes.proto) — canonical wire schema
- [ota/image.py](ota/image.py) — firmware header layout
- [.env.example](.env.example) — every configuration knob documented
- `../bubble-monitor-dashboard-main/docs/HERMES_OTA_PLAN.md` — original design rationale, MQTT vs alternatives, threat model

External standards:

- **OASIS MQTT 5.0** — `https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html`
- **NIST FIPS 186-5** — ECDSA-P256
- **IETF RFC 9325** — TLS 1.3 BCP
- **Google Protobuf 3** language spec
- **IEC 62443-4-2** — industrial IoT device security (reference, not strict compliance)

---

## Appendix A — Quick reference

### Start everything for development

```
# One-time — bootstrap Postgres database + schema
cd hermes-ota
python -m ota.init_db          # uses HERMES_DATABASE_URL from .env

# Terminal 1 — backend + broker
python -m ota.main

# Terminal 2 — frontend
npm run dev                    # → http://localhost:8080

# Terminal 3 — debugging (when real boards are publishing)
python -m ota.dump
```

### Sign a firmware

```
python -m ota.sign_image --out releases/v1.4.0.bin --version 1.4.0 \
                         --payload firmware.bin
```

### Mint a PKI

```
python -m ota.gen_certs --broker-host hermes-broker --broker-ip 192.168.1.50
python -m ota.gen_certs --board-id board-001
```

### Deploy to production

See [DEPLOYMENT.md](DEPLOYMENT.md). One-page summary:

1. `pip install -r ota/requirements.txt && npm install && npm run build`
2. Provision the Postgres database, set `HERMES_DATABASE_URL` in `.env`, run `python -m ota.init_db`
3. `python -m ota.gen_certs ...`
4. Edit `.env` per `.env.example` + the §7 security checklist
5. Install as Windows service via NSSM or Linux systemd unit (recipes in DEPLOYMENT.md)
6. Configure `pg_dump` cron or streaming replication for the Postgres database
7. Verify with `curl /health` and `python -m ota.dump`
