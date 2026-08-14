# Run Guide — Embed I/O Monitoring

Step-by-step guide to get the packaged `.exe` running on a Windows machine,
from an empty folder to being connected to the CAN bus. For what each page in
the app does and the OTA push protocol itself, see [OTA_MANUAL.md](OTA_MANUAL.md).

---

## 1. What you need before starting

- The distribution folder (received as a zip), containing:
  ```
  EmbedIOMonitoring.exe
  .env
  pgsql/          ← bundled portable PostgreSQL binaries
  data/           ← logs + embedded DB data (created/used at runtime)
  firmware/       ← uploaded/legacy firmware storage
  keys/           ← firmware signing keys
  ```
  Keep all of these together in the same folder — the exe looks for `pgsql/`
  and `.env` next to itself, not in a fixed system location.
- A **USB-CAN adapter** (Waveshare USB-CAN-B / CANalyst-II, or a generic
  serial/slcan CAN adapter) and a USB port.
- Administrator rights are **not** required to run the app, but installing
  the adapter driver (step 3) needs to go through a UAC prompt once.

---

## 2. Unpack

1. Extract the zip to a permanent location, e.g. `C:\EmbedIOMonitoring\`.
   Don't run it from inside the zip or from Downloads — the embedded
   database writes to `pgdata/` and `data/` next to the exe, so it needs a
   stable folder.
2. Do not rename or move `EmbedIOMonitoring.exe` away from its sibling
   folders (`pgsql/`, `.env`, etc.) afterwards.

---

## 3. Install the USB-CAN adapter driver (one-time, per machine)

Windows shows a brand-new USB-CAN adapter as **"No Driver"** — it needs a
WinUSB driver bound to it via **Zadig** before this app (or any python-can /
libusb-based tool) can talk to it directly.

1. Plug in the USB-CAN adapter.
2. Download **Zadig** from [zadig.akeo.ie](https://zadig.akeo.ie) — it's a
   small standalone `.exe`, not bundled with this app.
3. Run `zadig-2.x.exe`.
4. Menu: **Options → List All Devices** (the adapter usually doesn't show up
   under the default filtered list).
5. In the dropdown, select the USB-CAN device (shows as something like
   "USB-CAN" or the adapter's chip name — *not* your keyboard/mouse/webcam).
6. In the target-driver box on the right, choose **WinUSB**.
7. Click **Install Driver** (first time) or **Replace Driver** (if it
   currently shows a different driver like WinUSB from a different vendor
   ID, or libusbK).
8. Wait for "Driver Installation - Successfully installed driver".

You only need to do this once per machine per physical adapter — Windows
remembers the driver binding by USB VID/PID + port going forward. If you plug
the same adapter into a different machine, or a colleague uses a different
physical unit, redo this on that machine.

**Verify it worked**: you'll confirm this in step 5.2 below (the app's
Connect page shows the device as **Ready**, not **No Driver**).

---

## 4. Launch the app

Double-click **`EmbedIOMonitoring.exe`**.

A console window opens and prints its progress — **leave this window open**;
closing it shuts the whole app down (server + database).

What happens on a normal first launch, in order:

1. `Starting bundled PostgreSQL...` — the app finds `pgsql/` next to itself,
   and since no `HERMES_DATABASE_URL` is set in `.env`, runs `initdb` to
   create a fresh data directory (`pgdata/`, created next to the exe) and
   starts Postgres listening on `127.0.0.1:5433` — a dedicated port chosen
   specifically so it can never collide with a real system-wide Postgres
   install on the same machine. This step only happens once; every launch
   after that just starts the existing data directory.
2. `Bundled PostgreSQL ready on 127.0.0.1:5433`
3. The app creates the `embed_io_monitoring` database and schema if they
   don't exist yet.
4. `Embed I/O Monitoring starting — opening http://127.0.0.1:8100`
5. About 1.5s later, the app opens that URL automatically — in a chromeless
   Chrome/Edge "app mode" window if either browser is installed (looks like
   a native desktop app, no tabs or address bar), otherwise a normal browser
   tab.

**If something goes wrong here** (e.g. the bundled Postgres fails to start,
or no Postgres is reachable at all), you'll get a Windows error dialog box
explaining specifically what failed — it won't just silently exit. The most
likely cause is the distribution folder being incomplete (missing `pgsql/`)
or another process already holding port 5433 or 8100.

---

## 5. First login and Connect setup

### 5.1 Log in

Three accounts are seeded by default (same password, different roles):

| Username | Password | Can access |
|---|---|---|
| `engineer` | `Embed@123` | Everything — including Provisioning, OTA, Settings |
| `technician` | `Embed@123` | Connect, Sequence, Timing, Board Control/Config, Send Data, Logs, Alarms |
| `operator` | `Embed@123` | View-only — Dashboard, Logs, Alarms |

Change these from the **Settings** page (Engineer login only) before putting
this on a shared machine — they're fixed defaults meant only to get you in
the first time, not a real per-operator credential scheme.

### 5.2 Connect to the CAN bus

Go to the **Connect** page (left sidebar):

1. Click **Refresh**. Every attached adapter shows as either:
   - **Ready** — driver is correctly bound, you're good to go.
   - **No Driver** — go back to step 3 and run Zadig for that device.
2. Select the device, then set:
   - **Channel** — `CAN1` or `CAN2` (whichever physical port on the adapter
     you've wired to the actual bus).
   - **Bus Speed** — `125k` / `250k` / `500k` / `1 Mbps` — must match the
     boards' own configured bus speed, or nothing will decode.
3. Click **Go ON Bus**. The status bar at the bottom of the app turns green
   and reads "ON BUS", with a live TX/RX frame counter and fps.

Your adapter/channel/speed selection is saved and restored automatically —
both across page navigation and a full app restart — so this is normally a
one-time setup unless you switch adapters or channels.

To disconnect: **Go OFF Bus** on the same page.

---

## 6. What to do next

- **Brand-new board with no NodeID yet** → **Provisioning** page (Engineer
  only): discover its UID, assign a NodeID, verify it responds.
- **Board already has a NodeID** → it auto-appears in **Sequence**,
  **Timing**, **Board Control**, and **OTA**'s node pickers as soon as it's
  seen on the bus.
- **Push new firmware** → **OTA** page (Engineer only): load a `.elf`/`.bin`,
  pick broadcast or a single NodeID, click **Push Firmware**. Full protocol
  walkthrough and troubleshooting table in
  [OTA_MANUAL.md §7–9](OTA_MANUAL.md#7-step-3--pushing-firmware-the-actual-ota-process).

---

## 7. Shutting down / restarting

- Close the console window (or Ctrl+C in it) to stop the app — this cleanly
  stops the embedded Postgres too (`pg_ctl -m fast stop`).
- Relaunching `EmbedIOMonitoring.exe` reuses the existing `pgdata/` — no
  re-init, your accounts/config/boards/logs are all still there.
- If the app was killed hard (task manager, power loss) instead of closed
  normally, the next launch may take a few seconds longer as Postgres
  recovers, but no manual fix is normally needed.

---

## 8. Quick troubleshooting

| Symptom | What to do |
|---|---|
| Device shows "No Driver" on Connect | Run Zadig → WinUSB for that device (§3) |
| "No devices found" after Refresh | Adapter not plugged in, or plugged in after the app started — unplug/replug and Refresh again |
| App won't start / immediate error dialog | Check the distribution folder has `pgsql/`, `.env`, etc. next to the exe; check nothing else is using port 5433 or 8100 |
| Browser didn't open automatically | Manually open `http://127.0.0.1:8100` in any browser |
| Forgot password / locked out | Have someone with the `engineer` account reset it via Settings, or reseed accounts from source: `python -m ota.seed_accounts` (skips accounts that already exist — delete the user row first if you need to fully reset one) |
| Boards not showing up after going ON BUS | Confirm Channel (CAN1 vs CAN2) and Bus Speed match the boards' actual wiring/config |
| "USB:undefined" or a board's identity looks wrong | Make sure the board actually has a NodeID assigned — see Provisioning (§6) |

For OTA push failures specifically (RETRANSMIT, VERIFY FAILED, no READY
response, etc.), see the troubleshooting table in
[OTA_MANUAL.md §9](OTA_MANUAL.md#9-troubleshooting).
