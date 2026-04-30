import { useEffect, useMemo, useRef, useState } from "react";
import PageHeader from "../components/PageHeader.jsx";

const LEVELS = ["INFO", "WARN", "ERROR"];

export default function LogsPage({ logs, setLogs }) {
  const [filter, setFilter] = useState("");
  const [levels, setLevels] = useState(new Set(LEVELS));
  const [autoscroll, setAutoscroll] = useState(true);
  const ref = useRef(null);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return logs.filter((e) => {
      if (!levels.has(e.level)) return false;
      if (!q) return true;
      return e.message.toLowerCase().includes(q);
    });
  }, [logs, filter, levels]);

  useEffect(() => {
    if (autoscroll && ref.current) {
      ref.current.scrollTop = ref.current.scrollHeight;
    }
  }, [filtered, autoscroll]);

  function toggle(lvl) {
    const next = new Set(levels);
    if (next.has(lvl)) next.delete(lvl); else next.add(lvl);
    setLevels(next);
  }

  function downloadLog() {
    const text = logs
      .map((e) => `[${e.timestamp}] ${e.level.padEnd(5)} ${e.message}`)
      .join("\n");
    const blob = new Blob([text + "\n"], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ota-log-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page">
      <PageHeader
        title="Logs"
        subtitle="Live event stream from the OTA controller. Filter by level or text."
        actions={
          <>
            <button onClick={downloadLog} disabled={!logs.length}>Save log</button>
            <button onClick={() => setLogs([])} disabled={!logs.length}>Clear</button>
          </>
        }
      />

      <section className="panel">
        <div className="row">
          <input
            type="text"
            value={filter}
            placeholder="Search messages..."
            onChange={(e) => setFilter(e.target.value)}
            style={{ flex: 1, minWidth: 200 }}
          />
          {LEVELS.map((lvl) => (
            <label className="checkbox" key={lvl}>
              <input
                type="checkbox"
                checked={levels.has(lvl)}
                onChange={() => toggle(lvl)}
              />
              <span className={`level-tag ${lvl.toLowerCase()}`}>{lvl}</span>
            </label>
          ))}
          <label className="checkbox">
            <input
              type="checkbox"
              checked={autoscroll}
              onChange={(e) => setAutoscroll(e.target.checked)}
            />
            <span>Auto-scroll</span>
          </label>
        </div>

        <div className="log" ref={ref} style={{ height: 480, marginTop: 12 }}>
          {!filtered.length && (
            <span className="line info" style={{ color: "var(--muted)" }}>
              {logs.length ? "(no entries match the filter)" : "(no log entries yet)"}
            </span>
          )}
          {filtered.map((e, i) => (
            <span key={i} className={`line ${e.level.toLowerCase()}`}>
              <span className="ts">[{e.timestamp}]</span>
              {e.level.padEnd(5)} {e.message}
            </span>
          ))}
        </div>

        <div className="hint" style={{ marginTop: 8 }}>
          Showing {filtered.length} of {logs.length} entries.
        </div>
      </section>
    </div>
  );
}
