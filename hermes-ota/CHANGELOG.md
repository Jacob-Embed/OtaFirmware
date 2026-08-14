# Changelog — Embed I/O Monitoring

All changes made in this session, in English, grouped by the issue they address.

## 1. Application Closing Issue

**Problem:** Closing the app from the UI left the process running in Task Manager (embedded Postgres included), since the browser window and the Python backend are separate OS processes with no way for the backend to know the window had closed.

**Fix:**
- The frontend now pings the backend every 400ms seconds (`/app/heartbeat`) while the app is open.
- If no heartbeat arrives for 400ms, the backend assumes the window is gone and shuts itself down — including stopping the embedded Postgres process cleanly first, so it isn't orphaned.
- The heartbeat timeout was originally 10ms seconds, but that was too aggressive: browsers throttle background-tab timers, so simply switching to another window/tab could delay the heartbeat past 10ms and kill the whole app mid-session. Raised to 400ms seconds to tolerate normal tab-switching.
- Removed an earlier "close on tab unload" shortcut that fired on *any* tab closing or refreshing (including just reloading the same tab), which was killing the entire backend from a simple page refresh — now the app relies solely on the heartbeat lapsing.
- Removed auto-reconnect-on-app-start: the app no longer automatically reconnects to the last-used CAN device on launch — it waits for an explicit "Go ON Bus" click, as requested.

**Status:** Fixed and tested — confirmed the process (and Postgres) fully exits on close, and no longer dies from a background tab or a page refresh.

## 2. Alarm Notification Issue

**Problem:** Alarms (e.g. "Node offline") were timestamped with whatever moment the UI's polling loop happened to notice the change, not the actual moment the board's data went stale — so the alarm timing didn't match the real data.

**Fix:**
- Alarms are now timestamped from the board's own last-received data (`last_heartbeat` + the online-window threshold), not from the polling tick.
- The offline-detection poll interval was tightened from 250ms to 100ms for faster detection.
- The online/offline threshold was loosened from 800ms to 3 seconds specifically to tolerate brief USB-CAN-FD connection blips (see section 6) without flagging every one as a real "board offline" event, while still catching a genuinely dead board quickly.

**Status:** Fixed and tested.

## 3. Read/Write Operations for Board

**Problem:** Needed all bytes for a board read/written in a single operation instead of multiple slow separate requests, with the Single Read/Single Write buttons updated accordingly.

**Fix:**
- Confirmed the existing "Read All"/"Write All" logic already batches correctly: all 6 registers are sent as one fast burst and confirmed/verified together in a single pass, rather than one-at-a-time with full round trips between each.
- Relabeled these buttons to "Read" / "Write" for clarity, with tooltips explaining the batching behavior.
- Added a visible progress indicator ("Reading 3/6 registers…") below the register table while a read/write is in progress.
- Added a busy-state guard so clicking Read/Write repeatedly while one is already running no longer fires overlapping requests (this was causing visible UI glitching).
- Increased the gap between each register's request from 5ms/2ms to a uniform 10ms per register, as requested.

**Status:** UI/software side complete and tested. **However:** extensive testing traced a real, separate problem — the USB-CAN-FD adapter's transmissions are not being acknowledged on the CAN bus at all, at any bus speed, even though the same frame data was verified byte-for-byte correct against the vendor's own reference implementation. This means register reads currently fail with "no response" regardless of the software fix, because the request never successfully reaches the board at the hardware level. This looks like a hardware or wiring issue with the adapter's transmit side, not something fixable in application code — needs physical hardware verification (e.g. testing Send from Waveshare's own official tool).

## 4. Bulk Write Functionality

**Problem:** Needed a "Global Write"/"Write All" feature to bulk-write across multiple parameters/boards in one operation.

**Fix:**
- Promoted the existing bulk-write panel into "Global Write" — it now defaults to every online board and every register pre-selected, so it's a genuine one-click action instead of needing manual setup each time.
- The board/register checkboxes are still available to narrow the target if needed.

**Status:** Implemented and tested. Same hardware caveat as section 3 applies to whether the write actually reaches the board right now.

## 5. Logs Interval

**Problem:** Board data was being logged on every single change, making the log very noisy; needed a 30-second interval for recording instead.

**Fix:**
- Input/output changes are now buffered and flushed as one batch every 30 seconds (configurable), instead of logging immediately as each change arrives.
- Uses the latest value per signal at flush time, so nothing is silently lost — only de-duplicated down to one entry per signal per interval.
- Added a real "Logs Interval (seconds)" setting on the Settings page — whatever value is saved there takes effect automatically within about a second, no restart needed.
- Increased the maximum stored log entries from 500 to 5,000 so logs don't quietly get evicted and disappear during a normal work session.
- Fixed a bug where the very first log entry after connecting would still appear immediately instead of waiting for the first full interval — verified with automated tests.

**Status:** Implemented and tested.

## 6. Additional issues found and fixed along the way

These weren't in the original list but were discovered and fixed during testing:

- **USB-CAN-FD not detected / wrong protocol routing:** the backend's WebSocket handler only recognized `canalystii` and `serial` interfaces — `usbcanfd` was never routed to the real hardware bridge at all, so every FD connection silently fell through to a no-op path. Fixed.
- **USB-CAN-FD receiving zero data despite a real connection:** traced to the channel being initialized in classic-CAN-only mode; switching to the vendor's own FD-mode initialization (matching their reference demo exactly) fixed real data reception — verified with 20+ real frames received live.
- **Device acceptance filter silently blocking all traffic:** the filter mask was left at its default (effectively "accept nothing"); explicitly set to accept all IDs, matching the vendor's own demo.
- **Repeated reconnect "storm":** multiple browser tabs/windows each independently trying to hold the same exclusive USB device turned a single contention event into a rapid infinite loop. Added exponential backoff to the auto-reconnect logic so this can't spiral even if it happens again.
- **Generic Waveshare-family auto-detection:** the adapter is now detected by trying every known Waveshare/ZLG device-type code on this driver family, so a different model (not just the one originally tested) is picked up automatically without new code.
- **Removed unrelated device clutter:** the device list no longer shows generic/unrelated USB-serial ports that aren't actually CAN adapters.
- **WebSocket keepalive timeout:** the default 20-second ping timeout was dropping long-lived CAN sessions on brief hiccups; increased to 60 seconds.
