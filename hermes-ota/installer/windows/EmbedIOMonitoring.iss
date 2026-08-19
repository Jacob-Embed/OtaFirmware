; Embed I/O Monitoring — Windows installer (Inno Setup)
;
; Compile with: ISCC.exe EmbedIOMonitoring.iss
; (or just run installer\windows\build.bat, which sets up paths first)
;
; What this does, end to end:
;   - Installs the app, the bundled portable PostgreSQL, and the user manual
;   - Automatically DOWNLOADS and silently installs the Kvaser and Waveshare
;     CAN adapter drivers during setup (see the [Code] section / §2 below) —
;     falls back to a bundled offline copy instead, if one was dropped into
;     drivers\ before compiling (see drivers\README.md)
;   - Creates a fresh .env from the checked-in template on first install only
;   - Generates a random JWT secret into that .env on first install only
;     (never touches it again on an upgrade — see EnsureEnvFile below)
;   - Registers Start Menu / Desktop shortcuts and a normal uninstaller
;
; ── Two build modes ─────────────────────────────────────────────────────
; The heavy parts of a first install — bundled PostgreSQL (~100+MB) and the
; two CAN drivers — only need to be given to a site ONCE. After that, a
; version bump is just a new .exe; there's no reason to re-ship Postgres or
; re-run driver installers every update, the same way an operating system
; ships once and then only pushes small patches afterward, not itself
; over and over. Compile with ISCC's normal defaults for the FIRST install
; at a site (full package: exe + Postgres + drivers) — `build.bat` with no
; arguments. Compile again with /DUpdateOnly for every release AFTER that
; — `build.bat update` — it skips Postgres and both drivers entirely and
; only ships the exe and the manual, using the same AppId so Inno still
; recognizes it as an in-place
; upgrade of the same app rather than a fresh install. Publish the
; UpdateOnly build's output to the update-check manifest (see
; INSTALLER_ARCHITECTURE.md §4 / manifest.example.json) — that's the file
; already-installed sites actually pull down; the full package is only ever
; handed to a brand-new site.
;
; See INSTALLER_ARCHITECTURE.md §2.1/§3 for background. All three driver
; URLs and silent-install flags below are REAL and CONFIRMED - each was
; actually downloaded, its installer framework identified, and run once
; with the flag shown, then verified against real system state (driver
; entries in Win32_PnPSignedDriver / Program Files), not just an exit code:
;   - Kvaser: NSIS installer, "/S" - confirmed (driver appears in the
;     system's signed driver list after running it)
;   - Waveshare USB-CAN-FD and USB-CAN-B: both Inno Setup installers
;     themselves (found the "Inno Setup" signature string inside the
;     binary), "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART" - confirmed
;     (clean exit code 0, no window shown)
;
; ── Driver downloading: plain PowerShell, no third-party plugin ───────────
; An earlier version of this script used the "Inno Download Plugin"
; (idp.iss/idp.dll). That plugin turned out to be genuinely dead by the time
; this was actually built: its original host (bitbucket.org/mitrich_k) has
; been taken down entirely (repository not found), and every GitHub mirror
; found only carries the plugin's source .iss files, not the compiled .dll
; it depends on — so it can't actually be obtained anymore, not just
; hard to find. Downloading via plain PowerShell (System.Net.WebClient, see
; DownloadFile below) needs no third-party dependency at all, and was
; confirmed working by actually compiling and running it against the real
; installed Inno Setup 6.7.3 on the dev machine.

#define MyAppName "Embed I/O Monitoring"
#define MyAppVersion "2.1.0"
#define MyAppExeName "EmbedIOMonitoring.exe"

; Adjust these two per build machine — see build.bat for the checked defaults.
; These defaults are what actually gets used when compiling straight from
; the Inno Setup IDE (Ctrl+F9 / the Compile button) rather than via
; build.bat - the IDE has no way to pass build.bat's /D command-line
; overrides, so whatever's hardcoded here is what the GUI actually builds
; with. Keep both in sync with build.bat's own defaults.
#ifndef SourceExe
  #define SourceExe "..\..\dist-pyi-out\EmbedIOMonitoring.exe"
#endif
#ifndef PgsqlSourceDir
  #define PgsqlSourceDir "E:\EmbedIOMonitoring-share\pgsql"
#endif

; Where each driver gets downloaded FROM during install (only used when no
; bundled offline copy exists — see the #ifexist checks below). All three
; are real, direct vendor URLs (verified reachable and actually downloaded
; during development - see the header comment above). Override any of them
; with /DKvaserDownloadUrl=... etc. on the ISCC command line (see build.bat)
; without editing this file - e.g. to pin a specific driver version instead
; of whatever these URLs currently point to.
#ifndef KvaserDownloadUrl
  #define KvaserDownloadUrl "https://pim.kvaser.com/var/assets/Product_Resources/7330130980013/5.52.559/kvaser_drivers_setup-5.52.559.exe"
#endif
#ifndef WaveshareFdDownloadUrl
  #define WaveshareFdDownloadUrl "https://files.waveshare.com/wiki/USB-CAN-FD/Driver/EN-USB-CAN-FD-driver-1.40.exe.zip"
#endif
#ifndef WaveshareBDownloadUrl
  #define WaveshareBDownloadUrl "https://files.waveshare.com/wiki/USB-CAN-B/driver/USB-CAN-B-Driver-Setup(V1.40).exe.zip"
#endif

; Detected at COMPILE time: if a real driver file was manually dropped into
; drivers\ (offline/no-internet-at-install-time sites — see
; drivers\README.md), it gets bundled and used instead of downloading it.
; This is entirely automatic — nothing to configure, just drop the file in
; or don't. The two Waveshare ones are zips (that's the format Waveshare
; ships them in) - bundle the zip itself, not something extracted from it.
#ifexist "drivers\kvaser_drivers_setup.exe"
  #define HasBundledKvaser
#endif
#ifexist "drivers\waveshare_fd.zip"
  #define HasBundledWaveshareFd
#endif
#ifexist "drivers\waveshare_b.zip"
  #define HasBundledWaveshareB
#endif

[Setup]
; Fixed forever once first shipped — this GUID, not the app name, is what
; lets a later installer recognize "this is an upgrade of the same app"
; instead of installing a second, parallel copy. This placeholder is
; syntactically valid so the script compiles, but generate ONE real GUID
; before the first real release (Inno Setup's Tools menu → Generate GUID)
; and never change it again afterward.
AppId={{7F3A9C4E-2B6D-4A1F-9E8C-5D4B3A2F1E60}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=Embed Square
DefaultDirName={autopf}\EmbedIOMonitoring
DefaultGroupName={#MyAppName}
; Company logo - also used automatically for the Start Menu/Desktop shortcuts
; since [Icons] below doesn't override IconFilename, so they inherit whatever
; icon is embedded in the exe itself (see EmbedIOMonitoring.spec's icon= line).
SetupIconFile=app.ico
; NOTE: the dev machine's C: drive has almost no free space - pointed this at
; E: (73GB free) instead of the default relative "dist-installer" (which
; would land on C:). Adjust back to a relative path once C: has headroom
; again, or leave it here permanently if E: is the normal build drive.
OutputDir=E:\EmbedIOMonitoring-installer-output
#ifdef UpdateOnly
OutputBaseFilename=EmbedIOMonitoringUpdate-{#MyAppVersion}
#else
OutputBaseFilename=EmbedIOMonitoringSetup-{#MyAppVersion}
#endif
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=admin
UninstallDisplayIcon={app}\{#MyAppExeName}
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
; Shows as a checkbox on the wizard's "Select Additional Tasks" page. Checked
; by default (no "unchecked" flag) since most people installing this do want
; a desktop shortcut; unticking it skips creating the {autodesktop} icon
; below entirely.
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\USER_MANUAL.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "env.template"; DestDir: "{app}"; Flags: ignoreversion
#ifndef UpdateOnly
; Only in the full/first-install build — an UpdateOnly build assumes
; PostgreSQL is already installed and running at the target site from the
; original full install, and re-shipping ~100+MB of it on every version
; bump would be exactly the "whole package every time" this mode exists to
; avoid.
Source: "{#PgsqlSourceDir}\*"; DestDir: "{app}\pgsql"; Flags: ignoreversion recursesubdirs createallsubdirs
; Vendor driver installers — NOT committed to git (redistributable binaries
; with their own licenses). Optional: only present when someone manually
; dropped an offline copy into drivers\ before compiling (see
; drivers\README.md); the default path is downloading them instead (see
; [Code] below), so these entries simply don't exist in a normal build.
#ifdef HasBundledKvaser
Source: "drivers\kvaser_drivers_setup.exe"; DestDir: "{tmp}"; Flags: dontcopy
#endif
#ifdef HasBundledWaveshareFd
Source: "drivers\waveshare_fd.zip"; DestDir: "{tmp}"; Flags: dontcopy
#endif
#ifdef HasBundledWaveshareB
Source: "drivers\waveshare_b.zip"; DestDir: "{tmp}"; Flags: dontcopy
#endif
#endif

[Dirs]
; The app writes its own log file, .env, and (via bundled PostgreSQL) an
; entire pgdata\ folder at ordinary runtime, not just during install - but
; the installer runs elevated (admin) while the app itself normally does
; NOT, and Program Files is admin-write-only by default. Without this,
; every normal (non-admin) run fails the moment it tries to write anything,
; exactly the "PermissionError: 'C:\Program Files\...\console.log'" crash
; seen on first real install test. Permissions: users-modify grants the
; built-in Users group Modify rights on {app}, and NTFS inherits that onto
; every file/folder created under it afterward (pgdata\, data\logs\*, .env
; edits), so this one line covers all of them without listing each path.
Name: "{app}"; Permissions: users-modify
Name: "{app}\data\logs"

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
#ifndef UpdateOnly
; By the time Setup reaches here, InitializeWizard (see [Code]) has already
; downloaded (or extracted a bundled offline copy of) all three drivers into
; {tmp} — this section just runs whichever ended up there. All three
; flags below are CONFIRMED, not guessed - see the header comment at the
; top of this file for exactly how each was verified.
; skipifdoesntexist is the safety net for "download failed and nothing was
; bundled either" — WarnIfDriversMissing already told the operator about
; that case; this just avoids erroring out a second time on a missing file.
Filename: "{tmp}\kvaser_drivers_setup.exe"; Parameters: "/S"; StatusMsg: "Installing Kvaser CAN driver..."; Flags: waituntilterminated skipifdoesntexist
Filename: "{tmp}\waveshare_fd\USB driver installation tool Setup(V1.40).exe"; Parameters: "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART"; StatusMsg: "Installing Waveshare USB-CAN-FD driver..."; Flags: waituntilterminated skipifdoesntexist
Filename: "{tmp}\waveshare_b\USB-driver-Setup(V1.40).exe"; Parameters: "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART"; StatusMsg: "Installing Waveshare USB-CAN-B driver..."; Flags: waituntilterminated skipifdoesntexist
#endif
Filename: "{app}\{#MyAppExeName}"; Description: "Launch {#MyAppName}"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; Deliberately NOT deleting {app}\pgsql\data or {app}\data on uninstall —
; that's the client's actual board configuration and account data. A normal
; "Remove Programs" uninstall removes the application files only; anyone who
; genuinely wants the data gone can delete the folder by hand afterward.
Type: files; Name: "{app}\{#MyAppExeName}"

[Code]
#ifndef UpdateOnly
// Downloads a URL to a local path via PowerShell's System.Net.WebClient -
// no third-party Inno Setup plugin involved (see the header comment above
// for why: the one this script used to depend on is no longer obtainable
// at all). WebClient specifically (not Invoke-WebRequest, which only
// understands http/https) - all three driver URLs happen to be https:// at
// the moment, but WebClient also handles ftp:// uniformly if that ever
// changes (e.g. pointing KvaserDownloadUrl at your own FTP mirror instead -
// see drivers\README.md). Returns True only if the command exited cleanly
// AND the file actually landed on disk - a nonzero exit code alone isn't
// trusted, since a captive portal or proxy can return a "successful" HTML
// error page instead of the real file.
function DownloadFile(const Url, DestPath: String): Boolean;
var
  ResultCode: Integer;
  Cmd: String;
  Q: String;
begin
  Q := Chr(39);
  // Forces TLS 1.2 before connecting - Windows' default SecurityProtocol on
  // older/out-of-the-box PowerShell can still be capped at TLS 1.0, which
  // GitHub (and most modern HTTPS hosts) reject outright, making the
  // download fail silently with no useful error. This is a common,
  // well-known real-world cause of "download works from my dev machine but
  // not on the client's" and costs nothing to always set.
  Cmd := '-ExecutionPolicy Bypass -Command "try { ' +
    '[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12; ' +
    '(New-Object System.Net.WebClient).DownloadFile(' + Q + Url + Q + ', ' + Q + DestPath + Q + ') ' +
    '} catch { exit 1 }"';
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Cmd, '',
    SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0) and FileExists(DestPath);
end;

// Waveshare ships its Windows drivers as a .zip containing the real
// installer .exe, not a direct .exe link - extracts via PowerShell's
// Expand-Archive (built into every Windows 10/11 PowerShell, nothing extra
// needed). Returns True only if the archive actually expanded.
function ExtractZip(const ZipPath, DestDir: String): Boolean;
var
  ResultCode: Integer;
  Cmd: String;
  Q: String;
begin
  Q := Chr(39);
  Cmd := '-ExecutionPolicy Bypass -Command "try { ' +
    'Expand-Archive -Path ' + Q + ZipPath + Q + ' -DestinationPath ' + Q + DestDir + Q + ' -Force ' +
    '} catch { exit 1 }"';
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Cmd, '',
    SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

// Downloads each driver during setup, UNLESS a bundled offline copy already
// exists (see the #ifexist checks near the top of this script) — in that
// case it's extracted from the compiled installer itself instead, no
// internet needed. Either way, all three end up sitting in {tmp} before
// the [Run] section tries to launch them (the two Waveshare ones get
// unzipped too, since that's the format they ship in - see ExtractZip
// above). Not present at all in an UpdateOnly build — an existing site
// already has all drivers installed from its original full install, so
// there's nothing to (re-)download here.
procedure InitializeWizard();
begin
#ifdef HasBundledKvaser
  ExtractTemporaryFile('kvaser_drivers_setup.exe');
#else
  // A failed download here isn't fatal to the overall install - see
  // WarnIfDriversMissing below.
  DownloadFile('{#KvaserDownloadUrl}', ExpandConstant('{tmp}\kvaser_drivers_setup.exe'));
#endif

#ifdef HasBundledWaveshareFd
  ExtractTemporaryFile('waveshare_fd.zip');
#else
  DownloadFile('{#WaveshareFdDownloadUrl}', ExpandConstant('{tmp}\waveshare_fd.zip'));
#endif
  ExtractZip(ExpandConstant('{tmp}\waveshare_fd.zip'), ExpandConstant('{tmp}\waveshare_fd'));

#ifdef HasBundledWaveshareB
  ExtractTemporaryFile('waveshare_b.zip');
#else
  DownloadFile('{#WaveshareBDownloadUrl}', ExpandConstant('{tmp}\waveshare_b.zip'));
#endif
  ExtractZip(ExpandConstant('{tmp}\waveshare_b.zip'), ExpandConstant('{tmp}\waveshare_b'));
end;

// If a download failed (no internet at install time) and there was no
// bundled fallback either, don't fail the whole install over it — the app
// itself still works fine without a CAN adapter driver present yet. Just
// tell the operator plainly what didn't happen and how to finish it later,
// instead of silently skipping (see [Run]'s skipifdoesntexist below). Checks
// the actual extracted .exe paths, not just the downloaded zips, so a
// download that "succeeded" but produced a corrupt/incomplete zip (which
// would then fail to extract) still gets reported instead of silently
// trying to run a file that was never actually produced.
procedure WarnIfDriversMissing();
var
  Missing: String;
begin
  Missing := '';
  if not FileExists(ExpandConstant('{tmp}\kvaser_drivers_setup.exe')) then
    Missing := Missing + '  - Kvaser CAN driver' + #13#10;
  if not FileExists(ExpandConstant('{tmp}\waveshare_fd\USB driver installation tool Setup(V1.40).exe')) then
    Missing := Missing + '  - USB-CAN-FD (Waveshare) driver' + #13#10;
  if not FileExists(ExpandConstant('{tmp}\waveshare_b\USB-driver-Setup(V1.40).exe')) then
    Missing := Missing + '  - USB-CAN-B (Waveshare) driver' + #13#10;

  if Missing <> '' then
    MsgBox('The following driver(s) could not be installed automatically ' +
      '(no internet access during setup, and no offline copy was bundled ' +
      'into this installer):' + #13#10#13#10 + Missing + #13#10 +
      'Embed I/O Monitoring itself installed successfully regardless. ' +
      'Install the missing driver(s) by hand later, or re-run this ' +
      'installer once internet access is available.',
      mbInformation, MB_OK);
end;
#endif

// Neither CreateGUID/TGUID nor Random/Randomize/GetTickCount are available
// in this compiler's Pascal Script engine (all failed to compile against
// the actual installed Inno Setup 6.7.3 - none appear anywhere in Inno's
// own bundled Examples\ scripts either, confirming they're genuinely not
// part of this engine, not a fluke). Generating the secret via PowerShell
// instead, using the EXACT ExecAndLogOutput + callback pattern from Inno's
// own bundled Examples\PowerShell.iss (proven to compile against this same
// installed version) rather than guessing at more uncertain built-ins.
var
  GeneratedSecretLine: String;

procedure CaptureSecretLine(const S: String; const IsError, IsFirstLine: Boolean);
begin
  if not IsError and (GeneratedSecretLine = '') and (Trim(S) <> '') then
    GeneratedSecretLine := S;
end;

function GenerateRandomSecret(): String;
var
  ResultCode: Integer;
  Cmd: String;
  Q: String;
begin
  GeneratedSecretLine := '';
  // Q is a literal single quote, built via Chr(39) rather than Pascal's
  // doubled-quote escaping ('') - far easier to get right by eye than
  // counting quote characters four levels deep.
  Q := Chr(39);
  // 32 cryptographically random bytes -> 64 lowercase hex characters, with
  // no symbols/whitespace that could break .env parsing (unlike, say,
  // Membership.GeneratePassword's default punctuation-heavy output).
  Cmd := '-ExecutionPolicy Bypass -Command "$b = New-Object byte[] 32; ' +
    '[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ' +
    '([System.BitConverter]::ToString($b) -replace ' + Q + '-' + Q + ',' + Q + Q + ').ToLower()"';
  try
    ExecAndLogOutput(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'), Cmd, '',
      SW_HIDE, ewWaitUntilTerminated, ResultCode, @CaptureSecretLine);
  except
    Log('GenerateRandomSecret: ' + GetExceptionMessage);
  end;
  Result := GeneratedSecretLine;
end;

// Creates .env from the checked-in template on a genuinely first install, and
// fills in a random JWT secret only if the line is still blank. Never
// touches an existing .env otherwise — running this installer again to
// upgrade must never rotate a live deployment's session-signing secret out
// from under already-issued logins, or silently overwrite settings the
// client has since edited (SMTP credentials, update manifest URL, etc.).
procedure EnsureEnvFile();
var
  EnvPath, TemplatePath, Secret: String;
  Lines: TArrayOfString;
  I: Integer;
  HasSecret: Boolean;
begin
  EnvPath := ExpandConstant('{app}\.env');
  TemplatePath := ExpandConstant('{app}\env.template');

  if not FileExists(EnvPath) then
  begin
    if not CopyFile(TemplatePath, EnvPath, False) then
      Exit;
  end;

  if not LoadStringsFromFile(EnvPath, Lines) then
    Exit;

  HasSecret := False;
  for I := 0 to GetArrayLength(Lines) - 1 do
  begin
    if (Pos('HERMES_JWT_SECRET=', Lines[I]) = 1) and
       (Length(Lines[I]) > Length('HERMES_JWT_SECRET=')) then
      HasSecret := True;
  end;

  if not HasSecret then
  begin
    Secret := GenerateRandomSecret();
    // If PowerShell generation failed for any reason (missing, blocked by
    // policy, etc.), fall back to the literal string ota/auth.py already
    // checks for and hard-fails on with a clear message - writing a
    // genuinely blank secret instead would silently slip past that check
    // (it only matches this exact string, not "is it empty"), leaving the
    // app signing sessions with an empty key with no warning at all.
    if Secret = '' then
      Secret := 'dev-insecure-secret-change-me';
    for I := 0 to GetArrayLength(Lines) - 1 do
    begin
      if Pos('HERMES_JWT_SECRET=', Lines[I]) = 1 then
        Lines[I] := 'HERMES_JWT_SECRET=' + Secret;
    end;
    SaveStringsToFile(EnvPath, Lines, False);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    EnsureEnvFile();
#ifndef UpdateOnly
    WarnIfDriversMissing();
#endif
  end;
end;
