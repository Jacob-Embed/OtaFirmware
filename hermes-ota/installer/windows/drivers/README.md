# Driver binaries — now optional (auto-download is the default)

As of the current `EmbedIOMonitoring.iss`, this folder is **empty by default and that's
fine** — the installer downloads both driver installers automatically during setup and
installs them silently. Downloading is done via plain PowerShell (`DownloadFile` in the
`[Code]` section, using `System.Net.WebClient`) — **no third-party Inno Setup plugin is
involved.** An earlier version of this script used the "Inno Download Plugin"
(`idp.iss`/`idp.dll`); that plugin turned out to be genuinely dead by the time this was
actually built and tested — its original host (`bitbucket.org/mitrich_k`) has been taken
down entirely, and every GitHub mirror found only carries its source `.iss` file, not
the compiled `.dll` it depends on, so it can no longer actually be obtained. Nothing
extra needs to be downloaded or installed for the auto-download mechanism itself to
work — this was confirmed by actually compiling and running both build modes end to end
against the real installed Inno Setup 6.7.3.

You only need to put real files in this folder for one specific case:

## When to actually drop files in this folder

**Only if the install site has no internet access at install time.** Dropping a real
copy of either file here before compiling switches that driver from
"download-during-install" to "bundled-inside-the-installer" automatically — the `.iss`
detects the file's presence at compile time (`#ifexist`) and does the right thing with
no other configuration needed. If the site has internet on install day, leave this
folder empty and ignore the rest of this file.

## `kvaser_drivers_setup.exe`

If bundling: download Kvaser's current Windows driver installer from their site and
place it here under this exact name.

If relying on auto-download: `EmbedIOMonitoring.iss` defaults to pulling this from
**your own FTP release server** (`KvaserDownloadUrl` near the top of the script) rather
than Kvaser's own site, since Kvaser doesn't publish a confirmed stable direct-download
link. Set that up once:

1. **Reuse the same FTP server already set up for the update-check manifest**
   (`INSTALLER_ARCHITECTURE.md` §4 / the FileZilla Server steps from earlier) — same
   host, same release folder.
2. Download Kvaser's current Windows driver installer yourself, once, and upload it to
   that FTP folder as `kvaser_drivers_setup.exe`.
3. Update `KvaserDownloadUrl` in `EmbedIOMonitoring.iss` (or pass
   `/DKvaserDownloadUrl=...` via `build.bat`) with the real host/credentials, e.g.:
   ```
   ftp://release:realpassword@192.168.1.50/kvaser_drivers_setup.exe
   ```
4. **Test the URL works before trusting it in the installer** — same PowerShell
   one-liner as before:
   ```powershell
   (New-Object System.Net.WebClient).DownloadFile("ftp://release:realpassword@192.168.1.50/kvaser_drivers_setup.exe", "$env:TEMP\test.exe")
   ```
   If that downloads a real file, the installer's `DownloadFile` function (which uses
   `System.Net.WebClient` the same way) will work the same way — this is exactly how it
   was proven to work, not a guess.

**Security note:** the FTP username/password end up embedded in plain text inside the
compiled installer `.exe` (anyone could extract them with a strings/hex viewer). Since
this credential only grants read access to a folder of public-within-your-org installer
files — not anything sensitive — that's a low-severity, acceptable trade-off, but don't
reuse a password that protects anything else. A dedicated, low-privilege FTP account
scoped to just this one release folder is the safer setup either way.

Whether downloaded or bundled, **confirm the `/S` silent switch actually works** against
the exact installer build in use: run it once by hand with `/S` and check no window
pops up. Vendor installer wrappers occasionally change between driver releases.

## `wdi-simple.exe`

The command-line tool from `libwdi` (the open-source engine behind Zadig:
`https://github.com/pbatard/libwdi`) — installs a WinUSB driver for a given USB VID/PID
silently, no GUI.

The auto-download URL already wired into `EmbedIOMonitoring.iss` —
`https://github.com/pbatard/libwdi/releases/latest/download/wdi-simple.exe` — is a real,
stable GitHub "latest release" link; it doesn't need updating by hand and this file
usually doesn't need to be bundled at all, even for offline sites, unless you'd rather
not depend on GitHub being reachable.

**The VID/PID in `EmbedIOMonitoring.iss`'s `[Run]` section (`0x1D50`/`0x606F`) is a
placeholder — not verified.** Find the Waveshare USB-CAN-FD adapter's real VID/PID
(plug it in, Device Manager → the adapter → Properties → Details → "Hardware Ids") and
update the `--vid`/`--pid` values before shipping.

## The download mechanism itself

Plain PowerShell (`System.Net.WebClient.DownloadFile`, invoked via `Exec` from the
`[Code]` section's `DownloadFile` function) — no plugin, no extra download, no setup
step. This was a change made after discovering the previously-planned Inno Download
Plugin is no longer obtainable; the PowerShell approach needs nothing beyond what's
already on any Windows machine, and both build modes (full and update-only) were
actually compiled and produced working installers using it.
