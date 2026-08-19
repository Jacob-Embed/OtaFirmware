#!/bin/bash
# Embed I/O Monitoring — Linux (Debian/Raspberry Pi OS) first-time setup.
# Run this ONCE before launching EmbedIOMonitoring for the first time on a
# machine that doesn't already have PostgreSQL configured for this app.
#
# Usage: bash setup.sh
set -e

echo "== Installing PostgreSQL (skips if already installed) =="
sudo apt-get update -qq
sudo apt-get install -y postgresql postgresql-client >/dev/null

echo "== Creating database + user (skips if they already exist) =="
# Run these from /tmp, not wherever this script lives: "sudo -u postgres"
# tries to enter the CURRENT directory before switching to that user, and
# postgres has no permission to enter a regular user's home folder (normal
# Linux account privacy) - harmless, but prints an alarming-looking
# "Permission denied" on every single line, which reads as broken to
# someone who isn't expecting it. /tmp is world-enterable, so this avoids
# the warning at its actual cause instead of just hiding the text.
_SETUP_DIR="$(pwd)"
cd /tmp
sudo -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname = 'embed_io_monitoring'" | grep -q 1 \
  || sudo -u postgres createdb embed_io_monitoring
sudo -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname = 'hermes'" | grep -q 1 \
  || sudo -u postgres psql -c "CREATE USER hermes WITH PASSWORD 'hermes_local_pw'"
sudo -u postgres psql -c "GRANT ALL PRIVILEGES ON DATABASE embed_io_monitoring TO hermes" >/dev/null
sudo -u postgres psql -d embed_io_monitoring -c "GRANT ALL ON SCHEMA public TO hermes" >/dev/null
cd "$_SETUP_DIR"

echo "== Making the exe executable =="
chmod +x ./EmbedIOMonitoring

echo
echo "Setup complete. Start the app with:  ./EmbedIOMonitoring"
echo "Then open a browser (on this Pi or another device on the LAN) to:"
echo "  http://<this-machine-IP>:8100"
