import { useState } from "react";
import { api, authToken } from "../api.js";

const DEMO = { identifier: "demo", password: "demo123" };

export default function LoginPage({ onAuth, goSignup }) {
  const [identifier, setIdentifier] = useState("");
  const [password,   setPassword]   = useState("");
  const [busy,       setBusy]       = useState(false);
  const [error,      setError]      = useState("");

  async function loginWith(creds) {
    setError("");
    setBusy(true);
    try {
      const r = await api.login(creds);
      authToken.set(r.token);
      onAuth(r.user);
    } catch (err) {
      setError(err?.message || "Login failed");
    } finally {
      setBusy(false);
    }
  }

  function submit(e) {
    e.preventDefault();
    loginWith({ identifier: identifier.trim(), password });
  }

  function tryDemo() {
    setIdentifier(DEMO.identifier);
    setPassword(DEMO.password);
    loginWith(DEMO);
  }

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={submit}>
        <h1>Sign in</h1>
        <p className="hint">Use your email or username.</p>

        <label>Email or username</label>
        <input
          type="text"
          autoFocus
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          disabled={busy}
          required
        />

        <label>Password</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          required
        />

        {error && <div className="auth-error">{error}</div>}

        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Signing in..." : "Sign in"}
        </button>

        <button
          type="button"
          onClick={tryDemo}
          disabled={busy}
          style={{ marginTop: 8 }}
          title="demo / demo123"
        >
          Try demo account
        </button>

        <div className="auth-footer">
          New here?{" "}
          <button type="button" className="linklike" onClick={goSignup}>
            Create an account
          </button>
        </div>
      </form>
    </div>
  );
}
