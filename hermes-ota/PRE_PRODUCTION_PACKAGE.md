# Embed I/O Monitoring — Pre-Production Package

Sent to the client **before** installation, so their PC, network, and CAN adapter are
ready and installation day goes smoothly with no surprises.

| Document | Contents |
|---|---|
| **A1. System Requirements Sheet** | PC specs (Windows 10/11 64-bit or Linux, minimum 4GB RAM, 10GB disk, admin access, free USB port), network requirements (same LAN, port 8100 free, no internet needed day-to-day), browser requirements (Chrome/Edge/Firefox), supported CAN adapters (Waveshare USB-CAN-FD — Windows only; Kvaser — Windows and Linux), and the email requirement (for the 6-digit verification code) |
| **A2. Pre-Installation Checklist** | A tick-box list for the client to confirm before install day: PC is available and powered on, admin password access will be provided, the CAN adapter is on site with its cable reaching the PC, PC is connected to the network, antivirus/firewall will allow a one-time exception, a contact person is available, and the number of boards to be monitored is known in advance |
| **A3. Installation Day — What to Expect** | A plain walkthrough of the actual visit: the order of steps (software install → adapter connect → board provisioning → verification → account creation → handover), roughly how long each stage takes, and what the client needs to be present for versus what doesn't need their involvement |
| **A4. CAN Bus & Hardware Preparation Guide** | What the physical CAN bus wiring and boards need to already be in place before the software side begins — bus termination, wiring topology, board power, and how physical NodeIDs map to the boards once Provisioning starts |
| **A5. Data, Security & Privacy Overview** | Where data actually lives (local database on the client's own PC, nothing sent to any external server), how login/session security works, and how sensitive configuration is protected — written to answer the security questions a client's IT/compliance team will actually ask |
| **A6. User Accounts & Access Planning** | Explains that this system currently has a single access tier — every account has full access, there is no separate "view-only" or "admin-only" restriction yet — so the client should decide in advance, based on trust rather than technical restriction, who gets an account |

---

## A1. System Requirements Sheet

**Why this document exists:** the single biggest cause of a wasted install visit is
arriving on site to find the PC can't actually run the software or the adapter can't be
used with it. This sheet lets the client (or their IT contact) confirm everything below
*before* the engineer travels, so install day is just "install and verify," not
"troubleshoot the PC first."

**What each requirement means and why it's there:**

- **Windows 10/11 (64-bit) or Linux (Debian/Raspberry Pi OS, 64-bit)** — these are the
  two platforms the software is actually built and tested for; a 32-bit OS or an older
  Windows version isn't supported.
- **Minimum 4 GB RAM, 10 GB free disk** — covers the application itself, its embedded
  database, and headroom for logs/firmware images over time. Below this, the app may
  run but will be noticeably slow or run out of disk during normal use.
- **Administrator access during installation** — needed once, specifically so the
  installer can install the CAN adapter's driver (Waveshare or Kvaser) at the operating
  system level. This is a one-time requirement for install day only; day-to-day use
  needs no admin rights.
- **A free USB port** — the CAN adapter connects via USB; confirm the port isn't
  already claimed by another device that can't be moved.
- **Same local network for the monitoring PC and any viewing device** — the software
  only needs to be installed on one PC (the one physically wired to the CAN bus via the
  adapter); anyone else views the dashboard from their own laptop/tablet browser over
  the network, nothing installs on their device.
- **No internet required day-to-day** — this matters for sites with restricted or no
  internet access (common on factory floors); the system is fully functional on an
  isolated LAN.
- **Port 8100 free on the monitoring PC** — this is the port the application listens on;
  if something else on that PC already uses port 8100, the app won't start until that's
  resolved, so it's worth confirming in advance.
- **Chrome / Edge / Firefox, current version** — the dashboard is a web page; very old
  browser versions may not render it correctly.
- **Waveshare USB-CAN-FD is Windows-only; Kvaser works on both Windows and Linux** —
  this determines which adapter the client should order/bring depending on which OS
  they intend to run.
- **Email capability** — new accounts are verified with a 6-digit code sent by email;
  this is configured once during installation using the client's provided SMTP details
  (or a default), and requires no ongoing setup from the client afterward.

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

**Why this document exists:** this is the difference between a 30-minute install and a
half-day one. Every item on this list is something that, if missing on install day,
either delays the install or forces a second site visit.

**What each item means and why it's there:**

- **PC available and powered on** — sounds obvious, but on industrial sites the target
  PC is sometimes still in its box or in use for something else on install day.
- **Admin password access will be provided** — either the client's IT contact is present
  to type the admin password themselves (recommended, so the installing engineer never
  needs to know it), or the client has a temporary admin account ready.
- **CAN adapter on site with cable reaching the PC** — confirms the adapter has actually
  arrived (procurement/shipping delays are the single most common reason installs get
  rescheduled) and that cable length/routing was planned, not improvised on the spot.
- **PC connected to the network** — needed so the dashboard is reachable from other
  devices immediately after install, and so email verification works for account
  creation.
- **Antivirus/firewall exception for the one-time install** — some corporate antivirus
  products block unsigned installers or driver installation outright; having IT aware
  and ready to approve a prompt avoids a stalled install.
- **A contact person available on install day** — for network questions only (Wi-Fi
  password, whether a static IP is assigned, etc.) — not expected to do any technical
  work themselves.
- **Number of boards to be monitored known in advance** — lets the installing engineer
  plan the Provisioning step (assigning NodeIDs to physical boards) instead of
  discovering the scope of the job on site.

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

## A3. Installation Day — What to Expect

**Why this document exists:** an install visit that isn't explained in advance makes a
client anxious about downtime and unsure what's expected of them. Walking through the
actual sequence beforehand — and being explicit about which parts need the client
present versus which don't — sets expectations correctly and avoids the client keeping
staff on standby for stages that don't need them.

**The sequence, and why each stage sits where it does:**

1. **Software installation on the monitoring PC (client presence: IT contact only, for
   admin approval)** — the installer is run, the CAN adapter driver installs
   automatically as part of it, and the database sets itself up. This is the one stage
   that genuinely needs an admin-rights prompt approved, which is why A2 asks for an IT
   contact to be available — not necessarily the end operator.
2. **CAN adapter connection and verification (client presence: not required)** — the
   adapter is plugged in and the Connect page is used to confirm it's detected and
   communicating. Purely a software/hardware handshake check; nothing here depends on
   the client's physical wiring being touched, only on it already being complete and
   powered (see A4).
3. **Board provisioning (client presence: helpful but not mandatory)** — each physical
   board is assigned its NodeID and given a recognizable name via the Provisioning
   page's Scan Bus feature. Having someone from the client present here is useful only
   if they want to confirm board naming matches their own equipment labeling, not
   because it's technically required.
4. **Verification (client presence: recommended)** — the Dashboard is checked against
   the actual physical boards to confirm every expected board shows up and reports
   correctly. This is the point worth having the end operator present, since it's the
   first time they see the system reflecting their real equipment.
5. **Account creation and handover (client presence: required)** — the first real
   account(s) are created (see A6 on deciding who gets one), and the Quick Start Card
   (see the Post-Production Package) is walked through live so the operator's first
   experience with the system isn't unsupervised.

**Typical duration:** a straightforward single-PC, single-adapter install with boards
already wired and powered is normally a half-day engagement; larger board counts or any
on-the-spot wiring troubleshooting extend this — which is exactly why A4 exists, so
wiring is already sorted out before the visit rather than during it.

## A4. CAN Bus & Hardware Preparation Guide

**Why this document exists:** this system monitors and controls boards over an
existing CAN bus — it does not install or wire that bus. If the physical bus isn't
correctly terminated and powered before install day, the software side works perfectly
and still shows nothing, which reads as a software fault when it's actually a wiring
issue discovered too late.

**What needs to already be in place, and why:**

- **Bus termination** — a CAN bus needs a 120-ohm termination resistor at each physical
  end of the bus (not at every node in between). Missing or doubled-up termination is
  the single most common cause of a bus that appears to "half work" — some frames get
  through, others are corrupted — which is far more confusing to diagnose after the
  fact than to confirm before the visit.
- **Wiring topology** — a linear bus with short stub lengths to each board, rather than
  a star topology, is the standard CAN wiring practice; long stubs are a common source
  of intermittent errors that only show up under bus load.
- **Boards powered and physically connected before Connect-page testing** — the
  software can only detect a board that is already powered and wired onto the bus; a
  board added after the initial Scan Bus won't appear until a rescan, which is normal,
  not a fault.
- **NodeID planning** — every board on the bus needs a distinct NodeID; if the client's
  boards were pre-configured with NodeIDs by the equipment manufacturer, having that
  list ready before install day means Provisioning can assign recognizable names to the
  correct physical boards immediately instead of guessing by trial and error during
  Scan Bus.
- **Physical channel connectors** — boards connect to the monitored I/O channels via
  the J9/J10 connectors; confirming these are wired to the correct physical
  outputs/inputs on each board ahead of time avoids a channel showing the wrong
  real-world state during verification (stage 4 above).

## A5. Data, Security & Privacy Overview

**Why this document exists:** a client's IT or compliance team will often ask "where
does our data go" and "how is this secured" before approving an install on their
network — especially for an industrial monitoring system with login accounts. Answering
this in writing, in advance, avoids that becoming a blocking question on install day.

**What to state, and why it's true of this system specifically:**

- **All data stays on the client's own PC** — the database (boards, configurations,
  timer presets, audit history, user accounts) lives entirely on the monitoring PC
  itself; nothing is sent to any external server or cloud service, and day-to-day
  operation needs no internet connection at all. This matters most for sites that are
  intentionally air-gapped or have strict data-residency requirements.
- **Login sessions** — once signed in, a session does not expire on its own; this is a
  deliberate design choice for an industrial monitoring tool that shouldn't lock an
  operator out mid-shift, rather than an oversight. It does mean the client is
  responsible for physical/OS-level access control to the monitoring PC itself, since a
  logged-in browser session stays valid indefinitely.
- **Account verification** — new accounts are verified by a one-time email code before
  they can be used, which prevents an account being created with a typo'd or someone
  else's email address going unnoticed.
- **Sensitive configuration at rest** — secrets the application itself needs to
  function (such as its session-signing key and email-sending credentials) are stored
  encrypted on disk, not in plain text, even though they live only on the client's own
  machine.
- **No data shared between sites** — each installation is fully independent; there is
  no shared or central account system across multiple client sites unless explicitly
  set up that way.

## A6. User Accounts & Access Planning

**Why this document exists:** it's tempting to assume a login system implies tiered
permissions (an "admin" who can do more than an "operator") — this system does not
currently have that distinction, and a client who assumes otherwise may create accounts
more freely than they'd want to if they knew every account has identical, full access.

**What to communicate clearly, and why:**

- **Every account has full access** — any signed-in user can view and change anything
  in the system (board configuration, timing settings, firmware pushes, sequence
  control) — there is currently no restricted "view-only" or "read-only operator" role.
- **Access control is therefore a people decision, not a software one** — the client
  should decide who gets an account based on who they'd trust with full control of the
  system today, not on what a permissions screen would technically allow later; there
  is no software safety net currently limiting a given account's actions.
- **Shared accounts are discouraged** — since there's no per-user audit distinction
  beyond who created an account, giving each real person their own login (rather than
  one shared "operator" login for a whole shift) keeps any future troubleshooting or
  audit review meaningful.
- **Plan the initial account list before install day** — deciding in advance who the
  first accounts should belong to (matching A3's handover stage) avoids creating
  accounts ad hoc during the handover itself, when the priority should be walking
  through the Quick Start Card, not deciding who should be trusted with the system.
