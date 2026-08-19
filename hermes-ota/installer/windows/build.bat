@echo off
setlocal EnableDelayedExpansion

rem Builds the Windows installer from an already-built PyInstaller exe.
rem Run the normal PyInstaller build first (pyinstaller EmbedIOMonitoring.spec
rem from the repo root) so dist-pyi-out\EmbedIOMonitoring.exe exists, then run
rem this script.
rem
rem Usage:
rem   build.bat            -^> full installer (first install at a new site:
rem                           exe + PostgreSQL + drivers)
rem   build.bat update     -^> lightweight update installer (existing sites
rem                           only: exe only, no Postgres, no drivers - see
rem                           the "Two build modes" note at the top of
rem                           EmbedIOMonitoring.iss). This is the one you
rem                           publish to the update-check manifest for every
rem                           release after the first.

rem -- Adjust these two for your machine if they differ --------------------
set ISCC=C:\Program Files (x86)\Inno Setup 6\ISCC.exe
set SOURCE_EXE=..\..\dist-pyi-out\EmbedIOMonitoring.exe
set PGSQL_SOURCE_DIR=E:\EmbedIOMonitoring-share\pgsql

rem Where the installer downloads drivers from at install time - see
rem drivers\README.md. Leave commented out to use the defaults baked into
rem EmbedIOMonitoring.iss; uncomment and edit to override without touching
rem the .iss file (e.g. once the real FTP password / Kvaser URL is known).
rem set KVASER_URL=ftp://release:realpassword@192.168.1.50/kvaser_drivers_setup.exe
rem set WDI_URL=https://github.com/pbatard/libwdi/releases/latest/download/wdi-simple.exe
rem --------------------------------------------------------------------------

rem NOTE: ISCC's default path contains literal parentheses ("Program Files
rem (x86)"). Substituting that via %ISCC% (immediate expansion) INSIDE any
rem parenthesized if/else block corrupts cmd's own paren-matching for the
rem block - a classic and very confusing cmd.exe failure mode. Everywhere
rem below that's inside a (...) block uses !ISCC! (delayed expansion, this
rem script already turns that on) instead, specifically to avoid it.

set UPDATE_MODE=0
if /i "%~1"=="update" set UPDATE_MODE=1

if not exist "!ISCC!" (
  echo Inno Setup Compiler not found at:
  echo   !ISCC!
  echo Install it from https://jrsoftware.org/isdl.php, or edit ISCC above
  echo to point at wherever it was installed.
  exit /b 1
)

if not exist "!SOURCE_EXE!" (
  echo Built exe not found at:
  echo   !SOURCE_EXE!
  echo Run PyInstaller first: pyinstaller EmbedIOMonitoring.spec  ^(from the repo root^)
  exit /b 1
)

set ISCC_DEFINES=/DSourceExe="!SOURCE_EXE!"

if "%UPDATE_MODE%"=="1" (
  echo Building UPDATE-ONLY installer ^(no PostgreSQL, no drivers^) ...
  set ISCC_DEFINES=!ISCC_DEFINES! /DUpdateOnly
) else (
  if not exist "!PGSQL_SOURCE_DIR!" (
    echo Portable PostgreSQL folder not found at:
    echo   !PGSQL_SOURCE_DIR!
    echo Edit PGSQL_SOURCE_DIR above to point at your local pgsql folder.
    echo ^(Only needed for a full/first-install build - run "build.bat update"
    echo  instead if you're just publishing a version update.^)
    exit /b 1
  )
  echo Building FULL installer ^(exe + PostgreSQL + drivers^) ...
  set ISCC_DEFINES=!ISCC_DEFINES! /DPgsqlSourceDir="!PGSQL_SOURCE_DIR!"
  if defined KVASER_URL set ISCC_DEFINES=!ISCC_DEFINES! /DKvaserDownloadUrl="!KVASER_URL!"
  if defined WDI_URL set ISCC_DEFINES=!ISCC_DEFINES! /DWdiDownloadUrl="!WDI_URL!"
)

"!ISCC!" !ISCC_DEFINES! EmbedIOMonitoring.iss

if !ERRORLEVEL! neq 0 (
  echo Build failed - see errors above.
  exit /b !ERRORLEVEL!
)

echo.
echo Done. Installer is in the folder set by OutputDir in EmbedIOMonitoring.iss
if "%UPDATE_MODE%"=="1" (
  echo Upload EmbedIOMonitoringUpdate-*.exe to your release server and point
  echo manifest.json's windows_installer_url at it - that's what already-
  echo installed sites will actually download.
)
