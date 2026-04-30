# OTA Host Tool — STM32H723ZG (Slot A)

A desktop OTA tool for updating STM32H723ZG firmware over **Ethernet (TCP)** or
**USB-to-CAN**. The application is split into a Python FastAPI backend (which
implements the OTA protocol, state machine, and transports) and a React
frontend that talks to it over REST + WebSocket.

```
ota_tool.py            (compatibility shim — runs main.py)
main.py                FastAPI / uvicorn entry point
backend/
  server.py            REST + WebSocket endpoints
controller/
  ota_controller.py    threaded OTA worker
  ota_state_machine.py state enum + allowed transitions
transport/
  base.py              OtaTransport ABC
  ethernet.py          TCP, stop-and-wait ACK, 3 retries
  can_transport.py     python-can, control 0x7E0/0x7E1, data 0x7E2,
                       FDCAN/CAN-2.0B, ACK every 16 frames
firmware/
  elf_loader.py        ELF -> flat .bin with Slot A validation
  crc.py               zlib.crc32 wrapper
protocol/
  commands.py          command codes + frame builders/parsers
frontend/
  package.json
  vite.config.js
  index.html
  src/
    main.jsx, App.jsx, styles.css
    api.js, ws.js
    components/
      FilePanel.jsx, TransportPanel.jsx,
      DeviceInfoPanel.jsx, ProgressPanel.jsx, LogPanel.jsx
```

## Requirements

* **Python 3.10+**
* **Node.js 18+** (only needed if you want to develop or rebuild the React UI)
* USB-to-CAN drivers must be **pre-installed** by the OS (the tool does not
  install them).
* The MCU OTA agent must already be running on the target.

## 1) Install backend dependencies

```bash
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r requirements.txt
```

## 2) Install and build the frontend

For a one-shot production build (served by the Python backend):

```bash
cd frontend
npm install
npm run build
cd ..
```

After `npm run build`, the React app is served at the root of the FastAPI
server (`http://127.0.0.1:8000/`).

## 3) Run the server

```bash
python main.py
# -> http://127.0.0.1:8000
```

CLI flags:

| Flag           | Default       | Description                              |
|----------------|---------------|------------------------------------------|
| `--host`       | `127.0.0.1`   | Bind interface                           |
| `--port`       | `8000`        | HTTP / WebSocket port                    |
| `--reload`     | off           | uvicorn auto-reload (development only)   |
| `--log-level`  | `info`        | `critical` / `error` / `warning` / `info` / `debug` |

## Frontend dev mode (hot-reload)

Run the Vite dev server alongside the Python backend:

```bash
# terminal 1
python main.py

# terminal 2
cd frontend
npm run dev      # http://127.0.0.1:5173
```

The Vite config proxies `/api` and `/ws` to `127.0.0.1:8000`.

## Using the tool

1. **Browse...** — pick a `.elf` or `.bin` file (max 384 KB).
   * For ELF: PT_LOAD segments are merged in `p_paddr` order, gaps are filled
     with `0xFF`, the result is padded to a 32-byte boundary, and every byte
     is validated against Slot A (`0x08020000`–`0x0808FFFF`).
   * Firmware version is read from a `.note.fw_version` ELF section if
     present, otherwise from a `v{major}.{minor}.{patch}` filename pattern.
   * **Convert to BIN** is shown for ELF inputs and writes the flat binary
     next to the source file.
2. **Transport**:
   * *Ethernet*: enter the MCU IP (default `192.168.2.10`) and TCP port
     (default `5001`). 5 s timeout, stop-and-wait ACK, 3 retries.
   * *USB-to-CAN*: pick an interface (Refresh re-runs
     `python-can` discovery), choose 125 / 250 / 500 / 1000 kbit/s, and
     classic CAN 2.0B vs FDCAN. The tool sniffs the FDCAN capability from
     `HELLO_ACK` to choose between 4-byte and 60-byte data payloads.
3. **Connect** — opens the transport and exchanges HELLO / HELLO_ACK. The
   Device Info panel shows the device firmware version, Slot A CRC, and OTA
   status.
4. **Start OTA** — sends START (with `total_size`, `img_crc32`, `fw_version`),
   streams DATA frames, then COMPLETE.
   * **Anti-rollback**: if the loaded version is ≤ the device version, you
     are asked to confirm. Confirming sets bit 1 (`FLAG_FORCE_DOWNGRADE`)
     in the START flags field.
5. **Abort** — sends ABORT mid-transfer (also sent automatically on any
   protocol error before the transport is closed).
6. **Log** — all events are timestamped (`HH:MM:SS`) and colour-coded
   (INFO black, WARN orange, ERROR red). Save Log writes a plain-text
   transcript locally.

## Wire format (Appendix B)

### Ethernet header (32 bytes, little-endian)

```
offset  size  field
  0       4   magic   = 0x4F544155 ("OTAU")
  4       1   cmd
  5       1   version = 1
  6       2   reserved
  8       4   payload_len
 12       4   seq_num
 16       4   total_size
 20       4   img_crc32
 24       4   fw_version    (0xMMNNPP)
 28       4   frame_crc     (zlib.crc32 over header[0..28] + payload)
```

### CAN frames

| ID      | Direction | Bytes                                    |
|---------|-----------|------------------------------------------|
| `0x7E0` | Tool → MCU | `cmd(1) | seq(2) | flags(1) | param(4)` |
| `0x7E1` | MCU → Tool | same layout                             |
| `0x7E2` | Tool → MCU | `chunk_index(2) | payload_len(2) | data` (max 4 B for CAN 2.0B, 60 B for FDCAN) |

Commands: `HELLO=0x01`, `HELLO_ACK=0x02`, `START=0x03`, `START_ACK=0x04`,
`DATA=0x05`, `DATA_ACK=0x06`, `COMPLETE=0x07`, `COMPLETE_ACK=0x08`,
`ABORT=0x09`, `ABORT_ACK=0x0A`, `STATUS_REQ=0x0B`, `STATUS_RESP=0x0C`.

## Packaging (PyInstaller)

To build a single Windows executable that bundles the backend + the
already-built React UI:

```bash
cd frontend && npm run build && cd ..
pyinstaller --onefile --windowed --name OTA_HostTool ^
  --add-data "frontend/dist;frontend/dist" ^
  ota_tool.py
```

(Use `:` instead of `;` on macOS / Linux.)

`OTA_HostTool.exe` will be created in `dist/`. It launches the FastAPI server
and serves the React UI from `frontend/dist`.

## Notes

* All network and CAN I/O happens on a background `threading.Thread`; the UI
  stream is asynchronous and never blocks.
* On any protocol or transport error the controller attempts to send
  `OTA_CMD_ABORT` before tearing down the link.
* Maximum firmware size is **384 KB**. Anything larger is rejected at load
  time.
