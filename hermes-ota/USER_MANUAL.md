# Embed I/O Monitoring — User Manual

A complete guide to every screen in the app.

## Getting Around

The left-hand **sidebar** is how you move between every screen in the app:

1. **Dashboard** — fleet overview
2. **Connect** — set up your CAN adapter connection
3. **Sequence** — start/stop sequencer channels, fleet-wide or per board
4. **Timing** — read/write the 6 timing-delay registers
5. **Board Control** — deep-dive into one board's channels, inputs, and outputs
6. **Board Configuration** — rename boards/signals and set up automations
7. **Provisioning** — assign a NodeID to a brand-new board
8. **Send Data** — manually send messages, generate test traffic, view live/historical data
9. **Logs** — raw message history
10. **OTA** — push firmware updates over the CAN bus
11. **Settings** — app preferences
12. **Alarms** — pinned separately at the bottom, with a red badge showing how many active alarms need attention

**Not everyone sees every page.** The menu adapts to your account's role:
- **Engineer** — sees everything.
- **Technician** — sees Dashboard, Connect, Sequence, Timing, Board Control, Board Configuration, Send Data, Logs, Alarms (no Provisioning, OTA, or Settings).
- **Operator** — sees only Dashboard, Logs, and Alarms.

The **top bar** always shows a bell icon with your most recent alarms (click one to jump straight to the Alarms page), a light/dark mode switch, and your account menu with **Log out**.

---

## Login & Sign Up

- **Login** asks for your Username and Password. Check **Remember me** to have the app fill these in automatically next time you open it on this PC.
- New users click **Sign up**, fill in Username/Email/Password, then click **Send verification code**. A 6-digit code is emailed to you — enter it within 5 minutes (there's a countdown shown, and a **Resend code** button if it expires) to finish creating the account.

---

## Dashboard

Your at-a-glance view of the whole fleet.

- A grid of tiles, one per board, each showing its name and a colored status dot.
- For real boards ("Node N"), each tile also shows 4 small dots for its channels (J11/J12/J5/J7) — green = idle, blue = running, amber = fault — plus a label if a channel is currently faulted.
- Use the **Search** box or the **state filter** dropdown (Running / Fault / Idle / Offline) to narrow down a large fleet.
- **Start All** / **Stop All** send a start/stop command to every discovered board and channel at once — handy for kicking off or halting the whole line in one click.
- **Click any tile** to jump straight into that board's detail view on the Board Control page.
- If no boards show up yet, connect your hardware first on the **Connect** page.

---

## Connect

This is where you set up the actual hardware link — do this first before using any other page.

1. Choose your adapter type from the **Protocol** dropdown: **USB-CAN Adapter** or **USB-CAN-FD Adapter** (pick whichever matches your actual hardware).
2. Click **Refresh** to scan for attached devices. Each detected device shows a "Ready" or "No Driver" badge.
   - If you see **"No Driver"**, you need to install the WinUSB driver first: run `zadig-2.9.exe` (on the Desktop) → Options → List All Devices → select your device → choose WinUSB → **Install Driver**. Then click Refresh again.
3. Click the device row to select it, then choose your **Channel** (CAN1 or CAN2) and **Bus Speed** (125k / 250k / 500k / 1M — 500 kbps is the usual default).
4. Click **Go ON Bus** at the bottom of the page. Once connected, you'll see live **TX**/**RX** packet counters and a frames-per-second reading.
5. Click **Go OFF Bus** any time to disconnect cleanly.

A few things worth knowing:
- The app does **not** auto-connect on startup — every time you open the app, come here and click **Go ON Bus** yourself.
- If the connection ever drops on its own, the app automatically retries within about half a second — you'll only see "Disconnected" if you click **Go OFF Bus** yourself.
- If you unplug and replug the adapter, click **Refresh** to detect it again.
- Don't run Waveshare's own CANFDToolPro tool at the same time as this app — only one program can hold the USB adapter open at once, and running both together will make neither work correctly.

Every other page in the app shows a small "Connected"/"Disconnected" badge that reflects this same connection.

---

## Sequence

Start and stop sequencer channels — either across many boards at once, or on one board individually.

**Fleet Command (left panel):**
- Pick a **Channel** (or "All channels") and a **Scope** (All boards / Online only / Running only / a specific list of NodeIDs you type in).
- **Start All** and **Stop All** each ask you to confirm before sending, then dispatch the command to every matching board at once. A toast tells you how many frames were sent and how fast.
- The **Live Event Feed** below shows the last 200 things that happened across the fleet in real time — who sent what, and what each board reported back. **Clear** just clears this on-screen list; it doesn't affect any board.

**Individual Board Control (right panel):**
- Pick a specific **Board** and **Channel**. You'll see its live state (Running / Fault / Idle), the three key registers (seq_cmd, flag, error), and how long it's been running.
- **Refresh** re-reads those registers right now.
- **Clear** resets a faulted board's flag/error registers back to zero and re-confirms — only enabled when there's actually a fault to clear.
- **Start**/**Stop** control just this one board+channel; Stop asks you to confirm since it will turn off all its outputs.
- **Recent Events** shows the same kind of live feed, filtered to just this board.

---

## Timing Configuration

Read and write the 6 timing-delay registers (cutter delay, tailend delay, threading on, suction off, YB delay, ack delay) that control each board's sequence behavior.

**Single Board Registers:**
1. Choose a **Board** and **Channel**.
2. Click **Read** to pull all 6 current values from the board (retries automatically if a register doesn't answer the first time, with a 10ms gap between each register request), or use the small per-row **Read** button for just one register.
3. Edit any value directly in the table — values must be whole numbers between 0 and 600 (the "ms" column shows what that equals in milliseconds, i.e. value × 10).
4. Click **Write** to push all changed values to the board (or per-row **Write** for just one). The app re-reads afterward to confirm the write actually took effect, and tells you how many registers were confirmed.
5. While a read/write is running, you'll see a progress line ("Reading 3/6 registers…") and a progress bar, and the other button is temporarily disabled so you can't accidentally start an overlapping operation.
6. If the board currently has an active sequence running, a warning banner appears — the board itself defers timing writes until it's idle, so stop the sequence first if a write doesn't seem to take.
7. You can also click **Import CSV** to load values for many boards at once from a spreadsheet export (columns: NodeID, Channel, cutter_delay, tailend_delay, threading_on, suction_off, yb_delay, ack_delay).

**Important note:** If Read/Write reports "no response" for every register on a USB-CAN-FD connection, this is very likely a hardware issue with the adapter's transmit side rather than the app — try Waveshare's own official tool's Send feature to check whether the same thing happens there.

**Global Write:**
1. Scroll down to the **Global Write** section. By default every online board and every register is pre-checked, so it's ready to use immediately with no setup.
2. Uncheck anything you don't want to include.
3. Click **Global Write** to push the values currently shown in the Single Board table out to every checked board. A progress bar and a per-board result list (✓ success / ✗ failed) show you exactly what happened, board by board.

---

## Board Control

The detailed "single board" screen — pick a board from the dropdown at the top and you'll see:

- **Channel Overview** — live state and running time for each of its 4 channels (J11/J12/J5/J7).
- **Digital Inputs** — a green/red badge per input showing HIGH/LOW right now.
- **Output Control** — a switch per output. **Important:** these outputs are broadcast fleet-wide — toggling a switch here (or using **On All**/**Off All**) affects every board on the bus at once, not just the one you have selected. This is a hardware/protocol limitation, not a bug.
- **Channel Control** — pick a channel and use **Start**/**Stop** to manually control just that board.
- **Recent Events** — the last 30 things logged for this specific board.

Clicking a board tile on the Dashboard takes you straight here with that board already selected.

---

## Board Configuration

Rename things and set up automation rules for a specific board.

1. Pick a board from the tiles at the top.
2. Give the board a friendly **Board Name**, and rename its 15 outputs and 4 inputs to whatever makes sense for your setup (e.g. "Cutter Motor" instead of "DO3").
3. Use **Add Automation** to create:
   - **Output Timer** — automatically turns an output ON, waits a set number of seconds, then turns it OFF (or vice versa). Can run automatically or be triggered manually.
   - **Input Rule** — when a chosen input goes HIGH or LOW, automatically set one or more outputs. Reverses automatically when the input goes back.
   - **Both** (linked) — combines the two: an input trigger that then runs a timed ON/OFF sequence on the outputs.
4. Everything you've configured for this board is listed under **Saved Automations**, where you can enable/disable, manually Run/Stop a timer, or delete any of them.

---

## Provisioning

*(Engineer role only.)* Used to assign a permanent NodeID to a brand-new board straight from the factory, before it can appear anywhere else in the app.

1. Click **Scan** — the app listens for about 3 seconds for any unprovisioned board announcing itself.
2. Click the board's UID chip that appears (or it's auto-selected if only one responds).
3. Enter the **NodeID** you want to give it and an optional **Label**, then click **Assign NodeID**.
4. The app automatically verifies the board acknowledged, rebooted, and came back online under its new NodeID — you'll see a live checklist and a final confirmation toast.
5. For provisioning many boards at once, use **Bulk Provision (CSV)** with a NodeID/Label spreadsheet — connect one un-provisioned board at a time and the app assigns them one by one.
6. **Factory Reset** wipes a board's NodeID and calibration back to factory defaults (asks for confirmation first) — use this if a board needs to be re-provisioned from scratch.

Every action here is recorded in the **Operations Log** at the bottom of the page.

---

## Send Data

A toolbox for manually sending messages and generating test traffic, plus viewing live and historical data.

- **Normal mode** — type a message in CAN (`ID#DATA`), HEX, DECIMAL, ASCII, or STRING format and click **Send**.
- **Traffic mode** — a simple generator: set an interval, burst size, message count, CAN ID pattern, and data pattern, then **Start**/**Stop** to flood the bus with test traffic.
- **CAN Loader mode** — a more advanced version of Traffic mode supporting multiple simultaneous generators, CAN FD frames, extended IDs, and a live frame preview of exactly what will be sent.
- **Live Stream** / **Received** — scrolling feeds of everything going across the bus, with Pause/Resume and Clear.
- **Graph** section — switch between a **Live** view (raw throughput, or a parsed sensor chart if you enable "Sensor" parsing) and a **History** view, where you can pick a board and a date range and click **Load** to pull past sensor readings from the database, with **Download** buttons for CSV exports (Sensors, Frames, IO-Log).

---

## Logs

A simple, searchable record of every raw message that has crossed the bus.

- Filter with the search box or the **all/rx/tx** buttons.
- **Pause**/**Resume** freezes the on-screen list without stopping data collection.
- **Export** downloads everything currently shown as a `.tsv` file.
- **Clear** empties the on-screen list.
- The app now keeps up to **5,000 entries** here before older ones are dropped, so it shouldn't feel like logs "disappear" during normal use.

---

## Alarms

The alert center for real problems: a board going offline, or the CAN connection itself dropping.

- A board is marked **offline** if no data has been received from it for about **3 seconds** — matched to when the board's data actually went quiet, not just whenever the app happens to notice.
- **Active Alarms** — anything currently unresolved, with how long ago it started. Click **Acknowledge** to mark it seen — it will reappear automatically if the same problem happens again.
- **Acknowledged** — a quieter history of alarms you've already dealt with. These clear on their own once the underlying problem is resolved.

---

## Settings

*(Engineer role only.)* App-wide preferences.

- **Logs Interval (seconds)** — controls how often board input/output activity gets batched and written to the log, instead of logging every single change the instant it happens. Enter a value and click **Save Settings** — it takes effect immediately, no restart needed (30 seconds is the default).
- **Dark Mode** — switches the app's color theme right away.
- The **Connection Defaults** fields (Default IP/Port/Timeout) and the **Auto-refresh / Auto-reconnect / Real-time Updates** switches on this page are placeholders reserved for a future release — they don't currently change any app behavior, so don't rely on them yet.

---

## OTA (Firmware Update over CAN)

*(Engineer role only.)* Push new firmware to a board directly over the CAN bus — no Wi-Fi or network needed.

1. Click **Browse…** and select a firmware file (`.elf` or `.bin`). If the file has an embedded version string, the **FW major**/**FW minor** fields fill in automatically.
2. Choose your **Target** — either **Broadcast (all boards)**, or untick that and enter/select a specific **Node ID**.
3. Click **Check Version** first if you want to see what firmware a board is currently running before overwriting it.
4. Click **Push Firmware** to start the update. You must be connected on the Connect page first.
5. Watch the phase indicator (Handshake → Sending → Verifying → Applying → Installed) and progress bar as the update runs.
6. The **Log** panel at the bottom shows a detailed, timestamped record of every step — useful if something fails and needs troubleshooting.

---

## Closing the App

- The app checks every few seconds that its window is still open.
- If the window is closed (or the browser tab/window is gone) for about **30 seconds**, the app shuts itself down completely — background process and database included.
- Simply switching to another tab or window for a short time will **not** shut the app down — only actually closing it does, and even then it takes up to ~30 seconds to fully clean up in the background.
- You may briefly see two `EmbedIOMonitoring.exe` entries in Task Manager while it's running — this is normal. One is a tiny launcher (under 2 MB, 0% CPU) and the other is the real app; it's still only one running copy of the app.
