import PageHeader from "../components/PageHeader.jsx";
import { api } from "../api.js";

function fmtSize(n) {
  if (!n && n !== 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(2)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function fmtDuration(s) {
  if (s == null) return "—";
  if (s < 60)  return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${(s - m * 60).toFixed(0)}s`;
}

export default function HistoryPage({ history, setHistory, showError }) {
  async function clear() {
    if (!confirm("Clear all history?")) return;
    try {
      await api.clearHistory();
      setHistory([]);
    } catch (err) { showError(err); }
  }

  function exportCsv() {
    const rows = [
      ["started_at", "ended_at", "duration_s", "result",
       "firmware_version", "firmware_size", "firmware_crc32",
       "transport", "target", "device_version", "error_message"],
      ...history.map((h) => [
        h.started_at, h.ended_at, h.duration_seconds, h.result,
        h.firmware_version, h.firmware_size, h.firmware_crc32,
        h.transport, h.target, h.device_version, h.error_message || "",
      ]),
    ];
    const csv = rows
      .map((r) => r.map((v) => `"${(v ?? "").toString().replaceAll('"', '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ota-history-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const reversed = [...history].reverse();

  return (
    <div className="page">
      <PageHeader
        title="History"
        subtitle="Past update sessions. Persisted across restarts."
        actions={
          <>
            <button onClick={exportCsv} disabled={!history.length}>Export CSV</button>
            <button className="danger" onClick={clear} disabled={!history.length}>Clear</button>
          </>
        }
      />

      {!history.length ? (
        <div className="panel empty-state">
          <p>No past sessions recorded yet.</p>
        </div>
      ) : (
        <div className="panel" style={{ overflowX: "auto" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Result</th>
                <th>Duration</th>
                <th>Firmware</th>
                <th>Size</th>
                <th>CRC-32</th>
                <th>Transport</th>
                <th>Target</th>
                <th>Device fw</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {reversed.map((h) => (
                <tr key={h.id}>
                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{h.started_at}</td>
                  <td>
                    <span className={`badge ${
                      h.result === "success" ? "ok"
                        : h.result === "aborted" ? "warn"
                        : "err"}`}>
                      {h.result}
                    </span>
                  </td>
                  <td className="mono">{fmtDuration(h.duration_seconds)}</td>
                  <td>{h.firmware_version || "—"}</td>
                  <td className="mono">{fmtSize(h.firmware_size)}</td>
                  <td className="mono">{h.firmware_crc32 || "—"}</td>
                  <td>{h.transport || "—"}</td>
                  <td className="mono">{h.target || "—"}</td>
                  <td>{h.device_version || "—"}</td>
                  <td className="hint">{h.error_message || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
