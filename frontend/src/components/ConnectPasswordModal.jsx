import { useEffect, useState } from "react";
import { api } from "../api.js";

// Daily-rotating password modal: user enters DDMMYYYY for today's date
// before the actual transport `Connect` runs.
export default function ConnectPasswordModal({ onPass, onCancel }) {
  const [password, setPassword] = useState("");
  const [busy,     setBusy]     = useState(false);
  const [error,    setError]    = useState("");

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onCancel?.(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api.checkConnectPwd(password.trim());
      onPass();
    } catch (err) {
      setError(err?.message || "Wrong password");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => {
      if (e.target === e.currentTarget) onCancel?.();
    }}>
      <form className="modal-card auth-card" onSubmit={submit}>
        <h2 style={{ marginTop: 0 }}>Connect password</h2>
        <p className="hint">
          Enter today&apos;s connect password (format <code>DDMMYYYY</code>).
        </p>

        <label>Password</label>
        <input
          type="password"
          autoFocus
          inputMode="numeric"
          pattern="[0-9]{8}"
          maxLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          required
        />

        {error && <div className="auth-error">{error}</div>}

        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button type="submit" className="primary" disabled={busy || password.length !== 8}>
            {busy ? "Checking..." : "Unlock & connect"}
          </button>
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
