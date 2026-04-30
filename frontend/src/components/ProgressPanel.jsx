function fmtKB(n) {
  if (n == null) return "0";
  return (n / 1024).toFixed(1);
}

export default function ProgressPanel({ state, progress }) {
  const pct = progress?.percent ?? 0;
  return (
    <section className="panel">
      <h2>Progress</h2>
      <div className="row" style={{ alignItems: "center" }}>
        <span className="state-pill" data-state={state}>{state || "IDLE"}</span>
        <div className="spacer" />
        <div className="mono">
          {fmtKB(progress?.sent)} / {fmtKB(progress?.total)} KB
        </div>
        <div className="mono" style={{ width: 64, textAlign: "right" }}>
          {pct.toFixed(1)}%
        </div>
      </div>
      <div className="progress-bar" style={{ marginTop: 8 }}>
        <div className="fill" style={{ width: `${pct}%` }} />
        <div className="label">
          {progress?.sent != null && progress?.total
            ? `${progress.sent.toLocaleString()} / ${progress.total.toLocaleString()} bytes`
            : ""}
        </div>
      </div>
    </section>
  );
}
