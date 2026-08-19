# Embed I/O Monitoring — Linux Installation Guide

A complete, step-by-step guide to installing Embed I/O Monitoring on a Linux machine
(tested on a Raspberry Pi running Debian 12 "bookworm", aarch64). Written in plain
language on purpose — every step also explains *why* it's there.

---

## Before you start

**What you need:**
- A Linux machine (Raspberry Pi or similar Debian-based system)
- Administrator (`sudo`) access — you'll be asked for your password once
- An internet connection during setup (to install PostgreSQL via `apt`)
- About 5-10 minutes

**The files you need, all in one folder** — if you were given a `.zip` file, extract it
first; you should end up with a folder containing:

| File | What it is |
|---|---|
| `EmbedIOMonitoring` | The actual program (no separate Python install needed to run it) |
| `.env` | Configuration — database connection, email settings. Already filled in, nothing to edit. |
| `setup.sh` | One-time setup script — installs the database this app needs |
| `open-app.sh` | Starts the app and opens it in its own window (for use on the Pi's own screen) |
| `RUN_INSTRUCTIONS.md` | Extra reference notes, including optional Kvaser CAN adapter setup |

---

## Quick reference — every command, in order

If you just want to copy-paste the whole thing in one go, here it is start to finish
(assumes the zip file is called `EmbedIOMonitoring-linux.zip` and is sitting in your
home folder — adjust the filename/path if yours is different):

```bash
cd ~
unzip EmbedIOMonitoring-linux.zip -d EmbedIOMonitoring
cd EmbedIOMonitoring
ls -la
bash setup.sh
./open-app.sh
```

The rest of this document explains each of these commands in detail, plus what to do
if something doesn't look right.

---

## Step-by-step installation

**Step 0 — Extract the zip file, if you have one.**
```bash
cd ~
unzip EmbedIOMonitoring-linux.zip -d EmbedIOMonitoring
```
If `unzip` isn't installed, install it first with `sudo apt-get install -y unzip`,
then run the command above again. If you were instead given an already-extracted
folder (not a zip), skip this step.

**Step 1 — Open a terminal.**
If you're sitting at the machine with its own screen and keyboard, open a Terminal
application. If you're connecting remotely, connect via SSH.

**Step 2 — Go into the app's folder.**
```bash
cd ~/EmbedIOMonitoring
```
(adjust the path if you extracted it somewhere else — but everything below assumes
you're standing inside this folder). **This step matters more than it looks** — every
command after this is typed relative to being inside this folder. If you skip it, the
next steps will fail with confusing "file not found" errors even though nothing is
actually missing.

**Verify you're in the right place before continuing:**
```bash
pwd
ls -la
```
`pwd` should print a path ending in `/EmbedIOMonitoring`. `ls -la` should list
`EmbedIOMonitoring`, `.env`, `setup.sh`, and `open-app.sh` — if any of those are
missing, you're either in the wrong folder or the zip wasn't extracted correctly.

**Step 3 — Run the one-time setup script.**
```
bash setup.sh
```
Type your password when asked (you won't see characters appear as you type — that's
normal for a password prompt). This does three things automatically:
1. Installs PostgreSQL (the database this app uses) — skips cleanly if it's already installed
2. Creates the app's own database and a dedicated database user for it — skips cleanly if they already exist
3. Makes the `EmbedIOMonitoring` program file runnable

You should see clean output ending in `Setup complete.` — no warnings, no errors.

**Step 4 — Run the app.**

If you're on the machine's own screen:
```
./open-app.sh
```
This starts the app and opens it in its own window automatically.

If you're connecting remotely (no screen on this machine), start it in the background instead:
```
nohup ./EmbedIOMonitoring > embediomonitoring.log 2>&1 < /dev/null &
disown
```
Then open a browser from **any other device on the same network** and go to:
```
http://<this-machine's-IP-address>:8100
```
(find the IP with `hostname -I` if you don't already know it)

---

## First launch

**Step 1 — Creating your account (first time only).**
Click **Sign Up**. Fill in your name, email, and a password (typed twice to confirm),
then click **Send verification code**.

**Step 2 — Checking your email.**
A 6-digit code arrives by email — this is already fully configured, nothing to set up
yourself. Enter the code and your account is created.

**Step 3 — Everyday use.**
From then on, just use **Sign In** — Sign Up is only ever needed once.

---

## Troubleshooting

**"No such file or directory" when running `setup.sh` or `./open-app.sh`:**
You're not standing inside the app's folder. Run `cd ~/EmbedIOMonitoring` (or wherever
you extracted it) first, then try again. Check you're in the right place with `pwd` —
it should print the folder's full path, ending in `EmbedIOMonitoring`.

**You see lines like `could not change directory ... Permission denied` during
`setup.sh`:**
This has been fixed in the current version of `setup.sh` and should no longer appear.
If you do still see it: it's a harmless, cosmetic warning from a step trying (and
correctly failing) to peek into your private home folder as a different system
account — it doesn't stop anything from actually working. Continue normally.

**The app doesn't seem to start / nothing happens after `./open-app.sh`:**
Check if it's actually running:
```
curl http://127.0.0.1:8100/health
```
If that prints something like `{"ok":true,...}`, it's running fine — the window might
just not have opened if no desktop browser is installed. If it prints nothing or an
error, check `embediomonitoring.log` in the same folder for details.

**Signup says "Email OTP is not configured on this server":**
The `.env` file wasn't set up correctly for this deployment. This shouldn't happen on
a properly prepared install — contact support rather than editing it yourself.

**You want to stop the app:**
```
pkill -f ./EmbedIOMonitoring
```

**You want to check if it's currently running:**
```
curl http://127.0.0.1:8100/health
```
A working response means it's up; a connection error means it's not running.

---

## Hardware note

CAN adapter support on Linux is more limited than on Windows: **Kvaser adapters work**
(see the Kvaser section in `RUN_INSTRUCTIONS.md` for the one-time driver setup they
need), but **Waveshare USB-CAN-FD/USB-CAN-B adapters do not work on Linux at all** —
their drivers only exist for Windows. Everything else (dashboard, database, web UI)
works identically on both platforms.

---

## Uninstalling

**To remove the app itself:**
```
rm -rf ~/EmbedIOMonitoring
```
This only removes the program files. It does **not** touch the database — your board
configurations, accounts, and history are kept, in case you reinstall later.

**To also remove all data (only if you're sure you want this):**
```
sudo -u postgres dropdb embed_io_monitoring
sudo -u postgres dropuser hermes
```
This permanently deletes the database and everything in it. There's no undo — only do
this if you genuinely want a completely fresh start.

---

## Running it automatically on boot (optional, for a permanent deployment)

Create `/etc/systemd/system/embed-io-monitoring.service`:

```ini
[Unit]
Description=Embed I/O Monitoring
After=network.target postgresql.service

[Service]
Type=simple
WorkingDirectory=/home/<your-user>/EmbedIOMonitoring
ExecStart=/home/<your-user>/EmbedIOMonitoring/EmbedIOMonitoring
Restart=on-failure
User=<your-user>

[Install]
WantedBy=multi-user.target
```

Then:
```
sudo systemctl daemon-reload
sudo systemctl enable --now embed-io-monitoring
```

This makes the app start automatically every time the machine boots, without anyone
needing to log in and run it by hand.
