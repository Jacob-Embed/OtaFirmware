Embed Square Solutions Pvt. Ltd.

# SYSTEM REPORT

## Embed I/O Monitoring App

### User Manual — Complete Guide to Every Screen

| | |
|---|---|
| Document ID | ESS-ENG-APP-016 |
| Revision | Rev. 1.2 |
| Status | Released |
| Classification | Internal |
| Document Type | User Manual |
| Department | Software Team |
| Author | Embed Square Solutions — Software Team |
| Effective Date | 14-08-2026 |
| Next Review Date | 14-02-2027 |

Prepared By / Reviewed By / Approved By

| Prepared By | Reviewed By | Approved By |
|---|---|---|
| | | |

© 2026 Embed Square Solutions Pvt. Ltd. All rights reserved. This document contains proprietary and confidential information.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 1

---

## Document Control

| | |
|---|---|
| Document Title | Embed I/O Monitoring App — User Manual |
| Document ID | ESS-ENG-APP-016 |
| Revision | Rev. 1.2 |
| Document Type | User Manual |
| Department | Software Team |
| Classification | Internal |
| Document Owner | Software Team Lead |
| Primary Author | Embed Square Solutions — Software Team |
| Review Authority | Hardware & Software Team Leads |
| Approval Authority | Engineering Manager |
| Effective Date | 14-08-2026 |
| Next Review Date | 14-02-2027 |
| Related Documents | ESS-ENG-APP-014 (Embed I/O Monitoring — System Reference), ESS-ENG-APP-015 (Embed I/O Monitoring — OTA & CAN Integration) |

### Revision History

| SR No. | Revision | Date | Updated By | Details of Change |
|---|---|---|---|---|
| 1 | Rev. 1.0 | 13-08-2026 | Software Team | Initial release — documents recent changes to app shutdown behaviour, alarm timing, Read/Write on the Timing Configuration page, Global Write, Logs Interval, and USB-CAN-FD adapter handling. |
| 2 | Rev. 1.1 | 13-08-2026 | Software Team | Expanded from a recent-changes note into a complete user manual covering every screen: Getting Around, Login & Sign Up, Dashboard, Connect, Sequence, Timing Configuration, Board Control, Board Configuration, Provisioning, Send Data, Logs, Alarms, Settings, OTA, and Closing the App. |
| 3 | Rev. 1.2 | 14-08-2026 | Software Team | Added Kvaser CAN adapter support (Connect page); channel connectors renamed J5/J7 → J9/J10 fleet-wide to match the current schematic; board tiles and selectors now show the operator-assigned Board Configuration name instead of the raw NodeID everywhere; Board Control's Channel Overview gained a DO1/DO2/DO3 status column and a new Heartbeat Period control (read/write per-board heartbeat interval, with an offline-threshold safety warning); Timing Configuration's Read/Write now use a single bit-packed CAN frame per channel instead of six, plus a new "All Channels" broadcast-write option; Provisioning gained a "Scan Bus" control for a heartbeat-independent fleet device count; login sessions no longer expire; Login/Sign Up gained a show/hide password toggle; a discovered board no longer disappears from the fleet after going silent — it now stays listed as offline; fixed a bug where a board's saved name could be silently wiped on a later login. |

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 2

---

## Table of Contents

1. Executive Summary
2. Getting Around
3. Login & Sign Up
4. Dashboard
5. Connect
6. Sequence
7. Timing Configuration
8. Board Control
9. Board Configuration
10. Provisioning
11. Send Data
12. Logs
13. Alarms
14. Settings
15. OTA (Firmware Update over CAN)
16. Closing the App

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 3

---

## 1. Executive Summary

This manual is a complete guide to every screen in the Embed I/O Monitoring desktop application. It covers navigation and role-based access, account login, and each functional page — Dashboard, Connect, Sequence, Timing Configuration, Board Control, Board Configuration, Provisioning, Send Data, Logs, Alarms, Settings, and OTA — followed by the app's shutdown behaviour. Each section describes what the screen is for and how to use it day to day.

This revision adds native support for Kvaser CAN adapters alongside the existing Waveshare adapters, aligns the channel connector naming with the current board schematic, and makes boards and their custom names behave consistently and persistently across the app. It also introduces a faster single-frame protocol for reading/writing all six timing registers at once, a per-board heartbeat interval control, and a combined Ping+Discover fleet scan on the Provisioning page.

## 2. Getting Around

The left-hand sidebar is how you move between every screen in the app:

1. Dashboard — fleet overview
2. Connect — set up your CAN adapter connection
3. Sequence — start/stop sequencer channels, fleet-wide or per board
4. Timing — read/write the 6 timing-delay registers
5. Board Control — deep-dive into one board's channels, inputs, and outputs
6. Board Configuration — rename boards/signals and set up automations
7. Provisioning — assign a NodeID to a brand-new board
8. Send Data — manually send messages, generate test traffic, view live/historical data
9. Logs — raw message history
10. OTA — push firmware updates over the CAN bus
11. Settings — app preferences
12. Alarms — pinned separately at the bottom, with a red badge showing how many active alarms need attention

Not everyone sees every page. The menu adapts to the account's role:

- **Engineer** — sees everything.
- **Technician** — sees Dashboard, Connect, Sequence, Timing, Board Control, Board Configuration, Send Data, Logs, Alarms (no Provisioning, OTA, or Settings).
- **Operator** — sees only Dashboard, Logs, and Alarms.

The top bar always shows a bell icon with the most recent alarms (click one to jump straight to the Alarms page), a light/dark mode switch, and the account menu with Log out.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 4

---

## 3. Login & Sign Up

- **Login** asks for Username and Password. Check **Remember me** to have the app fill these in automatically next time the app is opened on this PC. A small eye icon next to the password field shows/hides what's typed, in case it needs checking.
- New users click **Sign up**, fill in Username/Email/Password, then click **Send verification code**. A 6-digit code is emailed — enter it within 5 minutes (a countdown is shown, with a **Resend code** button if it expires) to finish creating the account. The password field here has the same show/hide eye icon.
- Once logged in, the session stays signed in indefinitely — there's no forced re-login after a few days. Logging out (or unchecking "Remember me" on next login) is the only way to end a session.

## 4. Dashboard

The at-a-glance view of the whole fleet.

- A grid of tiles, one per board, each showing its **name** — the one set on the Board Configuration page, or its raw NodeID if it hasn't been named yet — and a colored status dot.
- For real boards ("Node N"), each tile also shows 4 small dots for its channels (**J11/J12/J9/J10**) — green = idle, blue = running, amber = fault — plus a label if a channel is currently faulted.
- Use the **Search** box or the **state filter** dropdown (Running / Fault / Idle / Offline) to narrow down a large fleet.
- **Start All** / **Stop All** send a start/stop command to every discovered board and channel at once — handy for kicking off or halting the whole line in one click.
- Click any tile to jump straight into that board's detail view on the Board Control page.
- If no boards show up yet, connect the hardware first on the Connect page.
- Once a board has been seen on the bus at least once, it stays listed on the Dashboard from then on — if it goes quiet it's shown as offline, it does not disappear from the fleet.

## 5. Connect

This is where the actual hardware link is set up — do this first before using any other page.

1. Choose the adapter type from the **Protocol** dropdown: **USB-CAN Adapter**, **USB-CAN-FD Adapter**, or **Kvaser CAN Adapter** (pick whichever matches the actual hardware).
2. Click **Refresh** to scan for attached devices. Each detected device shows a "Ready" or "No Driver" badge.
   - For a USB-CAN or USB-CAN-FD (Waveshare-family) adapter showing "No Driver": run `zadig-2.9.exe` (on the Desktop) → Options → List All Devices → select the device → choose WinUSB → Install Driver. Then click Refresh again.
   - For a **Kvaser** adapter showing "No Driver": this is a different driver family — install Kvaser's own driver package ("Kvaser Drivers for Windows", from kvaser.com) instead. Run the installer, then unplug/replug the adapter and click Refresh again.
3. Click the device row to select it, then choose the **Channel** and **Bus Speed** (125k / 250k / 500k / 1M — 500 kbps is the usual default).
4. Click **Go ON Bus** at the bottom of the page. Once connected, live TX/RX packet counters and a frames-per-second reading appear.
5. Click **Go OFF Bus** any time to disconnect cleanly.

A few things worth knowing:

- The app does not auto-connect on startup — every time the app is opened, come here and click Go ON Bus to start a session.
- If the connection ever drops on its own, the app automatically retries within about half a second — "Disconnected" is only shown after clicking Go OFF Bus manually.
- After unplugging and replugging the adapter, click Refresh to detect it again.

**Important Note:** Do not run Waveshare's own CANFDToolPro tool (or Kvaser's CanKing) at the same time as this app — only one program can hold the USB adapter open at once, and running both together will make neither work correctly.

Every other page in the app shows a small "Connected"/"Offline" badge that reflects this same connection.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 5

---

## 6. Sequence

Start and stop sequencer channels — either across many boards at once, or on one board individually.

**Fleet Command (left panel):**

- Pick a **Channel** (J11 / J12 / J9 / J10, or "All channels") and a **Scope** (All boards / Online only / Running only / a specific list of NodeIDs typed in).
- **Start All** and **Stop All** each ask for confirmation before sending, then dispatch the command to every matching board at once. A toast reports how many frames were sent and how fast.
- The **Live Event Feed** below shows the last 200 things that happened across the fleet in real time — who sent what, and what each board reported back. Clear only clears this on-screen list; it doesn't affect any board.

**Individual Board Control (right panel):**

- Pick a specific **Board** — shown by its Board Configuration name if it has one — and **Channel**. Live state (Running / Fault / Idle), the three key registers (seq_cmd, flag, error), and how long it's been running are all shown.
- **Refresh** re-reads those registers right now.
- **Clear** resets a faulted board's flag/error registers back to zero and re-confirms — only enabled when there's actually a fault to clear.
- **Start**/**Stop** control just this one board+channel; Stop asks for confirmation since it will turn off all its outputs.
- **Recent Events** shows the same kind of live feed, filtered to just this board.

## 7. Timing Configuration

Read and write the 6 timing-delay registers (cutter delay, tailend delay, threading on, suction off, YB delay, ack delay) that control each board's sequence behavior.

**Single Board Registers:**

1. Choose a **Board** (shown by name if set) and **Channel** (J11 / J12 / J9 / J10).
2. Click **Read** to pull all 6 current values from the board in a single request — one bit-packed CAN frame carries all six registers for the channel at once, instead of six separate ones, so a read completes noticeably faster than before. Use the small per-row **Read** button for just one register instead.
3. Edit any value directly in the table — values must be whole numbers between 0 and 600 (the "ms" column shows what that equals in milliseconds, i.e. value × 10).
4. Click **Write** to push all changed values to the board in one frame (or per-row Write for just one). The app re-reads afterward to confirm the write actually took effect, and reports how many channels were confirmed.
5. Tick **All Channels** next to the channel selector to broadcast the currently-shown values to all 4 channels of the board in one Write, or to Read each of the 4 channels in turn and display them one at a time.
6. While a read/write is running, a progress line appears (e.g. "Reading 3/6 registers…") with a progress bar, and the other button is temporarily disabled so an overlapping operation can't accidentally start.
7. If the board currently has an active sequence running, a warning banner appears — the board itself defers timing writes until it's idle, so stop the sequence first if a write doesn't seem to take.
8. Use **Import CSV** to load values for many boards at once from a spreadsheet export (columns: NodeID, Channel, cutter_delay, tailend_delay, threading_on, suction_off, yb_delay, ack_delay).

**Important Note:** If Read/Write reports "no response" for every register on a USB-CAN-FD connection, this is very likely a hardware issue with the adapter's transmit side rather than the app — try Waveshare's own official tool's Send feature to check whether the same thing happens there.

**Global Write:**

1. Scroll down to the Global Write section. By default every online board and every register is pre-checked, so it's ready to use immediately with no setup.
2. Uncheck anything not wanted.
3. Click **Global Write** to push the values currently shown in the Single Board table out to every checked board. A progress bar and a per-board result list (✓ success / ✗ failed) show exactly what happened, board by board.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 6

---

## 8. Board Control

The detailed "single board" screen — pick a board from the dropdown at the top (shown by its Board Configuration name if it has one) to see:

- **Channel Overview** — live state, running time, and a **DO1/DO2/DO3** status indicator for each of its 4 channels (J11/J12/J9/J10). The three dots reflect the channel's overall run/fault state together — the CAN protocol doesn't expose each output's state individually — coloured the same as the channel's state.
- **Digital Inputs** — a green/red badge per input showing HIGH/LOW right now.
- **Output Control** — a switch per output. **Important:** these outputs are broadcast fleet-wide — toggling a switch here (or using On All/Off All) affects every board on the bus at once, not just the one selected. This is a hardware/protocol limitation, not a bug.
- **Channel Control** — pick a channel and use Start/Stop to manually control just that board.
- **Heartbeat Period** — read and set how often this board sends its input-status heartbeat (50–60,000 ms; 400 ms is the firmware default). A written value is saved to the board's flash and survives a reboot. If a period is set higher than the app's offline-detection threshold, a warning appears with a one-click **Raise threshold** option, so the board isn't mistakenly marked offline just for having a longer heartbeat.
- **Recent Events** — the last 30 things logged for this specific board.

Clicking a board tile on the Dashboard takes you straight here with that board already selected.

## 9. Board Configuration

Rename things and set up automation rules for a specific board.

1. Pick a board from the tiles at the top.
2. Give the board a friendly **Board Name**, and rename its 15 outputs and 4 inputs to whatever makes sense for the setup (e.g. "Cutter Motor" instead of "DO3"). This name is what shows up in place of the raw NodeID everywhere else in the app — Dashboard, Sequence, Timing Configuration, Board Control, and OTA.
3. Use **Add Automation** to create:
   - **Output Timer** — automatically turns an output ON, waits a set number of seconds, then turns it OFF (or vice versa). Can run automatically or be triggered manually.
   - **Input Rule** — when a chosen input goes HIGH or LOW, automatically set one or more outputs. Reverses automatically when the input goes back.
   - **Both** (linked) — combines the two: an input trigger that then runs a timed ON/OFF sequence on the outputs.
4. Everything configured for this board is listed under **Saved Automations**, where automations can be enabled/disabled, manually Run/Stop (for timers), or deleted.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 7

---

## 10. Provisioning

*(Engineer role only.)* Used to assign a permanent NodeID to a brand-new board straight from the factory, before it can appear anywhere else in the app.

1. Click **Scan** — the app listens for about 3 seconds for any unprovisioned board announcing itself.
2. Click the board's UID chip that appears (or it's auto-selected if only one responds) — a green check and a confirmation line show exactly which UID is selected for assignment.
3. Enter the **NodeID** to assign and an optional **Label**, then click **Assign NodeID**.
4. The app automatically verifies the board acknowledged, rebooted, and came back online under its new NodeID — a live checklist and a final confirmation toast are shown.
5. For provisioning many boards at once, use **Bulk Provision (CSV)** with a NodeID/Label spreadsheet — connect one un-provisioned board at a time and the app assigns them one by one.
6. **Factory Reset** wipes a board's NodeID and calibration back to factory defaults (asks for confirmation first) — use this if a board needs to be re-provisioned from scratch.
7. **Scan Bus** gives a full fleet device count by combining a Ping (for boards already provisioned) with the Discover scan (for brand-new ones) — reported as "N provisioned + M unprovisioned = total". This count doesn't depend on any board's configured heartbeat interval, unlike simply watching for heartbeats passively.

Every action here is recorded in the Operations Log at the bottom of the page.

## 11. Send Data

A toolbox for manually sending messages and generating test traffic, plus viewing live and historical data.

- **Normal mode** — type a message in CAN (ID#DATA), HEX, DECIMAL, ASCII, or STRING format and click Send.
- **Traffic mode** — a simple generator: set an interval, burst size, message count, CAN ID pattern, and data pattern, then Start/Stop to flood the bus with test traffic.
- **CAN Loader mode** — a more advanced version of Traffic mode supporting multiple simultaneous generators, CAN FD frames, extended IDs, and a live frame preview of exactly what will be sent.
- **Live Stream / Received** — scrolling feeds of everything going across the bus, with Pause/Resume and Clear.
- **Graph** section — switch between a Live view (raw throughput, or a parsed sensor chart if "Sensor" parsing is enabled) and a History view, where a board and a date range can be picked and Load pulls past sensor readings from the database, with Download buttons for CSV exports (Sensors, Frames, IO-Log).

## 12. Logs

A simple, searchable record of every raw message that has crossed the bus.

- Filter with the search box or the all/rx/tx buttons.
- **Pause/Resume** freezes the on-screen list without stopping data collection.
- **Export** downloads everything currently shown as a .tsv file.
- **Clear** empties the on-screen list.
- The app keeps up to 5,000 entries here before older ones are dropped, so it shouldn't feel like logs "disappear" during normal use.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 8

---

## 13. Alarms

The alert center for real problems: a board going offline, or the CAN connection itself dropping.

- A board is marked offline if no data has been received from it for about 3 seconds — matched to when the board's data actually went quiet, not just whenever the app happens to notice.
- **Active Alarms** — anything currently unresolved, with how long ago it started. Click **Acknowledge** to mark it seen — it reappears automatically if the same problem happens again.
- **Acknowledged** — a quieter history of alarms already dealt with. These clear on their own once the underlying problem is resolved.

## 14. Settings

*(Engineer role only.)* App-wide preferences.

- **Logs Interval (seconds)** — controls how often board input/output activity gets batched and written to the log, instead of logging every single change the instant it happens. Enter a value and click Save Settings — it takes effect immediately, no restart needed (30 seconds is the default).
- **Dark Mode** — switches the app's color theme right away.
- The **Connection Defaults** fields (Default IP/Port/Timeout) and the **Auto-refresh / Auto-reconnect / Real-time Updates** switches on this page are placeholders reserved for a future release — they don't currently change any app behavior, so don't rely on them yet.

## 15. OTA (Firmware Update over CAN)

*(Engineer role only.)* Push new firmware to a board directly over the CAN bus — no Wi-Fi or network needed.

1. Click **Browse…** and select a firmware file (.elf or .bin). If the file has an embedded version string, the FW major/FW minor fields fill in automatically.
2. Choose the **Target** — either Broadcast (all boards), or untick that and enter/select a specific **Node ID** (quick-select chips show each known board's name).
3. Click **Check Version** first to see what firmware a board is currently running before overwriting it.
4. Click **Push Firmware** to start the update. Connection on the Connect page is required first.
5. Watch the phase indicator (Handshake → Sending → Verifying → Applying → Installed) and progress bar as the update runs.
6. The **Log** panel at the bottom shows a detailed, timestamped record of every step — useful if something fails and needs troubleshooting.

## 16. Closing the App

- The app checks every few seconds that its window is still open.
- If the window is closed (or the browser tab/window is gone) for about 30 seconds, the app shuts itself down completely — background process and database included.
- Simply switching to another tab or window for a short time will not shut the app down — only actually closing it does, and even then it takes up to ~30 seconds to fully clean up in the background.
- Two `EmbedIOMonitoring.exe` entries may briefly appear in Task Manager while it's running — this is normal. One is a tiny launcher (under 2 MB, 0% CPU) and the other is the real app; it's still only one running copy of the app.

ESS-ENG-APP-016 • Rev. 1.2 • Internal — Page 9
