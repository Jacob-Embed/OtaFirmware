import { useState } from "react";
import PageHeader from "../components/PageHeader.jsx";
import { api } from "../api.js";

const STATUS_NAMES = {
  0: "IDLE", 1: "READY", 2: "RECEIVING",
  3: "VERIFYING", 4: "DONE", 5: "ERROR",
};

function fmtCrc(c) {
  if (c == null) return "—";
  return `0x${c.toString(16).toUpperCase().padStart(8, "0")}`;
}

export default function DiagnosticsPage({
  connected, busy, device, firmware,
  showError,
}) {
  const [last, setLast] = useState(null);

  async function pollStatus() {
    try {
      const r = await api.diagStatus();
      setLast({ at: new Date().toLocaleTimeString(), data: r });
    } catch (err) { showError(err); }
  }

  return (
    <div className="page">
      <PageHeader
        title="Diagnostics"
        subtitle="Run live commands against the connected OTA agent and inspect device state."
      />

      <section className="panel">
        <h2>Status request</h2>
        <p className="hint">
          Sends OTA_CMD_STATUS_REQ (0x0B) to the device and refreshes the
          Device Info panel from the response.
        </p>
        <div className="row">
          <button
            className="primary"
            onClick={pollStatus}
            disabled={!connected || busy}
          >
            Send STATUS_REQ
          </button>
          {!connected && (
            <span className="hint">
              Connect to a device first (Update or Devices page).
            </span>
          )}
        </div>
      </section>

      <section className="panel">
        <h2>Device snapshot</h2>
        <div className="kv-grid">
          <div className="k">Firmware version</div>
          <div className="v">{device?.fw_version || "—"}</div>
          <div className="k">Slot A CRC</div>
          <div className="v">{fmtCrc(device?.slot_a_crc)}</div>
          <div className="k">OTA status</div>
          <div className="v">
            {device?.ota_status != null
              ? STATUS_NAMES[device.ota_status] || `0x${device.ota_status.toString(16)}`
              : "—"}
          </div>
          <div className="k">FDCAN supported</div>
          <div className="v">{device?.fdcan_supported ? "Yes" : "No"}</div>
        </div>
      </section>

      <section className="panel">
        <h2>Loaded firmware vs. device</h2>
        <div className="kv-grid">
          <div className="k">Loaded version</div>
          <div className="v">{firmware?.version || "—"}</div>
          <div className="k">Loaded CRC</div>
          <div className="v">{firmware?.crc32_hex || "—"}</div>
          <div className="k">Loaded size</div>
          <div className="v">
            {firmware?.size != null
              ? `${firmware.size} bytes (${(firmware.size / 1024).toFixed(2)} KB)`
              : "—"}
          </div>
          <div className="k">Slot A target?</div>
          <div className="v">
            {firmware
              ? <span className={`badge ${firmware.slot_a ? "ok" : "warn"}`}>
                  {firmware.slot_a ? "Yes" : "No"}
                </span>
              : "—"}
          </div>
        </div>
      </section>

      {last && (
        <section className="panel">
          <h2>Last STATUS_REQ response</h2>
          <p className="hint">Received at {last.at}</p>
          <pre className="code-block">{JSON.stringify(last.data, null, 2)}</pre>
        </section>
      )}
    </div>
  );
}
