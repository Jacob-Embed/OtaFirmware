# Hermes OTA — Production Deployment Runbook

This document covers a single-site production deployment for up to 100 Hermes
boards on a flat LAN.

> **Scope.** Single-PC backend (FastAPI + amqtt). For multi-site or > 1 000
> boards, swap the embedded amqtt for Mosquitto/EMQX (see §6) and run the
> backend behind a reverse proxy.

---

## 1. Topology

```
                 Hermes Backend PC (Windows or Linux)
                 192.168.1.50
                 ┌──────────────────────────────────────┐
                 │  python -m ota.main                  │
                 │    ├─ amqtt broker  ─ tcp/8883 (TLS)  │
                 │    ├─ FastAPI      ─ tcp/8100 (HTTPS) │
                 │    └─ SQLite       ─ ota/data/hermes.db │
                 └──────────────────────────────────────┘
                 192.168.1.50:8080  (Vite dev OR Nginx serving dist/)
                                │
                                │  Ethernet switch
                                │
    ┌───────────────┐  ┌───────────────┐    ┌─────────────┐
    │ Hermes board  │  │ Hermes board  │ …  │ Operator    │
    │ 192.168.1.7   │  │ 192.168.1.99  │    │ workstation │
    │ STM32 + ETH   │  │ STM32 + ETH   │    │ (browser)   │
    │ mTLS to :8883 │  │ mTLS to :8883 │    │ to :8080    │
    └───────────────┘  └───────────────┘    └─────────────┘
```

---

## 2. One-time bootstrap

### 2.1 Install dependencies (server PC)

```
# clone the repo onto the server
git clone <your-fork> hermes-ota && cd hermes-ota

# Python deps
pip install -r ota/requirements.txt
pip install pydantic-settings python-dotenv

# Frontend deps
npm install
npm run build         # produces dist/
```

### 2.2 Generate the internal PKI

```
python -m ota.gen_certs --broker-host hermes-broker --broker-ip 192.168.1.50 --api-host hermes-api
```

This creates `ota/keys/ca.{crt,key}`, `broker.{crt,key}`, `api.{crt,key}`.

For each board's client cert:

```
python -m ota.gen_certs --board-id board-001
python -m ota.gen_certs --board-id board-002
...
```

The board firmware needs to ship with **`ca.crt`** baked into ROM and its own
`board-XXX.{crt,key}` provisioned at manufacture time (not OTA-updatable).

> Keep `ota/keys/ca.key` **OFFLINE**. Anyone with it can mint board certs. In
> production, store it in an HSM and only bring it online to issue new boards.

### 2.3 Sign your release private key

```
# Auto-generated on first run of ota.sign_image; back this up offline.
ls ota/keys/release.pem ota/keys/release.pub.pem
```

`release.pem` signs every firmware image. `release.pub.pem` ships in the
bootloader and verifies. Same offline-storage discipline as `ca.key`.

### 2.4 Configure `.env`

```
cp .env.example .env
# Edit .env — at minimum set:
#   HERMES_CORS_ORIGINS=http://hermes-api:8080
#   HERMES_BROKER_PASSWORD=<long random secret>
#   HERMES_BROKER_TLS_ENABLED=true
#   HERMES_API_TLS_ENABLED=true
#   HERMES_BROKER_HOST=0.0.0.0
#   HERMES_BROKER_CLIENT_HOST=127.0.0.1
```

### 2.5 Database

The SQLite DB is created on first start at `ota/data/hermes.db`. Schedule a
backup:

```
# Linux cron
0 */4 * * *  sqlite3 /opt/hermes/ota/data/hermes.db ".backup '/var/backup/hermes-$(date +\%Y\%m\%d-\%H\%M).db'"

# Windows Task Scheduler
schtasks /Create /SC HOURLY /MO 4 /TN HermesBackup /TR ^
  "C:\hermes\sqlite3 C:\hermes\ota\data\hermes.db .backup C:\hermes\backups\hermes-%date%.db"
```

---

## 3. Running the services

### 3.1 Manual (smoke test)

```
python -m ota.main
# → backend, broker, file server all up
```

In another terminal serve the built frontend:

```
# Use any static server. nginx, caddy, or `python -m http.server 8080 -d dist`
caddy file-server --root dist --listen :8080
```

Open `https://hermes-api:8080`.

### 3.2 As a Windows service (recommended)

Use **NSSM** (Non-Sucking Service Manager — https://nssm.cc):

```
nssm install HermesBackend "C:\Python311\python.exe" "-m ota.main"
nssm set    HermesBackend AppDirectory "C:\hermes\hermes-ota"
nssm set    HermesBackend AppStdout    "C:\hermes\logs\backend.log"
nssm set    HermesBackend AppStderr    "C:\hermes\logs\backend.log"
nssm set    HermesBackend AppRotateFiles 1
nssm set    HermesBackend AppRotateBytes 10485760
nssm set    HermesBackend Start SERVICE_AUTO_START
nssm start  HermesBackend
```

Frontend served via IIS or nginx-for-windows pointing at `dist/`.

### 3.3 As a systemd unit (Linux)

```
sudo cp ota/deploy/hermes-backend.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now hermes-backend
journalctl -u hermes-backend -f
```

(See `ota/deploy/hermes-backend.service` below.)

---

## 4. Verifying the deployment

```
# Health probe
curl -k https://hermes-api:8100/health
# → {"ok":true,"broker":"running","boards":N,"sessions":M,"firmware_loaded":…}

# Broker connectivity from a board's PoV (run on a board / another host)
mosquitto_sub -h hermes-broker -p 8883 --cafile ca.crt \
  --cert board-001.crt --key board-001.key \
  -t 'hermes/board-001/ota/cmd' -v

# Audit log
curl -k https://hermes-api:8100/audit | jq '.[:10]'
```

---

## 5. Operations

### 5.1 Adding a new board

1. On bench PC: `python -m ota.gen_certs --board-id board-NNN`
2. Flash the board with: `ca.crt`, its own `board-NNN.{crt,key}`, broker IP.
3. Power up. Board MQTT-connects to broker, publishes announce.
4. Backend persists it in `boards` table (audit log: `BOARD_DISCOVERED`).
5. Within 2 s it appears in the dashboard fleet.

### 5.2 Rolling out firmware

1. Build the image: `python -m ota.sign_image --out releases/v1.4.0.bin --version 1.4.0 --payload firmware.bin`
2. UI → OTA → Load .bin → select target boards → **Start OTA**.
3. The backend:
   - rejects the upload if signature missing (`HERMES_REQUIRE_SIGNED_FIRMWARE=true`)
   - rejects the OTA if any selected board's `last_committed_fw > 1.4.0` (`HERMES_ENFORCE_ANTI_ROLLBACK=true`)
4. Each session is persisted to `ota_session` table for audit.

### 5.3 Rolling back

Anti-rollback is enforced by default. To intentionally downgrade (only do this
through a controlled procedure):

```
# Stop the backend
nssm stop HermesBackend

# Edit .env
HERMES_ENFORCE_ANTI_ROLLBACK=false

# Start
nssm start HermesBackend

# Push the older image, then re-enable:
HERMES_ENFORCE_ANTI_ROLLBACK=true
```

The audit log keeps a permanent record of the override window.

### 5.4 If a board boots a broken image

- Trial-boot timer on the board reverts to the previous bank within 30 s.
- The board re-announces with the OLD `fw_version`.
- Backend's `BOARD_DISCOVERED` audit row shows the rollback.
- The OTA session for that board is left in state `COMMITTED` but the announce
  contradicts it — alarm on `fw_version != session.fw_version`.

---

## 6. Scaling beyond the embedded broker

When the fleet exceeds ~500 boards or you need broker HA:

1. Install Mosquitto on a dedicated host (any LTS Linux, < 50 MB resident).
2. Copy `ota/deploy/mosquitto.conf` and `ota/deploy/hermes.acl` into
   `/etc/mosquitto/conf.d/`.
3. Copy `ca.crt`, `broker.crt`, `broker.key` to `/etc/mosquitto/certs/`.
4. In `.env`:
   ```
   HERMES_BROKER_EMBEDDED=false
   HERMES_BROKER_CLIENT_HOST=<mosquitto host>
   HERMES_BROKER_CLIENT_PORT=8883
   HERMES_BROKER_TLS_ENABLED=true
   HERMES_BROKER_TLS_CA=/etc/mosquitto/certs/ca.crt
   HERMES_BROKER_TLS_CERT=/etc/mosquitto/certs/api-client.crt
   HERMES_BROKER_TLS_KEY=/etc/mosquitto/certs/api-client.key
   ```
5. Generate a client cert for the backend: `python -m ota.gen_certs --board-id hermes-backend`
6. Update the ACL in `hermes.acl` so the backend's CN (`hermes-backend`) has full access.
7. Restart the backend. Nothing in the application code changes — same MQTT
   client just connects to a different broker.

---

## 7. Security checklist for go-live

- [ ] `.env` has `HERMES_BROKER_ALLOW_ANONYMOUS=false`
- [ ] `.env` has `HERMES_REQUIRE_SIGNED_FIRMWARE=true`
- [ ] `.env` has `HERMES_ENFORCE_ANTI_ROLLBACK=true`
- [ ] `.env` has `HERMES_BROKER_TLS_ENABLED=true`
- [ ] `.env` has `HERMES_API_TLS_ENABLED=true`
- [ ] `.env` has `HERMES_CORS_ORIGINS=…` set to your dashboard URL (not `*`)
- [ ] Private keys (`ca.key`, `release.pem`) live offline or in HSM
- [ ] Backend runs under a non-administrative service account
- [ ] Backup job for `hermes.db` is scheduled and tested (restore drill once a quarter)
- [ ] Log rotation set up (`AppRotateBytes` on Windows, `logrotate.d` on Linux)
- [ ] Boards reject the broker if its cert isn't signed by the embedded CA
- [ ] Boards reject any image whose signature doesn't verify

---

## 8. Troubleshooting

| Symptom | Probable cause | Fix |
|---|---|---|
| Backend logs `auth_file: password-file not found` | broker config references a password file that wasn't created | leave `HERMES_BROKER_USERNAME`/`PASSWORD` empty OR run `mosquitto_passwd -c passwords.txt hermes-backend` and point `auth_file` at it |
| Boards appear and immediately go offline | TLS handshake failing — wrong cert or clock skew | check `/audit` for `BOARD_DISCOVERED` then a `_HANDSHAKE_FAIL`; sync board RTC |
| OTA stuck in DOWNLOADING | board can't reach the file server URL | check `firmware_url` is reachable from the board's network (often a routing/firewall issue) |
| `409 ROLLBACK_REFUSED` on every OTA | anti-rollback is correctly working | this is intended; only override per §5.3 |
| `/config` returns 500 | DB file permission issue | `chown <service-user> ota/data/hermes.db && chmod 640` |

---

## Appendix A — systemd unit

```ini
# /etc/systemd/system/hermes-backend.service
[Unit]
Description=Hermes OTA backend
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=hermes
Group=hermes
WorkingDirectory=/opt/hermes/hermes-ota
EnvironmentFile=/opt/hermes/hermes-ota/.env
ExecStart=/opt/hermes/.venv/bin/python -m ota.main
Restart=on-failure
RestartSec=5

# Hardening
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/hermes/hermes-ota/ota/data /opt/hermes/hermes-ota/ota/firmware
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```
