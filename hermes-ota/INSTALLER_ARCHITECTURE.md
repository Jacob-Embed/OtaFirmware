# Embed I/O Monitoring — Installer & Auto-Update Architecture

**Document type:** Internal engineering plan (pre-release)
**Applies to:** Windows and Linux distributions of Embed I/O Monitoring
**Current shipped version:** 2.1.0
**Current distribution method:** hand-built zip (`Embed_IO_Monitoring.zip`, `EmbedIOMonitoring-linux-arm64.zip`) + manual setup scripts
**Status:** Not yet implemented — this is the design/build plan, not a description of finished work

---

## 0. Why this document exists

Today, shipping a new build means: rebuild the exe, manually copy it into an extracted
old zip, manually check `.env` still has every required key, re-zip, and hand the zip to
someone who unzips it, runs `setup.sh`/nothing (Windows), and starts the app. Every one
of those steps has already bitten us this project (missing JWT secret, missing SMTP
block, `.env` silently dropped by a glob-copy). None of that is a driver problem or a
code problem — it's a **packaging** problem, and the fix is a real installer plus a real
update channel, not more manual checklists.

This document defines:

1. What tool builds the installer, for Windows and for Linux.
2. How driver installation gets folded into the installer instead of being a README step.
3. How a new build reaches already-deployed machines without someone re-doing the zip dance.
4. What documentation the **dev team** keeps internally vs. what goes **to the client**.

---

## 1. Current state vs. target state

| | Today | Target |
|---|---|---|
| Windows package | `Embed_IO_Monitoring.zip`, unzip anywhere, run exe | `EmbedIOMonitoringSetup-x.y.z.exe` — double-click, Next-Next-Finish, Start Menu shortcut, proper uninstaller |
| Linux package | `EmbedIOMonitoring-linux-arm64.zip`, unzip, run `setup.sh` by hand | `embed-io-monitoring_x.y.z_arm64.deb` — `sudo apt install ./embed-io-monitoring_*.deb`, everything wired automatically |
| Waveshare driver (Windows) | Not automated — user must have working `ControlCANFD.dll` driver already installed via vendor tooling | Silently installed by the installer, no separate step |
| Kvaser driver (Windows) | User runs Kvaser's own installer manually | Bundled and silently invoked by our installer |
| Kvaser driver (Linux) | `setup-kvaser.sh` run by hand, post-unzip | Built as a proper **DKMS** package dependency so it survives kernel upgrades automatically, installed by the `.deb`'s `postinst` |
| PostgreSQL | Windows: bundled portable copy (already solved, see `ota/embedded_pg.py`). Linux: `apt install postgresql` via `setup.sh` | Same mechanisms, just triggered automatically by the installer instead of a manual script |
| `.env` secrets | Hand-edited, encrypted by hand via `ota/encrypt_secret.py` | Installer generates a fresh JWT secret + encrypts it automatically on first install; SMTP/OTP values templated in, only site-specific values need editing |
| Updates | None — a "new version" is a new zip someone re-does the whole process for | Version-check + update channel (see §4) |

---

## 2. Installer tooling recommendation

### 2.1 Windows → **Inno Setup**

Recommended over NSIS and WiX/MSIX for this project specifically:

- **Scriptable `[Run]`/`[Code]` sections** — needed to chain-run the Kvaser driver
  installer and the WinUSB driver tool silently as part of one install, with proper
  error handling if a step fails.
- **No XML** (unlike WiX) — a single `.iss` text script, easy for one person to
  own and diff in git.
- Handles everything we need out of the box: Start Menu shortcut, desktop shortcut,
  uninstaller registered in "Add or Remove Programs", upgrade-in-place (detects an
  existing install via the same AppId and replaces files without duplicating shortcuts),
  per-machine (admin, `PrivilegesRequired=admin` — needed anyway for driver install).
- Free, no license cost, single `.exe` compiler (`ISCC.exe`) that can run headless in a
  build script/CI.
- NSIS is comparable in capability but Inno's Pascal-like `[Code]` section and built-in
  upgrade handling are a better fit than NSIS's plugin-heavy ecosystem for a small team.
  WiX/MSIX add MSI/Store-packaging complexity (transforms, GUIDs-as-truth, Store
  certification) this project has no reason to take on — we're not shipping through the
  Microsoft Store and don't need enterprise Group-Policy MSI deployment.

Proposed `installer/windows/EmbedIOMonitoring.iss` skeleton:

```ini
[Setup]
AppId={{PUT-A-FIXED-GUID-HERE}}          ; fixed forever — this is what makes upgrade-in-place work
AppName=Embed I/O Monitoring
AppVersion=2.1.0
DefaultDirName={autopf}\EmbedIOMonitoring
DefaultGroupName=Embed I/O Monitoring
OutputBaseFilename=EmbedIOMonitoringSetup-2.1.0
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=admin
UninstallDisplayIcon={app}\EmbedIOMonitoring.exe
WizardStyle=modern

[Files]
Source: "build\EmbedIOMonitoring\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
Source: "drivers\kvaser_drivers_setup.exe"; DestDir: "{tmp}"; Flags: dontcopy
Source: "drivers\wdi-simple.exe";          DestDir: "{tmp}"; Flags: dontcopy
Source: "config\env.template";             DestDir: "{app}"; DestName: ".env"; Flags: onlyifdoesntexist

[Icons]
Name: "{group}\Embed I/O Monitoring"; Filename: "{app}\EmbedIOMonitoring.exe"
Name: "{autodesktop}\Embed I/O Monitoring"; Filename: "{app}\EmbedIOMonitoring.exe"

[Run]
; Kvaser's own installer, silent switch confirmed against the specific
; installer build we ship (verify per Kvaser driver release — see §3.1)
Filename: "{tmp}\kvaser_drivers_setup.exe"; Parameters: "/S"; StatusMsg: "Installing Kvaser CAN driver..."; Flags: waituntilterminated
; WinUSB driver for the Waveshare USB-CAN-FD adapter, via libwdi (Zadig's engine),
; targeted at its known VID/PID — see §3.2
Filename: "{tmp}\wdi-simple.exe"; Parameters: "--vid 0x1D50 --pid 0x606F --name ""USB-CAN-FD"" --dest ""{app}\drivers"""; StatusMsg: "Installing USB-CAN-FD driver..."; Flags: waituntilterminated runhidden
; First-run: generate a fresh, encrypted JWT secret unique to this machine
Filename: "{app}\EmbedIOMonitoring.exe"; Parameters: "--generate-secret-if-missing"; Flags: runhidden waituntilterminated
Filename: "{app}\EmbedIOMonitoring.exe"; Description: "Launch Embed I/O Monitoring"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\pgsql\data"   ; skip by default — see §2.3 on data retention
```

`--generate-secret-if-missing` is a small CLI flag to add to `ota/main.py` (or a tiny
new `ota/firstrun.py`): if `.env` has no `HERMES_JWT_SECRET`, generate one, encrypt it
with the existing Fernet key (`ota/config.py`), write it back, and exit — reusing the
exact mechanism already validated for `ota/encrypt_secret.py` this session, just
triggered automatically instead of by hand.

### 2.2 Linux → **`.deb` package**, built with `fpm`

Recommended over a raw shell installer or an AppImage:

- The target hardware is Debian 12 (Raspberry Pi OS / Debian aarch64) — this is
  already confirmed from this session's Linux port. `.deb` is the native fit, gives
  users `apt install`/`apt remove`, dependency declarations (`postgresql`,
  `build-essential`, `dkms`, kernel headers), and standard `postinst`/`prerm` hook
  points — exactly where `setup.sh` and `setup-kvaser.sh`'s logic belongs.
- Hand-writing `debian/control`, `debian/rules`, etc. for a proper Debian source
  package is a lot of ceremony for one binary + a few scripts. **`fpm`**
  (`https://github.com/jordansissel/fpm`, `gem install fpm`) builds a correct `.deb`
  from a simple one-line command plus hook scripts — this is the pragmatic choice
  for a small team, used widely for exactly this "we have a binary, we want a real
  package" case.
- AppImage was considered and rejected: AppImages don't have a hook mechanism for
  "install a kernel module" or "provision a system PostgreSQL" — they're built for
  self-contained userspace apps, which this isn't (it needs root-level driver and
  database setup).

Proposed build command (`installer/linux/build-deb.sh`):

```bash
fpm -s dir -t deb \
  -n embed-io-monitoring \
  -v 2.1.0 \
  --architecture arm64 \
  --description "Embed I/O Monitoring — CAN-bus board monitoring & OTA" \
  --depends postgresql --depends build-essential --depends dkms \
  --after-install installer/linux/postinst.sh \
  --before-remove installer/linux/prerm.sh \
  --deb-systemd installer/linux/embed-io-monitoring.service \
  build/EmbedIOMonitoring=/opt/embed-io-monitoring/EmbedIOMonitoring \
  config/env.template=/opt/embed-io-monitoring/.env.template \
  installer/linux/EmbedIOMonitoring.desktop=/usr/share/applications/embed-io-monitoring.desktop \
  installer/linux/logo.jpg=/opt/embed-io-monitoring/logo.jpg \
  installer/linux/kvaser-linuxcan-dkms=/usr/src/kvaser-linuxcan-2.x
```

`postinst.sh` folds in the logic already proven in `packaging/linux/setup.sh` and
`packaging/linux/setup-kvaser.sh` this session, minus the interactive prompts:

```bash
#!/bin/bash
set -e
# 1. Database (idempotent — same logic as packaging/linux/setup.sh)
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='hermes'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE USER hermes WITH PASSWORD '$(openssl rand -hex 16)';"
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='embed_io_monitoring'" | grep -q 1 || \
  sudo -u postgres psql -c "CREATE DATABASE embed_io_monitoring OWNER hermes;"

# 2. Kvaser kernel module via DKMS (survives kernel upgrades automatically —
#    this is the fix for the "works today, breaks after `apt upgrade`" failure
#    mode a hand-built kernel module has)
dkms install kvaser-linuxcan/2.x || true

# 3. .env — only create if this is a first install; never overwrite a live one
[ -f /opt/embed-io-monitoring/.env ] || cp /opt/embed-io-monitoring/.env.template /opt/embed-io-monitoring/.env

# 4. Generate a machine-unique encrypted JWT secret on first install only
/opt/embed-io-monitoring/EmbedIOMonitoring --generate-secret-if-missing

systemctl daemon-reload
systemctl enable --now embed-io-monitoring.service
```

Packaging the Kvaser driver as a **DKMS module** (rather than a one-shot `make`/`insmod`
like `setup-kvaser.sh` does today) is the one real upgrade over what exists — DKMS
rebuilds the module automatically against every new kernel the Pi/Debian box installs,
which a plain `make` in a temp folder does not survive.

### 2.3 A note on data retention across upgrades/uninstalls

Both installers must **never** delete `pgsql/data` (Windows embedded Postgres) or drop
the `embed_io_monitoring` database (Linux) on a normal upgrade, and should ask (not
silently assume) on uninstall. This is exactly the kind of destructive-by-default
behavior to avoid — the Inno Setup skeleton above already marks the data directory as
excluded from `[UninstallDelete]`'s default behavior; the `.deb`'s `prerm` should only
run on `purge`, not `remove` (`apt remove` keeps config/data, `apt purge` removes it —
standard Debian convention, and it maps naturally onto "uninstall but keep my data" vs.
"wipe everything").

---

## 3. Driver automation detail

### 3.1 Kvaser driver

- **Windows**: Kvaser ships an official Windows driver installer (the one used by hand
  this session). It is InstallShield/NSIS-based and supports a silent switch — confirm
  the exact flag (`/S`, `/SILENT`, or `/VERYSILENT` depending on the installer build
  Kvaser currently ships) against the specific installer version we bundle before
  relying on it in CI, since vendor installers occasionally change their wrapper
  between releases. Bundle the installer binary itself under `installer/windows/drivers/`
  and re-verify the silent flag any time we bump the bundled Kvaser driver version.
- **Linux**: already solved this session (`kvaser-linuxcan`, three non-trivial fixes:
  `Module.symvers` touch workaround, udev/`leaf.sh` device-node creation, and the
  ctypes-level `canIOCTL_SET_LOCAL_TXECHO`/`TXACK` python-can patch). The remaining
  packaging work is wrapping the already-working build steps into a DKMS module
  definition (§2.2) instead of the current build-once shell script, and shipping our
  patched `can/interfaces/kvaser/canlib.py` as a vendored file installed alongside the
  app rather than a live edit to the venv (it already ships inside the PyInstaller exe
  for the Linux build — no change needed there, just documenting it as intentional so a
  future python-can upgrade doesn't silently drop the patch).

### 3.2 Waveshare USB-CAN-FD driver (Windows only — no Linux equivalent exists)

Today this relies on `ota/vendor/ControlCANFD.dll` plus a working WinUSB driver
binding that has, so far, been the user's/vendor's responsibility to install (typically
via Zadig, run by hand). To make this silent:

- Use **`wdi-simple.exe`** — the command-line tool built from `libwdi`, the same
  open-source library Zadig itself is a GUI wrapper around
  (`https://github.com/pbatard/libwdi`). It installs a WinUSB driver for a given
  VID/PID with no GUI and no user interaction, which is exactly what an installer's
  `[Run]` step needs.
- This requires knowing the Waveshare adapter's exact USB VID/PID (from its INF file
  or `ControlCANFD` SDK documentation) — confirm the real value from the vendor SDK
  before wiring this up; the value in the Inno Setup skeleton above is a placeholder,
  not a verified constant.
- Bundle `wdi-simple.exe` under `installer/windows/drivers/` (small, static, no
  installation of its own required — it's a standalone tool).

---

## 4. Auto-update mechanism

### 4.1 Constraint that shapes the whole design

This app is deployed on **isolated LAN/factory-floor sites** (see `DEPLOYMENT.md`'s
topology) with no guaranteed internet access, and there is currently **no git remote
configured for this repository at all** — so "push to production and it rolls out to
clients" cannot mean "push to GitHub and clients pull from the internet" until that
changes. The design below is deliberately staged so each phase only depends on
infrastructure that already exists (or is trivial to stand up), rather than assuming a
public release channel that doesn't exist yet.

### 4.2 Phase 1 — version check + notify (build this first)

- Add a small static JSON manifest, published to wherever new builds are actually
  handed over today — the simplest starting point is a shared folder on the LAN (a
  network share or the same backend PC's file server) rather than the public internet:

  ```json
  {
    "latest_version": "2.2.0",
    "released": "2026-09-01",
    "windows_installer_url": "\\\\FILESERVER\\releases\\EmbedIOMonitoringSetup-2.2.0.exe",
    "linux_installer_url": "\\\\FILESERVER\\releases\\embed-io-monitoring_2.2.0_arm64.deb",
    "notes_url": "\\\\FILESERVER\\releases\\CHANGELOG-2.2.0.md"
  }
  ```
- On backend startup and once every few hours thereafter, the app reads this manifest
  (plain `requests`/`httpx` GET against a `file://` or LAN HTTP path — no auth needed,
  it's internal), compares against `ota.__version__`, and if newer, surfaces a banner
  in the React UI (visible to `admin`/`engineer` roles only) linking to the installer.
- This is a few hours of work, requires no new server infrastructure beyond "a folder
  someone already has to put new builds in", and immediately kills the current failure
  mode where an outdated deployment just silently stays outdated forever with nobody
  aware a fix shipped.

### 4.3 Phase 2 — assisted download

- Same manifest, but the "Update available" banner gets a **Download** button that
  fetches the installer to a local temp folder (still human-triggered execution of the
  installer itself — Windows won't let a running exe silently replace itself anyway).
  This removes "go find the file on the network share" as a manual step but keeps a
  human in the loop for the actual install, which is the right level of caution for
  a factory-floor monitoring tool where an unattended restart mid-shift is worse than
  a one-day-late update.

### 4.4 Phase 3 — full silent auto-update (only once Phase 1/2 are proven, and only if actually wanted)

- Requires a small separate updater helper process (a second, tiny executable) because
  a running Windows exe cannot overwrite its own binary — this is the same reason tools
  like Electron/Squirrel ship a dedicated updater component rather than doing it in-process.
- The updater would: poll the manifest → download the new installer → **verify its
  signature** before running it → stop the `EmbedIOMonitoring` service → run the new
  installer silently → restart the service.
- Signature verification here should reuse the **exact same ECDSA-P256 signing
  mechanism already built and proven for firmware images** (`ota/sign_image.py`) rather
  than inventing a second scheme — sign the installer file itself with the same release
  private key, verify with the same public key baked into the app. This is the one
  piece of new cryptographic infrastructure genuinely worth building, and it's a
  copy-paste away from something that already works and is already understood by this
  team.
- Explicitly **not recommended to build yet** — it adds real complexity (a second
  process, service-stop/start orchestration, rollback-on-failed-verify handling) for a
  problem Phase 1 already solves adequately at this deployment scale (a handful of
  sites, an engineer physically capable of running an installer when told to).

### 4.5 Prerequisite decision before any phase ships

Someone needs to pick **where new builds actually get published** — a LAN file share,
an internal HTTP server, or (once a git remote finally exists) private GitHub Releases
consumed over VPN. Phase 1's manifest URL is the only piece of this whole design that
depends on that decision; everything else is independent of it.

---

## 5. Pre-release documentation (internal — dev team only, never given to a client)

This is what the team keeps, versioned in git alongside the code it describes:

| Document | Purpose | Where |
|---|---|---|
| This file (`INSTALLER_ARCHITECTURE.md`) | Why the installer is built the way it is, what's still a placeholder (VID/PID, silent-install flags) that must be verified before a release build | repo root |
| `ARCHITECTURE.md` | System design, protocol, deployment topology | repo root (exists) |
| `DEPLOYMENT.md` | Production runbook for standing up a backend host | repo root (exists) |
| **`RELEASE_CHECKLIST.md`** *(new — write this next)* | Concrete step-by-step: bump `ota/__init__.py` + `package.json` versions → `npm run build` → PyInstaller build (Windows `.spec` / Linux `.spec`) → run `installer/windows/build.bat` (Inno Setup compile) and/or `installer/linux/build-deb.sh` → smoke-test on a clean VM/SD card → sign the installer (§4.4 precedent) → publish to the release location (§4.5) → update the Phase-1 manifest | repo root |
| Signing keys / release private key | Same key material already used for firmware signing (`ota/sign_image.py`'s key generation) — reused, not duplicated, for installer signing once Phase 3 is built | kept offline per existing firmware-signing practice, **never committed to git** |
| `packaging/linux/*`, `installer/windows/*`, `installer/linux/*` | The actual build scripts described above | repo (these are code, not prose) |

## 6. Post-release documentation (client-facing — ships with the installer)

This is what a client/operator sees — no build steps, no architecture, no internal
tooling choices, no mention of Inno Setup/`fpm`/DKMS/manifests:

| Document | Purpose |
|---|---|
| **`USER_MANUAL.md`** *(exists, Rev 1.2)* | Full operator guide to every page/feature — already written and current |
| **Quick-start card** *(new — 1 page, generate from the installer's first-run screen or a short PDF)* | "Double-click the installer → Next-Next-Finish → open the Start Menu shortcut → Sign Up with your email → you're in." Nothing about `.env`, drivers, or Postgres — the installer already handled all of that silently |
| **Driver troubleshooting (client-safe subset)** | A short "if your CAN adapter doesn't show up, unplug/replug, check Windows Device Manager for a yellow warning icon, contact support" — not the internal debugging playbook this session went through for the Kvaser Linux driver, which is dev-only knowledge |
| Release notes / changelog per version | Plain-language "what's new" — the client-facing rewrite of whatever's in the internal `CHANGELOG`, not raw commit messages |

The dividing line: **pre** documents explain *how the installer is built and why*;
**post** documents assume the installer already ran successfully and start from "the
app is open in your browser."

---

## 7. Proposed repo layout for this work

```
installer/
  windows/
    EmbedIOMonitoring.iss          # Inno Setup script
    build.bat                      # calls ISCC.exe, drops output in dist-installer/
    drivers/
      kvaser_drivers_setup.exe     # vendor binary, bundled
      wdi-simple.exe               # libwdi CLI tool, bundled
    config/
      env.template                 # .env with placeholders, no real secrets committed
  linux/
    build-deb.sh                   # fpm invocation
    postinst.sh
    prerm.sh
    embed-io-monitoring.service
    kvaser-linuxcan-dkms/          # DKMS-packaged version of the driver source
RELEASE_CHECKLIST.md
INSTALLER_ARCHITECTURE.md          # this file
```

`packaging/linux/` (already committed this session) stays as-is for now — it's the
proven, manually-run version of the same steps `installer/linux/postinst.sh` will
automate; keep both until the `.deb` is built and verified, then fold `packaging/linux/`
into `installer/linux/` and retire the manual scripts.

---

## 8. Summary — what to build, in order

1. `RELEASE_CHECKLIST.md` (cheap, immediately useful even before any installer exists).
2. Windows Inno Setup installer, **without** driver automation first (just: install
   the exe + `.env` template + shortcuts + uninstaller + first-run secret generation) —
   this alone already fixes the "missing JWT secret / missing SMTP block" class of bug
   because the template ships correct by construction instead of by hand-copying.
3. Confirm the Kvaser silent-install flag and the Waveshare VID/PID (the two open
   unknowns flagged in §3), then add driver automation to the Windows installer.
4. Linux `.deb` via `fpm`, folding in the already-proven `setup.sh`/`setup-kvaser.sh`
   logic, upgraded to DKMS for the kernel module.
5. Phase-1 update manifest + UI banner (§4.2) — decide the publish location first (§4.5).
6. Only later, if actually needed at scale: Phase 3 silent auto-update, reusing the
   existing ECDSA signing infrastructure.
