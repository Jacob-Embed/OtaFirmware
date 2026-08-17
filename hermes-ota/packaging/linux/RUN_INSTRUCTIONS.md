# Embed I/O Monitoring — Linux (ARM64 / Raspberry Pi, Debian 12) Build

This is a native Linux build of the app (built and tested on a Raspberry Pi
running Debian 12 "bookworm", aarch64). It contains:

- `EmbedIOMonitoring` — the standalone executable (no Python install needed to run it)
- `.env` — configuration (database connection, ports, mail settings)
- `setup.sh` — one-time setup script (installs PostgreSQL, creates the database)
- `setup-kvaser.sh` — one-time setup script for Kvaser CAN adapters (see below)

## Hardware support on this build

**Kvaser adapters (Leaf Light, etc.) are supported** — see "Kvaser adapter setup" below.
Confirmed working end-to-end (detection, send, and receive) on a Kvaser Leaf Light v2.

**USB-CAN-FD (Waveshare) adapters are not supported on Linux** — that support relies on a
Windows-only DLL (`ControlCANFD.dll`) with no Linux equivalent. The Connect page's
USB-CAN-FD option will never detect hardware on this build. The rest of the app (dashboard,
database, web UI, OTA logic, etc.) works identically to the Windows build either way.

## Kvaser adapter setup

Kvaser's Linux driver isn't something Linux ships with — it has to be built from Kvaser's
own source for your exact kernel. Do this once per machine:

```bash
# Unplug the Kvaser adapter first if it's currently plugged in
bash setup-kvaser.sh
# Now plug the Kvaser adapter in
```

This clones and builds Kvaser's official Linux SDK (`linuxcan`) against your running kernel,
installs the kernel modules + udev rules, and loads them for this session. After that,
plugging/unplugging the adapter (including across reboots) is fully automatic — the udev
rule reloads the driver and recreates the device node with no manual steps.

You'll be prompted for your `sudo` password once, for the package install/module install steps.

Confirm it worked:

```bash
/usr/doc/canlib/examples/listChannels
```

should print your Kvaser device (name, serial number, firmware version) rather than
"Found 0 channel(s)".

## First-time setup

Unlike the Windows build, this one does **not** bundle a portable copy of
PostgreSQL — it uses the system's PostgreSQL package instead (much more
natural on Linux, where installing Postgres via `apt` is a single command).

```bash
unzip EmbedIOMonitoring-linux-arm64.zip -d EmbedIOMonitoring
cd EmbedIOMonitoring
bash setup.sh
```

`setup.sh` will:
1. Install PostgreSQL via `apt` (skips cleanly if already installed)
2. Create the `embed_io_monitoring` database and a `hermes` user for it (skips if they already exist)
3. Make the `EmbedIOMonitoring` binary executable

You'll be prompted for your `sudo` password once, for the package install/database setup steps.

## Running it

```bash
./EmbedIOMonitoring
```

This starts the backend + embedded MQTT broker on port 8100 and serves the web UI. Since this
is typically run headless (no monitor/desktop attached to the Pi), it will **not** try to open a
browser automatically — you'll see a harmless "Missing X server or $DISPLAY" line in the output,
which is expected. Instead, open a browser from any device on the same network and go to:

```
http://<pi-ip-address>:8100
```

(Find the Pi's IP with `hostname -I` if you don't already know it.)

Press `Ctrl+C` in the terminal to stop it, or close the terminal window.

## Running it in the background (so it keeps running after you close the terminal)

```bash
nohup ./EmbedIOMonitoring > embediomonitoring.log 2>&1 < /dev/null &
disown
```

Check it's up:

```bash
curl http://127.0.0.1:8100/health
```

Stop it:

```bash
pkill -f ./EmbedIOMonitoring
```

## Running it automatically on boot (optional)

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

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now embed-io-monitoring
```

## First login

There's no pre-created account. Open the app in a browser and use **Sign up** — a 6-digit
verification code will be emailed to whatever address you enter (SMTP is already configured
in `.env`). Enter the code to finish creating your account, then sign in normally.

## Changing settings

Edit `.env` in this same folder (database connection, ports, mail settings, etc.) and restart
the app for changes to take effect.
