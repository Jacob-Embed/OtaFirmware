import React from "react";

const STATUS_NAMES = {
  0: "IDLE",
  1: "READY",
  2: "RECEIVING",
  3: "VERIFYING",
  4: "DONE",
  5: "ERROR",
};

function fmtCrc(c) {
  if (c == null) return "—";
  return `0x${c.toString(16).toUpperCase().padStart(8, "0")}`;
}

export default function DeviceInfoPanel({ device }) {
  return (
    <section className="panel">
      <h2>Device Info</h2>
      <div className="kv-grid">
        <div className="k">Firmware version</div>
        <div className="v">{device?.fw_version || "—"}</div>
        <div className="k">Slot A CRC</div>
        <div className="v">{fmtCrc(device?.slot_a_crc)}</div>
        <div className="k">OTA status</div>
        <div className="v">
          {device?.ota_status != null
            ? (STATUS_NAMES[device.ota_status] || `0x${device.ota_status.toString(16)}`)
            : "—"}
        </div>
        <div className="k">FDCAN</div>
        <div className="v">{device?.fdcan_supported ? "supported" : "—"}</div>
      </div>
    </section>
  );
}
