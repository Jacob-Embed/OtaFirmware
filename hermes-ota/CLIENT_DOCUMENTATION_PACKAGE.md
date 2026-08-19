# Embed I/O Monitoring — Client Documentation Package

This defines exactly which documents go to the client, split into two handover
points — **before** the system is installed at their site ("pre-production") and
**after** it's installed and running ("post-production") — and gives the actual
content for each, ready to send. Nothing here mentions internal build tooling,
architecture, or how the installer works — see `INSTALLER_ARCHITECTURE.md` for that;
this file is client-facing only.

---

## When each package goes out

| Package | Sent when | Purpose |
|---|---|---|
| **Pre-Production** | Before the engineer arrives on-site / before the client installs anything | Let the client prepare their PC, network, and adapters so install day goes smoothly, with zero surprises |
| **Post-Production** | Immediately after installation is verified working | Let the client actually operate the system day-to-day and know who to call if something breaks |

---

# PART A — Pre-Production Package

Send these **before** installation.

## A1. System Requirements Sheet

```
Embed I/O Monitoring — System Requirements

COMPUTER (the PC that will run the monitoring software)
  - Windows 10/11 (64-bit) OR a Linux PC (Debian/Raspberry Pi OS, 64-bit)
  - Minimum 4 GB RAM, 10 GB free disk space
  - Administrator access during installation (required once, to install the
    software and the CAN adapter driver)
  - A free USB port for the CAN adapter

NETWORK
  - The monitoring PC and any device viewing the dashboard (laptop, tablet)
    must be on the same local network (Wi-Fi or Ethernet)
  - No internet connection is required for day-to-day operation
  - One port must be free on the monitoring PC: 8100 (used by the app itself)

BROWSER (for viewing the dashboard)
  - Google Chrome, Microsoft Edge, or Firefox — current version
  - Any laptop, desktop, or tablet on the same network can open the dashboard;
    it does not need to be installed on every viewing device, only on the one
    PC connected to the CAN bus

SUPPORTED CAN ADAPTERS
  - Waveshare USB-CAN-FD  — Windows only
  - Kvaser (Leaf Light and compatible models) — Windows and Linux

EMAIL
  - New user accounts are verified by a 6-digit code sent by email; the
    monitoring PC must be able to send email (this is configured once during
    installation, no ongoing action needed from the client)
```

## A2. Pre-Installation Checklist

```
Embed I/O Monitoring — Before the Installer Arrives

Please have the following ready before installation day:

[ ] The PC that will run the software is available and powered on
[ ] You (or your IT contact) can provide administrator/admin password access
    to that PC for the installation
[ ] The CAN adapter (Waveshare or Kvaser — confirm which was ordered) is on
    site and its cable reaches the PC
[ ] The PC is connected to your local network (Wi-Fi or Ethernet)
[ ] Any antivirus/firewall software on the PC allows a one-time exception
    during installation (your IT contact can do this, or be present to approve
    a prompt)
[ ] A contact person is available on installation day who can answer questions
    about your network setup (IP addressing, Wi-Fi credentials) if needed
[ ] Number of boards/nodes to be monitored is known and communicated in advance
```

## A3. Site & Network Information Form (client fills this in and returns it)

```
Embed I/O Monitoring — Site Information

Company / Site name: ______________________
Installation address: ______________________
Primary contact (name, phone, email): ______________________

Number of boards to be monitored: ______________________
CAN adapter model (Waveshare / Kvaser): ______________________
Monitoring PC operating system (Windows / Linux, version): ______________________

Network type (Wi-Fi / Ethernet): ______________________
Is a static IP required for the monitoring PC, or is DHCP acceptable?: ______________________
Preferred email address for the first admin account: ______________________

Any known firewall/antivirus policy we should be aware of?: ______________________
```

---

# PART B — Post-Production Package

Send these **after** installation is complete and verified working on site.

## B1. User Manual

Use the existing `USER_MANUAL.md` (currently Rev 1.2) as-is — it already covers every
page and feature end to end. Export it to PDF for the client copy so formatting is
stable outside of a markdown viewer.

## B2. Quick Start Card (one page, hand this over first — it's what a new operator
actually reads)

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

For anything not listed here, contact support rather than attempting advanced
troubleshooting yourself — see the Support sheet.
```

## B4. Support & Warranty Sheet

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

## B5. Release Notes Template (send with every future update)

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

---

## Summary — what to actually send, and when

**Before install:** A1 + A2 + A3 (as a single PDF or three attachments — client's choice).

**After install:** B1 (PDF export of USER_MANUAL.md) + B2 + B3 + B4, ideally as one
combined "Welcome Pack" PDF, with B2 (Quick Start) as its first page since that's what
a new operator will actually read first.

**With every future update:** B5 only, plus an updated B4 if the version number or
support contact details changed.
