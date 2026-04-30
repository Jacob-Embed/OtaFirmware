import React, { useEffect, useRef } from "react";

export default function LogPanel({ entries, onClear, onSave }) {
  const ref = useRef(null);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [entries]);

  function downloadLog() {
    const text = entries
      .map((e) => `[${e.timestamp}] ${e.level.padEnd(5)} ${e.message}`)
      .join("\n");
    const blob = new Blob([text + "\n"], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ota-log-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onSave?.();
  }

  return (
    <section className="panel">
      <div className="row" style={{ marginBottom: 8, alignItems: "center" }}>
        <h2 style={{ margin: 0 }}>Log</h2>
        <div className="spacer" />
        <button onClick={downloadLog} disabled={!entries.length}>Save Log</button>
        <button onClick={onClear} disabled={!entries.length}>Clear</button>
      </div>
      <div className="log" ref={ref}>
        {entries.map((e, i) => (
          <span key={i} className={`line ${e.level.toLowerCase()}`}>
            <span className="ts">[{e.timestamp}]</span>
            {e.level.padEnd(5)} {e.message}
          </span>
        ))}
        {!entries.length && (
          <span className="line info" style={{ color: "var(--muted)" }}>
            (no log entries yet)
          </span>
        )}
      </div>
    </section>
  );
}
