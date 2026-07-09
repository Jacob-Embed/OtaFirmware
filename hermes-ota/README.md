# Hermes OTA Dashboard

OTA firmware-update system for the Hermes board over Ethernet.

**Transport split**: MQTT for control (small JSON messages), HTTPS for the firmware binary (large, with `Range` resume).
**Integrity**: per-image CRC32 + SHA-256, optional ECDSA-P256 signature.
**Safety**: simulated dual-bank + trial-boot flow that auto-reverts a bad image (R4).

Spun off from the Hercules CAN dashboard; reuses the same shadcn/ui look.

## Layout

```
hermes-ota/
├── src/             # React frontend (Vite + Tailwind + shadcn/ui)
│   ├── pages/HermesDashboard.tsx
│   ├── pages/HermesOta.tsx       ← the main page
│   ├── pages/HermesSettings.tsx
│   └── contexts/HermesContext.tsx
├── ota/             # Python backend
│   ├── main.py           ← FastAPI app, MQTT client, file server, WS
│   ├── broker.py         ← embedded amqtt broker
│   ├── image.py          ← header + sign/verify
│   ├── sign_image.py     ← CLI to build signed images
│   ├── simulator.py      ← board simulator (no hardware needed)
│   └── README.md         ← backend deep-dive
└── fixtures/        # built test images go here
```

## Quick start

```
# 1. Install
npm install
pip install -r ota/requirements.txt

# 2. Run the backend (terminal 1)
python -m ota.main
# → broker on :1883, REST + WS on :8100, file server on :8100/firmware/*

# 3. Run the UI (terminal 2)
npm run dev
# → http://localhost:5173 (sidebar: Dashboard, OTA, Settings)

# 4. Spin up a fake board (terminal 3)
python -m ota.simulator --id board-01

# 5. Build a test firmware (terminal 4)
python -m ota.sign_image --out fixtures/v1.3.0.bin --version 1.3.0 --size 16384

# 6. Open /ota, click "Load .bin", select fixtures/v1.3.0.bin,
#    select board-01, click "Start OTA". Watch the session
#    walk through INIT → READY → DOWNLOAD → VERIFY → COMMITTED.
```

Multiple boards: just start more simulators (`--id board-02`, …) — they appear in the UI within 2 s.

## What's verified

| Test | Description | Result |
|------|-------------|--------|
| T-OTA-01 | Happy path single board, 1.0.0 → 1.3.0 | **PASS** — full state-machine roundtrip; board reports new fw, trial cleared via CONFIRM |
| T-OTA-04 | Anti-rollback — push 0.5.0 to a board on 1.3.0 | **PASS** — `VERIFY-FAIL: rollback 0.5.0 < 1.3.0` |
| Frontend | `tsc --noEmit` + `vite build` | **PASS** — clean type-check, 392 KB JS bundle |

## See also

- `ota/README.md` — wire protocol and REST API reference
- `../bubble-monitor-dashboard-main/docs/HERMES_OTA_PLAN.md` — design rationale (MQTT vs alternatives, threat model, phased delivery plan)
