# Embed I/O Monitoring — OTA & App Manual

This document explains how firmware gets pushed to boards over the CAN bus
(the core "OTA" process), what has to be true before you can do that, and a
short reference for every other page in the app so this manual can stand on
its own. Everything here reflects what the code actually does — CAN IDs,
command bytes, retry counts, and role restrictions are all pulled directly
from the source, not guessed.

---

## 1. What this app is

**Embed I/O Monitoring** is a Windows desktop app (packaged as a single
`.exe`) for configuring, sequencing, and updating firmware on a fleet of CAN
bus boards, each identified by a **NodeID (1–100)**.

There are two independent systems that both get called "OTA" in comments/docs
around the codebase — only one of them exists in the app today:

- **CAN-native OTA** (`/ota` page) — the real, current system. Reads a raw
  `.elf`/`.bin` firmware file client-side and streams it directly over the CAN
  bus to the board's bootloader. No server, no upload, no header wrapping.
  This is what the rest of this manual documents in detail.
- ~~Hermes/MQTT "Firmware Library"~~ — an older, server-upload-based OTA
  design referenced in a few code comments (and a leftover CAN-protocol
  bootloader design note); its UI pages (`HermesOta.tsx`, `ServerMonitor.tsx`)
  have been removed from the app. Ignore any mention of it elsewhere.

---

## 2. Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│  Browser (React + Vite SPA)                                      │
│  Always-mounted contexts: HermesContext, TcpContext,              │
│  BoardContext, OtaPushContext, SequenceContext                    │
└───────────────┬─────────────────────────────────┬────────────────┘
                │ REST (fetch, Bearer token)       │ WebSocket
                ▼                                  ▼
      ┌───────────────────┐              ┌───────────────────────┐
      │  FastAPI backend   │              │  /ws/bus  (CAN bridge) │
      │  (ota/main.py)     │              │  /ws/events            │
      └─────────┬──────────┘              └───────────┬────────────┘
                │                                      │
                ▼                                      ▼
      ┌──────────────────────┐             ┌─────────────────────────┐
      │ PostgreSQL             │             │ python-can (canalystii)  │
      │ (embedded, port 5433,  │             │   or plain pyserial       │
      │  or external via .env) │             └────────────┬─────────────┘
      └──────────────────────┘                            │
                                                            ▼
                                              ┌───────────────────────────┐
                                              │ USB-CAN-B adapter          │
                                              │ ↕ physical CAN bus          │
                                              │ boards (NodeID 1–100)      │
                                              └───────────────────────────┘
```

**Frontend** — React + Vite SPA. Either served statically by the FastAPI
backend (the packaged-exe path), run via `npm run dev` for local development,
or wrapped in a Tauri shell for a native build (`isTauri` checks
`window.__TAURI_INTERNALS__` and switches to native `invoke()` calls instead
of the WebSocket bridge where relevant). App-wide state deliberately lives in
a stack of **always-mounted React Contexts**, not page-local state, precisely
so an in-flight OTA push or a running sequence survives route navigation
instead of resetting or silently dying on unmount:

- `HermesContext` — auth/session, API base config, board list, the OTA
  firmware file (bytes + version, persisted to `localStorage`).
- `TcpContext` — the live CAN connection itself: opens the WebSocket to
  `/ws/bus` (or the Tauri native path), holds the raw frame feed and TX/RX
  counters, and the USB-CAN device/channel selection (persisted across
  restarts).
- `BoardContext` — per-board discovered state, relay outputs, input status.
- `OtaPushContext` — the OTA push state machine described in §7.
- `SequenceContext` — sequence control + live timing-register state.

**Backend** — a single FastAPI process (`ota/main.py`), run directly
(`python -m ota.main`) during development or bundled into the packaged exe.
Exposes:

- A REST API — auth, board list, config, timers/rules, audit log, transport/
  serial-link management, legacy firmware upload endpoints.
- `/ws/bus` — the actual CAN transport bridge. Opens either a `python-can`
  `canalystii` interface (the Waveshare USB-CAN-B adapter) or a raw
  pyserial/slcan connection, and relays frames to/from the browser as
  `ID#DATA` hex-text lines — the same wire format the frontend has always
  spoken, so swapping the transport under it needs no frontend changes.
  Blocking adapter calls run in a thread executor so they never stall the
  backend's asyncio event loop; one browser session owns the adapter
  exclusively until it disconnects.
- `/ws/events` — a general event stream to the UI.
- An MQTT broker/client (`amqtt` + `paho-mqtt`) is still present in the
  backend module from an earlier MQTT-based design — it's vestigial, not
  part of the current CAN-only flow the frontend actually uses.

**Database** — PostgreSQL. Either the app's own embedded/portable instance
(`ota/embedded_pg.py`, see §10) or an external one pointed at via `.env`'s
`HERMES_DATABASE_URL`. Stores accounts, board config, timers/rules, and the
audit log.

**Hardware transport** — `python-can` (canalystii backend) for the real
USB-CAN-B adapter, or plain pyserial for a generic serial/slcan adapter —
whichever the operator picks on the Connect page (§5).

---

## 3. App map (every page)

| Page | Route | Role required | Purpose |
|---|---|---|---|
| Dashboard | `/` | Everyone | Landing/overview page |
| Connect | `/connect` | Engineer, Technician | Choose CAN adapter/channel/bus speed and go on/off bus |
| Sequence | `/sequence` | Engineer, Technician | Start/Stop board sequences, live register readout, event log |
| Timing | `/timing` | Engineer, Technician | Read/write the 6 timing config registers per board+channel |
| Board Control | `/board-control` | Engineer, Technician | Toggle relay outputs, view input status |
| Board Configuration | `/board-config` | Engineer, Technician | Per-board static config |
| Provisioning | `/provisioning` | **Engineer only** | Assign a NodeID to a fresh/unconfigured board |
| Send Data | `/send-data` | Engineer, Technician | Manually send a raw CAN frame |
| Logs | `/logs` | Everyone | Full send/receive traffic log |
| Board Logs | `/board-logs` | Everyone | Output/input state-change history |
| **OTA** | **`/ota`** | **Engineer only** | **Push firmware over CAN — this manual's main topic** |
| Alarms | `/alarms` | Everyone | Active/acknowledged board alarms |
| Settings | `/settings` | **Engineer only** | App settings |

Three role tiers (`src/lib/roles.ts`), enforced both in the sidebar and at the
route level (typing a URL directly doesn't bypass it):

- **Engineer** — full access to everything, including Provisioning, OTA, and Settings.
- **Technician** — day-to-day operation (Connect, Sequence, Timing, Board
  Control/Config, Send Data, Logs, Alarms) but **not** Provisioning, OTA, or
  Settings.
- **Operator** — view-only: Dashboard, Logs, Alarms.

If a login has no role claim at all, it's treated as Operator (least
privilege), not given full access.

---

## 4. Prerequisites before you can push OTA

In order, all of these have to be true:

1. **Logged in as Engineer.** OTA is gated to Engineer only (`/lib/roles.ts`).
2. **A USB-CAN-B adapter physically connected**, with its driver installed.
   If Windows shows it as "No Driver" on the Connect page, run
   `zadig-2.9.exe` (Desktop) → Options → List All Devices → select the
   device → WinUSB → Install Driver. This is a manual, one-time step — the
   app does not attempt to install/replace this driver itself.
3. **On the CAN bus** — connected via the Connect page (§5 below), the
   correct channel (CAN1 vs CAN2) and bus speed selected.
4. **The target board(s) already have a NodeID assigned.** A brand-new board
   doesn't have one yet — that's what the Provisioning wizard (§6) is for.
   OTA addresses boards by NodeID (or broadcasts to all of them); it can't
   target an unprovisioned board.
5. **A firmware image** — a `.elf` or `.bin` file for the target hardware.

---

## 5. Step 1 — Connect to the CAN bus

Page: **Connect** (`/connect`)

1. Protocol is fixed to **USB-CAN Adapter** (the only supported transport —
   MQTT/TCP options were removed; this is a CAN-only app now).
2. Click **Refresh** to scan for attached adapters (calls the backend's
   `/serial/detect` endpoint). Each detected device shows as **Ready** (driver
   OK) or **No Driver** (needs Zadig, see §4.2).
3. Pick the device, then choose:
   - **Channel** — CAN1 (H, S, L) or CAN2 (H, G, L). This is which physical
     port on the USB-CAN-B adapter you've wired to the bus.
   - **Bus Speed** — 125k / 250k / 500k / 1 Mbps. Must match what the boards
     themselves are configured for.
4. Click **Go ON Bus**. The status bar at the bottom turns green ("ON BUS")
   and starts counting live TX/RX frames and fps.
5. To disconnect: **Go OFF Bus**.

Your device/channel selection and connection state are **persisted across
both page navigation and a full app restart** (stored in `localStorage`) —
you won't need to re-pick CAN2 every time you reopen the app.

---

## 6. Step 2 (only for brand-new boards) — Provisioning

Page: **Provisioning** (`/provisioning`, Engineer only)

Assigns a NodeID to a board that doesn't have one yet, using a UID-based
discover/assign scheme (not a fixed address command) — SRS ESS-ENG-SRS-003
§6.9/§7.5:

Wire protocol, CAN ID `0x7F0` (host→board, `PROV_CMD`) / `0x7F1`
(board→host, `PROV_ACK`):

| Step | Command | Bytes | Response |
|---|---|---|---|
| Discover | `0xA4` | `[round_nonce]` | `0xA7 DISCOVER_RESP [uid0..3]` |
| Assign | `0xA5` | `[uid0..3][new_id]` | `0xA6 ASSIGN_ACK` or `0xA8 ASSIGN_NAK [reason]` |
| Factory reset | `0xA9` | `[target_node_id]` | `0xAA RESET_ACK` or `0xAB RESET_NAK` |

`ASSIGN_NAK` reasons: `0x01` = out of range, `0x02` = flash write failed.

A 3rd wizard step ("Verify") reuses the sequencer register channel
(`0x200+N` / `0x180+N`) — a `READ_REQUEST` that gets *any* reply confirms the
board is actually answering on its newly-assigned NodeID.

Once a board has a NodeID, it shows up automatically (auto-discovered from
live traffic) in Sequence, Timing, and OTA's node pickers.

---

## 7. Step 3 — Pushing firmware (the actual OTA process)

Page: **OTA** (`/ota`, Engineer only)

### 6.1 Load the firmware file

Click **Browse…**, pick a `.elf` or `.bin`.

- If it's an **ELF**, the app extracts the flat binary itself client-side
  (walks the ELF program headers, pulls out every `PT_LOAD` segment, and lays
  them out in memory order) — no separate `objcopy` step needed. Only 32-bit,
  little-endian ELFs are supported (this is Cortex-M firmware); 64-bit or
  big-endian ELFs are rejected with an error.
- The image is padded with `0xFF` to a multiple of 6 bytes (the CAN chunk
  payload size) if it isn't already.
- **FW major/minor** auto-fill from a `Firmware: vX.Y.Z` banner string inside
  the file itself, if present (re-read from disk fresh at push time, not
  cached) — otherwise enter them manually. Both fields stay editable either way.

### 6.2 Pick a target

- **Broadcast (all boards)** — pushes to every board on the bus at once.
- **Single node** — enter a NodeID (1–100), or click one of the quick-pick
  buttons for any NodeID already seen on the bus.

### 6.3 Push Firmware

Clicking **Push Firmware** runs this exact sequence (all confirmed against
`can_gui.py`, the validated reference tool — not just the written SRS spec):

**a) INIT handshake (round 1)** — `TX 0x600 OTA_CTRL`: `[0x10 INIT][target][0xFF][fw_major][fw_minor][chunks_hi][chunks_lo]`.
Board replies `0x11 READY` on `0x580+NodeID`. For a single-node push this
retries up to **3 attempts** on a missing/rejected reply (board busy, a
dropped frame — both treated as transient, not fatal) before giving up.

- If the reply says it's already the bootloader (`fw_major == 0`), skip to (c).
- If it's the running app, the tool sends **START** (reboots it into the
  bootloader) and waits 1s, then does **INIT round 2** targeting the
  bootloader. If round 2 still isn't talking to a bootloader, the push aborts.

**b) START (erase Slot B)** — `[0x12 START][target]`, then waits 3s for the
erase to complete.

**c) Chunk streaming** — `TX 0x6FF OTA_DATA`: `[chunk_idx_hi][chunk_idx_lo][6 bytes payload]`,
one chunk every **2 ms** (~500 fps sustained). This pacing is deliberate —
an earlier faster rate (~3200 fps, 16-chunk bursts) reliably overran the
board's own flash-write throughput and silently lost the back half of every
transfer, confirmed by the board's own CHUNK_ACK counter stalling well short
of 100% on every retry. After each chunk it checks for a `0x14 RETRANSMIT`
request and rewinds to the requested index if one arrives.

**d) END** — `[0x15 END][target]`. Board replies `0x13 CHUNK_ACK`:
`[last_good_chunk_hi/lo][error_count]`.

**e) VERIFY** — `[0x16 VERIFY][target][total_chunks_hi/lo][crc16_hi/lo]`
(CRC16-CCITT of the full padded image). Board replies `0x17 VERIFY_RESP`:
pass/fail + reason (`1`=CRC mismatch, `2`=chunk count mismatch) + the board's
own computed CRC.

If START→chunks→END→VERIFY doesn't come back PASS (including a VERIFY
timeout — chunk loss the board never even saw sometimes only surfaces here),
the **whole cycle retries up to 3 times** — it's idempotent, since START
re-erases Slot B every time.

**f) APPLY** — `[0x18 APPLY][target]`. Board copies Slot B → Slot A and
reboots. The app waits 3s, then re-queries the installed version (same
INIT-based check as "Check Version", up to **5 attempts** since a reboot can
take longer than one 2s window) and displays what's actually running
post-update — not just an assumption that APPLY worked.

### 6.4 Check Version (standalone)

Sends the same INIT-based query without doing a push — useful to confirm
what's currently running (app vs bootloader, and its version) before
deciding whether a push is even needed.

### 6.5 Broadcast vs single-node differences

Broadcast pushes don't retry INIT and don't wait for one specific node's
CHUNK_ACK/VERIFY_RESP — it's a fixed listening window (`collectAny`, 1.5–2s)
that logs whatever every board that answers reports, since there's no single
"the" response to a broadcast.

---

## 8. Protocol reference — CAN IDs & commands

| CAN ID | Direction | Purpose |
|---|---|---|
| `0x600` | host → board(s) | `OTA_CTRL` — every control command below |
| `0x6FF` | host → board(s) | `OTA_DATA` — firmware chunk payload |
| `0x580 + NodeID` | board → host | `OTA_RESP` — response, addressed per-node even though the request went out broadcast-style on `0x600` |
| `0x7F0` | host → board(s) | `PROV_CMD` — provisioning (discover/assign/reset) |
| `0x7F1` | board → host | `PROV_ACK` |
| `0x200 + NodeID` | host → board | Sequence/timing register write / read-request |
| `0x180 + NodeID` | board → host | Sequence/timing register event / read-response |
| `0x280 + NodeID` | board → host | Input-status heartbeat |
| `0x100` | host → board(s) | Broadcast relay/output control (shared, fleet-wide) |

OTA command bytes (`OTA_CTRL`, all on `0x600`):

| Byte | Name | Meaning |
|---|---|---|
| `0x10` | INIT | Start/query a handshake |
| `0x11` | READY | (response) handshake accepted |
| `0x12` | START | Erase Slot B |
| `0x13` | CHUNK_ACK | (response) last good chunk + error count |
| `0x14` | RETRANSMIT | (response) board is requesting a specific chunk again |
| `0x15` | END | Transfer complete, request verification |
| `0x16` | VERIFY | Ask board to verify CRC/chunk count |
| `0x17` | VERIFY_RESP | (response) pass/fail |
| `0x18` | APPLY | Commit Slot B → Slot A and reboot |

Broadcast target byte: `0xFF`. Otherwise the target byte is the NodeID (1–100).

---

## 9. Troubleshooting

| Symptom | Likely cause |
|---|---|
| "No READY response after 3 attempts" | Board offline, wrong NodeID, or wrong CAN channel selected on Connect |
| "READY: REJECTED (reason=N)" retried and still fails | Board genuinely busy (e.g. running a sequence) or a real hardware-type mismatch |
| "Still talking to the app after a reboot attempt" | Board didn't actually reboot into its bootloader after START |
| RETRANSMIT logged mid-transfer | Normal — an isolated dropped frame, automatically recovered, not a failure |
| VERIFY FAILED / no VERIFY_RESP | Whole push retries automatically (up to 3x) — chunk loss the board never flagged in real time can only surface here |
| Push says success but board didn't respond post-reboot | Board may still be booting — use "Check Version" once it's back, rather than assuming APPLY silently failed |
| "No devices found" on Connect | USB-CAN-B not plugged in, or driver not installed — see Zadig step in §4.2 |
| Device shows "No Driver" | Run `zadig-2.9.exe` on Desktop → WinUSB → Install Driver for that device |

---

## 10. Packaging & deployment (for whoever builds/distributes the exe)

The whole app ships as a single Windows executable with **no separate
PostgreSQL install required**:

- `EmbedIOMonitoring.spec` — PyInstaller onefile build spec. Frontend is a
  separately-built Vite/React bundle (`npm run build`) served by the bundled
  FastAPI backend.
- `ota/embedded_pg.py` — manages a portable, bundled PostgreSQL instance:
  - Only activates if a `pgsql/` folder (portable binaries, no installer)
    sits next to the `.exe` **and** the user hasn't pointed `.env` at their
    own database via `HERMES_DATABASE_URL`.
  - Runs on a dedicated port **5433** (not the standard 5432) so it never
    collides with any real system-wide Postgres install.
  - First run: `initdb` creates the data directory (loopback-only,
    trust-auth — this instance is never reachable off `127.0.0.1`, so a
    password buys nothing here), then creates the `embed_io_monitoring`
    database.
  - Subsequent runs: `pg_ctl start` against the existing data directory.
  - Shut down cleanly via `pg_ctl -m fast stop`.
- `ota/launcher.py` — the actual entry point: starts embedded Postgres (if
  applicable), starts the FastAPI/uvicorn server, and opens the default
  browser to the app's URL automatically.

To rebuild and redeploy after a code change:
1. `npm run build` (frontend)
2. `python -m PyInstaller EmbedIOMonitoring.spec --noconfirm --distpath dist-pyi-out`
3. Copy the resulting `EmbedIOMonitoring.exe` to the distribution folder
   (alongside its `pgsql/`, `pgdata/`, `.env`, `firmware/`, `keys/` etc.)
4. Zip the distribution folder for sharing.
