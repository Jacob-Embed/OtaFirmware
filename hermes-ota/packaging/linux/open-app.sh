#!/usr/bin/env bash
# Double-click launcher (via the Desktop shortcut) — starts the app if it
# isn't already running, then opens it in a Chromium app-window, same
# pattern as the other click-to-run shortcuts already on this Desktop.
set -euo pipefail
cd "$(dirname "$0")"

APP_URL="http://127.0.0.1:8100"

if ! curl -fsS "$APP_URL/health" >/dev/null 2>&1; then
  nohup ./EmbedIOMonitoring > embediomonitoring.log 2>&1 < /dev/null &
  disown
  for _ in $(seq 1 30); do
    curl -fsS "$APP_URL/health" >/dev/null 2>&1 && break
    sleep 1
  done
fi

CHROME_PROFILE="$HOME/.embediomonitoring/chrome-profile"
mkdir -p "$CHROME_PROFILE"
if command -v chromium-browser >/dev/null 2>&1; then
  exec chromium-browser --new-window --app="$APP_URL" --class=EmbedIOMonitoring --user-data-dir="$CHROME_PROFILE"
elif command -v chromium >/dev/null 2>&1; then
  exec chromium --new-window --app="$APP_URL" --class=EmbedIOMonitoring --user-data-dir="$CHROME_PROFILE"
elif command -v google-chrome-stable >/dev/null 2>&1; then
  exec google-chrome-stable --new-window --app="$APP_URL" --class=EmbedIOMonitoring --user-data-dir="$CHROME_PROFILE"
else
  echo "Embed I/O Monitoring is running at $APP_URL"
  echo "Install Chromium for app-window mode: sudo apt install chromium-browser"
  read -r -p "Press Enter to close..."
fi
