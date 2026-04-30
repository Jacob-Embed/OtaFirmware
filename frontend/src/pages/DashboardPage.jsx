import PageHeader from "../components/PageHeader.jsx";

function fmtSize(n) {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function fmtRel(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60)        return `${Math.floor(diff)}s ago`;
  if (diff < 3600)      return `${Math.floor(diff/60)}m ago`;
  if (diff < 86400)     return `${Math.floor(diff/3600)}h ago`;
  return `${Math.floor(diff/86400)}d ago`;
}

export default function DashboardPage({
  state, connected, connection, connectionTarget,
  firmware, device, progress,
  history, logs, goTo,
}) {
  const last = history.length ? history[history.length - 1] : null;
  const successCount = history.filter((h) => h.result === "success").length;

  const recentLogs = logs.slice(-6).reverse();

  return (
    <div className="page">
      <PageHeader
        title="Dashboard"
        subtitle="High-level overview of the current session."
        actions={
          <button className="primary" onClick={() => goTo("update")}>
            Open Connect →
          </button>
        }
      />

      <div className="cards">
        <div className="card">
          <span className="card-label">Current state</span>
          <span className="state-pill" data-state={state}>{state || "IDLE"}</span>
          <p className="card-hint" style={{ marginTop: 8 }}>
            {connected ? `Connected to ${connectionTarget}` : "No active session."}
          </p>
        </div>

        <div className="card">
          <span className="card-label">Loaded firmware</span>
          <span className="card-value">{firmware?.version || "—"}</span>
          <p className="card-hint">
            {firmware
              ? <>{fmtSize(firmware.size)} · {firmware.crc32_hex}</>
              : "No firmware loaded."}
          </p>
        </div>

        <div className="card">
          <span className="card-label">Connection</span>
          <span className="card-value">
            {connection?.kind === "ethernet" ? "Ethernet"
              : connection?.kind === "can"  ? "USB-CAN"
              : "—"}
          </span>
          <p className="card-hint">{connectionTarget || "Not connected."}</p>
        </div>

        <div className="card">
          <span className="card-label">Updates run</span>
          <span className="card-value">{history.length}</span>
          <p className="card-hint">
            {successCount} successful · last {fmtRel(last?.ended_at)}
          </p>
        </div>
      </div>

      <section className="panel">
        <h2>Live progress</h2>
        <div className="row" style={{ alignItems: "center" }}>
          <span className="state-pill" data-state={state}>{state || "IDLE"}</span>
          <div className="spacer" />
          <span className="mono">
            {(progress.sent / 1024).toFixed(1)} / {(progress.total / 1024).toFixed(1)} KB
          </span>
          <span className="mono" style={{ width: 64, textAlign: "right" }}>
            {progress.percent.toFixed(1)}%
          </span>
        </div>
        <div className="progress-bar" style={{ marginTop: 10 }}>
          <div className="fill" style={{ width: `${progress.percent}%` }} />
          <div className="label">
            {progress.total
              ? `${progress.sent.toLocaleString()} / ${progress.total.toLocaleString()} bytes`
              : "Idle"}
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>Device info</h2>
        <div className="kv-grid">
          <div className="k">Firmware version</div>
          <div className="v">{device?.fw_version || "—"}</div>
          <div className="k">Slot A CRC</div>
          <div className="v">
            {device?.slot_a_crc != null
              ? `0x${device.slot_a_crc.toString(16).toUpperCase().padStart(8, "0")}`
              : "—"}
          </div>
          <div className="k">FDCAN supported</div>
          <div className="v">{device?.fdcan_supported ? "Yes" : "—"}</div>
        </div>
      </section>

      <section className="panel">
        <div className="row" style={{ alignItems: "center", marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>Recent activity</h2>
          <div className="spacer" />
          <button onClick={() => goTo("logs")}>Open Logs →</button>
        </div>
        <div className="log" style={{ height: 180 }}>
          {!recentLogs.length && (
            <span className="line info">(no events yet)</span>
          )}
          {recentLogs.map((e, i) => (
            <span key={i} className={`line ${e.level.toLowerCase()}`}>
              <span className="ts">[{e.timestamp}]</span>
              {e.level.padEnd(5)} {e.message}
            </span>
          ))}
        </div>
      </section>
    </div>
  );
}
