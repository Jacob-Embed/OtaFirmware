# Embed I/O Monitoring

Windows desktop app for configuring, sequencing, and pushing firmware to a
fleet of CAN bus boards (each identified by a NodeID 1–100), over a USB-CAN
adapter. Ships as a single `.exe` with an embedded PostgreSQL — no separate
database install needed.

> For the full page-by-page manual (OTA protocol, provisioning, sequence
> control, timing config, troubleshooting) see [OTA_MANUAL.md](OTA_MANUAL.md).
> This file only covers getting the packaged exe running.

## Layout

```
hermes-ota/
├── src/             # React frontend (Vite + Tailwind + shadcn/ui)
├── ota/             # Python backend (FastAPI)
│   ├── main.py          ← FastAPI app, REST + WebSocket (/ws/bus, /ws/events)
│   ├── launcher.py       ← packaged-exe entry point (starts DB, opens browser)
│   ├── embedded_pg.py     ← manages the bundled portable PostgreSQL
│   ├── usb_can.py         ← USB-CAN-B adapter detection
│   └── seed_accounts.py   ← creates the default engineer/technician/operator logins
├── EmbedIOMonitoring.spec  # PyInstaller build spec
└── run_app.py              # dev entry point (same as launcher.py, unpackaged)
```

## Running the packaged exe (end users)

### 1. Prerequisites

- A distribution folder containing `EmbedIOMonitoring.exe` alongside its
  `.env`, `pgsql/`, `firmware/`, `keys/`, and `data/` folders — copy the whole
  folder together, not just the `.exe`.
- A **Waveshare USB-CAN-B adapter** (or another slcan/serial CAN adapter)
  plugged into a free USB port.

### 2. Install the adapter driver

Windows will usually show the adapter as **"No Driver"** the first time it's
plugged in — it needs a one-time WinUSB driver installed via **Zadig**:

1. Download Zadig from [zadig.akeo.ie](https://zadig.akeo.ie) (not bundled
   with this app — grab the latest `zadig-2.x.exe`).
2. Plug in the USB-CAN adapter.
3. Run `zadig-2.x.exe` → **Options → List All Devices**.
4. Select the USB-CAN device from the dropdown.
5. Choose **WinUSB** as the driver in the right-hand box.
6. Click **Install Driver** (or **Replace Driver**) and wait for it to finish.

This is a manual, one-time step per machine — the app does not install or
replace this driver itself. You'll confirm it worked in step 4 below (device
shows **Ready** instead of **No Driver**).

### 3. Launch the app

Double-click **`EmbedIOMonitoring.exe`**.

On first launch it will, in order:

1. Start the bundled PostgreSQL (`pgsql/` folder next to the exe) on
   `127.0.0.1:5433` — a dedicated port that won't collide with any real
   Postgres install on the machine. First run also creates the database.
2. Create the `embed_io_monitoring` schema if it doesn't exist yet.
3. Start the backend server on `http://127.0.0.1:8100`.
4. Open that URL automatically in Chrome/Edge "app mode" (a chromeless
   window, no tabs/address bar) — or a normal browser tab if neither is
   installed.

A console window stays open behind the app — leave it running; closing it
stops the backend. If something fails on startup (e.g. the database can't be
reached), you'll get a Windows error dialog explaining what to fix instead of
a silent crash.

### 4. Log in

Default seeded accounts (created by `ota/seed_accounts.py`, one per role):

| Username | Password | Role |
|---|---|---|
| `engineer` | `Embed@123` | Full access — including Provisioning, OTA, Settings |
| `technician` | `Embed@123` | Day-to-day operation, no Provisioning/OTA/Settings |
| `operator` | `Embed@123` | View-only — Dashboard, Logs, Alarms |

**Change these passwords** (via the Settings page, Engineer login) before
using this on a shared machine — these are fixed defaults meant only to get
you into the app the first time.

### 5. Connect to the CAN bus

Go to the **Connect** page:

1. Click **Refresh** to scan for adapters. Each one shows **Ready** (driver
   installed correctly) or **No Driver** (repeat step 2 above for that
   device).
2. Pick the device, choose **Channel** (CAN1 or CAN2 — whichever port you've
   wired to the bus) and **Bus Speed** (must match what the boards are
   configured for: 125k / 250k / 500k / 1 Mbps).
3. Click **Go ON Bus** — the status bar turns green ("ON BUS") and starts
   counting live traffic.

Your device/channel selection is remembered across restarts, so this is a
one-time setup per machine unless you change adapters.

From here:
- Brand-new, unprovisioned boards → **Provisioning** page (Engineer only) to
  assign a NodeID.
- Already-provisioned boards → **Sequence**, **Timing**, **Board Control**,
  and **OTA** (firmware push) all work once a board's NodeID has been seen on
  the bus.

See [OTA_MANUAL.md](OTA_MANUAL.md) for what every page does and the full OTA
push protocol/troubleshooting.

## Running from source (development)

```
# Frontend deps
npm install

# Backend deps
pip install -r ota/requirements.txt

# Point at a Postgres instance (local or via .env's HERMES_DATABASE_URL,
# default postgresql://postgres:postgres@127.0.0.1:5432/embed_io_monitoring)

# One-time: create the default accounts
python -m ota.seed_accounts

# Terminal 1 — backend + auto-open browser
python run_app.py

# Terminal 2 — frontend with hot reload
npm run dev
# → http://localhost:5173
```

## Building the exe

```
npm run build                                                        # frontend
python -m PyInstaller EmbedIOMonitoring.spec --noconfirm --distpath dist-exe
```

Copy the resulting `EmbedIOMonitoring.exe` into a distribution folder next to
its `pgsql/`, `.env`, `firmware/`, and `keys/` folders, then zip that whole
folder for sharing. See [OTA_MANUAL.md §10](OTA_MANUAL.md#10-packaging--deployment-for-whoever-buildsdistributes-the-exe)
for the packaging details (why the embedded Postgres uses port 5433, how
first-run init works, etc).
