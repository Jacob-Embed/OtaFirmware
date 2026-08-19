# Embed I/O Monitoring — Post-Production Package

Sent to the client **after** installation is complete and verified working on site, so
the operator can actually run the system day-to-day and knows who to call if something
goes wrong.

| Document | Contents |
|---|---|
| **B1. User Manual** | The full operator guide (existing `USER_MANUAL.md`, Rev 1.2) covering every page and feature end to end — Dashboard, Connect, Provisioning, Board Control, Timing Configuration, Sequence Control, CAN OTA, Settings, and account management. Exported to PDF for the client copy so formatting stays stable outside a markdown viewer. |
| **B2. Quick Start Card** | A one-page "read this first" sheet: opening the app, signing up with email verification, connecting the CAN adapter, reading the Dashboard, and how to close/reopen the app without losing monitoring |
| **B3. Troubleshooting Guide (client-safe)** | Plain-language fixes for the issues an operator will actually hit — adapter not detected, forgotten password, a board showing Offline, the app/browser not opening, renaming a board — written so no technical background is needed, with a clear line for "stop here, call support" |
| **B4. Support & Warranty Sheet** | Product/version installed, installation date, warranty period and what is/isn't covered, support contact (email/phone/hours), and what info to have ready before calling |
| **B5. Release Notes Template** | A reusable one-page format sent alongside every future update: new features, improvements, fixes, and whether any action is needed from the client |
| **B6. System Health & Maintenance Guide** | How to tell day-to-day that the system is actually healthy (the `/health` check, what "normal" looks like), simple periodic checks (disk space, restarting the app if needed), and where the log file lives if support ever asks for it |
| **B7. Backup & Data Recovery Guide** | Since all data lives only on the client's own PC, what to back up (the database folder), how often, and what happens if the PC itself is lost or replaced |
| **B8. Account & Password Management Guide** | The practical, ongoing version of account management: how to add a new user, how someone changes their own password, and a reminder that every account has full access (no view-only role exists), so who gets added should stay a deliberate decision |
| **B9. Firmware (CAN OTA) Update Safety Guide** | Client-facing explanation of how pushing a firmware update to a board actually works — that the system verifies the file and won't allow a downgrade — and the operational precautions worth taking before pushing an update to boards in live production use |

---

## B1. User Manual

Use the existing `USER_MANUAL.md` (currently **Rev 1.2**) as-is — it is already a
complete, current, formal System Report covering the whole application. Do not
regenerate its content here; just export it to PDF for the client's copy.

**What it contains, section by section** (for reference when assembling the pack):

1. Document Control / Revision History
2. Executive Summary — what the system is and does
3. System Requirements
4. Getting Started — first login, Sign Up + email verification
5. Dashboard — fleet overview
6. Connect — CAN adapter selection (Waveshare / Kvaser) and connection
7. Provisioning — assigning NodeIDs to physical boards, Scan Bus
8. Board Control — per-board channel states, DO1/DO2/DO3, Heartbeat Period
9. Timing Configuration — per-channel timing registers, Read/Write All, broadcast
10. Sequence Control — automated sequencing across boards
11. CAN OTA — firmware update delivery over the CAN bus
12. Settings — app-level configuration
13. Account management — login, sign up, password visibility toggle, session behavior
14. Troubleshooting (full technical version — internal reference; B3 below is the
    client-safe subset)
15. Appendices

## B2. Quick Start Card

**Why this document exists:** almost no new operator reads a full manual before
touching the system — they open it, click around, and only reach for documentation when
stuck. This card is deliberately five steps, one page, no technical vocabulary, so it's
actually the thing that gets read, unlike the full manual which serves as the reference
for everything past "how do I get started."

**Why each step is there, in this order:**

1. **Opening the app** — comes first because it's the one thing every operator must do
   before anything else is possible; naming the exact icon/shortcut removes any "which
   program is it" confusion.
2. **Sign Up + email verification, once** — placed second because it's the only step a
   brand-new user does exactly once; everyone after the first login just uses Sign In,
   which is why the card says so explicitly instead of implying Sign Up happens every time.
3. **Connect the CAN adapter** — this is the step that actually makes boards start
   appearing, so it comes right after login, before Dashboard is even mentioned —
   without this step the Dashboard is just empty and looks broken to a new user.
4. **Dashboard as the home view** — introduced only after Connect, so the operator
   understands *why* boards show up there instead of wondering where they came from.
5. **Closing the app safely** — included because the single most common accidental
   "outage" report from new operators is closing the browser tab and assuming
   monitoring stopped; this line heads that off before it becomes a support call.

```
Embed I/O Monitoring — Quick Start

1. Open the Start Menu (Windows) or the desktop icon (Linux) and click
   "Embed I/O Monitoring". The app opens in your browser automatically.

2. First time only: click "Sign Up", enter your name, email, and a password.
   A 6-digit code will be emailed to you — enter it to finish creating your
   account. After that, just use "Sign In" going forward.

3. Go to the "Connect" page and select your CAN adapter from the list, then
   click Connect. Once connected, your boards will appear automatically as
   they come online.

4. The "Dashboard" page shows all boards at a glance. Click any board to see
   its individual channels and controls.

5. To close the app, simply close the browser tab — the software keeps running
   in the background so boards stay monitored. To fully stop it, see your
   installation notes for how the service was set up on your PC.

For anything beyond this, see the full User Manual. For a problem this card
and the manual don't cover, contact support (see the Support sheet).
```

## B3. Troubleshooting Guide (client-safe)

**Why this document exists:** to absorb the handful of issues that account for most
support calls, so the client can self-resolve the easy ones and knows exactly when to
stop and call rather than guessing at a fix that could make things worse (e.g.,
reinstalling a driver themselves). Written for an operator with no technical
background — no mention of drivers, kernel modules, config files, ports, or anything
from the internal build process; that vocabulary belongs in `INSTALLER_ARCHITECTURE.md`,
not here.

**Why each entry is included and how far it goes before handing off to support:**

- **Adapter not showing up** — unplug/replug is the fix that resolves this the vast
  majority of the time (a stuck USB enumeration), so it's listed first. The Device
  Manager check is included because a yellow warning icon is something any operator can
  visually recognize without understanding what a driver is — and it's the one signal
  that reliably distinguishes "try again" from "this needs a technician."
- **Forgotten password** — kept short deliberately: this either self-serves through the
  app's own reset flow or routes to the site administrator, never to product support,
  since password resets are an account-management matter, not a software fault.
- **Board shows Offline** — included specifically to prevent a false alarm: "Offline"
  looks alarming to a new operator but is normal, expected behavior the moment a board's
  signal briefly lapses. Explaining that it clears itself automatically prevents an
  unnecessary support call for something that isn't actually broken.
- **App/browser won't open** — ordered as two escalating self-checks (network, then a
  full restart) before the handoff line, because a PC-level network hiccup is far more
  common than an actual application fault, and both checks are things any operator can
  do without assistance.
- **Renaming/adding a board** — pointed at the manual rather than answered inline,
  because this is a legitimate task (not a fault) that has enough steps to deserve the
  full Provisioning/Board Control sections rather than a shortened, easy-to-get-wrong
  version here.
- **Dashboard looks frozen** — refresh-first because a stale browser tab is far more
  common than a real backend issue, and it's the fastest possible self-check before
  escalating.

```
Embed I/O Monitoring — Common Issues

"My CAN adapter isn't showing up on the Connect page"
  - Unplug the adapter, wait 5 seconds, plug it back in
  - Windows: open Device Manager and check there's no yellow warning icon
    next to the adapter — if there is, the driver didn't install correctly;
    contact support
  - Make sure no other program on the PC is already using the adapter

"I forgot my password"
  - Use "Forgot password" on the Sign In page (if enabled for your account),
    or contact your site administrator to reset it

"A board shows as Offline"
  - Check the board is powered on and its CAN cable is connected
  - Offline simply means no signal has been heard recently — it will show
    Online again automatically as soon as the board resumes sending

"The app won't open / browser shows a connection error"
  - Confirm the monitoring PC is powered on and connected to the network
  - Restart the monitoring PC
  - If it still doesn't come back, contact support

"I want to add/rename a board"
  - See the "Provisioning" and "Board Control" sections of the User Manual

"The dashboard looks frozen / not updating"
  - Refresh the browser page (F5)
  - If it still doesn't update, confirm the CAN adapter is still connected
    on the Connect page

For anything not listed here, contact support rather than attempting advanced
troubleshooting yourself — see the Support sheet.
```

## B4. Support & Warranty Sheet

**Why this document exists:** so "who do I call and are we covered" has one obvious
place to look, instead of the client having to dig through an original quote/contract
or an old email thread when something goes wrong — which is exactly the moment they're
least willing to go searching.

**Why each field is there:**

- **Product and version installed** — support needs the exact version to know which
  behavior/fixes apply; printing it here means the client doesn't have to find the
  Settings page under pressure while something is already broken.
- **Installation date** — anchors warranty-period calculations without anyone needing
  to dig up the original invoice.
- **Warranty period, what's covered / not covered** — set explicitly rather than left
  implied, so there's no dispute later about whether a specific issue (e.g., adapter
  hardware failure vs. a software bug) falls inside or outside coverage.
- **Support contact — email, phone, hours** — three fields instead of one, because the
  right channel depends on urgency (a production-down issue during business hours needs
  the phone, not an email that might be checked next morning).
- **"Have ready" list (version, description, screenshot)** — this is the exact
  information a support engineer needs to start diagnosing immediately; collecting it
  before the call shortens time-to-resolution rather than a first call that's spent just
  gathering these details.

```
Embed I/O Monitoring — Support Information

Product: Embed I/O Monitoring
Version installed: 2.1.0
Installation date: ______________________

Warranty period: ______________________
What's covered: ______________________
What's not covered: ______________________

Support contact:
  Email: ______________________
  Phone: ______________________
  Hours: ______________________

When contacting support, please have ready:
  - The version number (see Settings page in the app)
  - A brief description of the issue
  - A screenshot if the issue is visual
```

## B5. Release Notes Template

**Why this document exists:** an update that shows up with no explanation reads as
suspicious or alarming to a non-technical client ("why did the app change without us
asking?"); a short plain-language note turns the same event into routine, expected
maintenance — and gives the client something to forward to their own management if
asked "did anything change."

**Why each section is there:**

- **New features / Improvements / Fixes, kept separate** — a client skimming this only
  cares whether something they rely on changed; splitting these three means "Fixes"
  can be skimmed past by someone who wasn't affected by the bug, while "New features"
  is the part actually worth reading in full.
- **Explicitly stated whether action is needed** — the single most important line in
  the whole note. Silence here is exactly what causes confusion ("do I need to do
  something?"); stating "no action needed" (or, once auto-update ships per
  `INSTALLER_ARCHITECTURE.md` §4, exactly what action is needed) closes that question
  before it's asked.
- **Written in plain language, not commit messages** — commit messages are written for
  developers reading git history, not for someone deciding whether their daily workflow
  changed; the two audiences need genuinely different wording, not just a trimmed
  version of the same text.

```
Embed I/O Monitoring — What's New in vX.Y.Z

Released: ______________________

New features:
  - ______________________

Improvements:
  - ______________________

Fixes:
  - ______________________

No action needed from you — this update was applied automatically / by your
site's IT contact. [adjust this line once an update mechanism is in place —
see INSTALLER_ARCHITECTURE.md §4]
```

## B6. System Health & Maintenance Guide

**Why this document exists:** the client will be running this system unattended for
long stretches (this is exactly why login sessions never expire — see the
Pre-Production Package's A5). Without a simple way to tell "is this actually working
right now," the first sign of trouble becomes a board silently going unmonitored rather
than something the client catches early on their own.

**What to include, and why each check matters:**

- **The health check** — the application exposes a simple status check
  (`http://<pc-address>:8100/health` in a browser) that reports whether the backend is
  up and how many boards/sessions it currently sees. Framed for the client as "if this
  page loads and shows numbers, the system is alive" — no technical interpretation
  required beyond that.
- **What "normal" looks like** — a board count that matches what's physically
  installed, and no unexpected drop in that number, is the one number worth glancing at
  periodically; a sudden drop is worth a look at the Dashboard before it's worth a
  support call.
- **Restarting if something seems stuck** — closing and reopening the app (per the
  Quick Start Card) resolves the vast majority of "seems frozen" situations, since the
  background service keeps running independently of the browser tab.
- **Log file location** — the application's console output is saved to a log file
  alongside the installed program; pointing the client at exactly where this lives
  means that when support asks "can you send us the log," it's a two-minute favor
  instead of a back-and-forth about where to look.
- **Disk space** — the database and any stored firmware images grow over time; a
  periodic glance at free disk space on the monitoring PC is a simple, non-technical
  habit that prevents a much harder problem (a full disk) from happening unannounced.

## B7. Backup & Data Recovery Guide

**Why this document exists:** because all system data — boards, configurations, timer
presets, sequence settings, user accounts, audit history — lives only on the client's
own PC (per Pre-Production A5), the client is the one responsible for not losing it;
there is no cloud copy to fall back on if that PC fails.

**What to communicate, and why:**

- **What actually needs backing up** — the application's data folder (the database
  files it maintains on that PC). This is a small, self-contained folder, not the whole
  PC — easy to include in whatever backup routine the client's IT already runs for other
  local systems.
- **How often** — matched to how often the client's own configuration actually
  changes; a site that rarely reprovisions boards or edits timing settings needs far
  less frequent backups than one that's actively being reconfigured.
- **What a lost PC means without a backup** — the software itself can always be
  reinstalled from a fresh installer, but board names, timing presets, and sequence
  configurations built up over time would need to be re-entered from scratch if there's
  no backup — worth stating plainly so it's a considered risk, not a surprise later.
- **Who owns this responsibility** — explicitly the client's own IT process, not
  something the software does automatically today; naming this clearly avoids an
  assumption on either side about whose job it was.

## B8. Account & Password Management Guide

**Why this document exists:** Pre-Production's A6 covered *planning* who should get an
account before install day; this is the practical follow-up for *after* the system is
live — how an admin actually adds someone new or handles a forgotten password, and a
reminder of what an account can and can't do, since that doesn't change once the system
is in daily use.

**What to include, and why:**

- **Adding a new account** — walks through the same Sign Up + email verification flow
  from the Quick Start Card, framed here from the perspective of "someone new joined the
  team," not "first time setting up the system."
- **Changing a password** — a short, separate note from the Troubleshooting Guide's
  "forgot password" entry, because this is routine account hygiene (a password someone
  wants to change proactively), not a fault being fixed.
- **The full-access reminder, repeated deliberately** — restating that every account has
  identical, full access is worth repeating here rather than assuming A6 was read once
  during installation and remembered months later; this is the point where a client is
  actually about to add someone, which is exactly when the reminder is most useful.
- **Removing an account when someone leaves** — a site's account list should be kept
  current as staff change; call this out explicitly, since a stale account with full
  access sitting unused is a bigger risk than it would be under a permissions system
  that limits what an unused account could do.

## B9. Firmware (CAN OTA) Update Safety Guide

**Why this document exists:** pushing new firmware to a board that's actively running
in production is the single highest-stakes action available in this system — worth its
own guide rather than folding it into the general Troubleshooting Guide, and written to
build the client's confidence in doing it themselves rather than assuming they'll always
call support first.

**What to include, and why each point matters:**

- **The system checks the file before sending it** — an uploaded firmware file is
  verified before it can be pushed; a corrupted or tampered file is rejected outright,
  which is worth stating so the client understands the system is actively protecting
  them, not just trusting whatever file they select.
- **Downgrade protection is automatic and cannot be overridden by accident** — the
  system will refuse to push an older firmware version over a newer one already
  confirmed running on a board. Framed for the client as: "if an update is refused, that
  is the system protecting your equipment, not an error to work around" — this heads
  off a client trying to force through a rejected push without understanding why it was
  blocked.
- **Best practice: update one board first, confirm it, then proceed** — a operational
  recommendation, not a technical requirement, but worth stating since production
  boards are live equipment — verifying one board fully before pushing to the rest of
  the fleet limits the blast radius of any unexpected issue.
- **What to do if a push doesn't complete** — an update goes through explicit stages
  (downloading, verifying, committing) rather than writing directly over the board's
  running firmware, and can be cleanly aborted from the CAN OTA page mid-transfer. If a
  push is interrupted or aborted, the correct next step is simply to retry it from the
  CAN OTA page rather than assuming the board needs manual recovery — but always confirm
  the specific board's recovery behavior with your hardware documentation, since that is
  ultimately determined by the board's own firmware, not this application.

---

## Assembly note

Combine B1 (PDF export of `USER_MANUAL.md`) + B2 + B3 + B4 into a single "Welcome Pack"
PDF, with B2 (Quick Start) as the very first page — that's the page a new operator will
actually open first.

B6–B9 are operationally distinct from the day-one Welcome Pack — they matter once the
system has been live for a while, not on day one — so bundle them separately as an
"Operations Pack" handed to whoever will actually own the system long-term (typically
the client's IT contact or site administrator, not the day-to-day operator): system
health checks, backups, account management, and firmware update safety. It's reasonable
to hand both packs over at the same handover meeting, just as two clearly separate
documents rather than one long one.

B5 is not part of either initial pack; it goes out separately with each future update.
