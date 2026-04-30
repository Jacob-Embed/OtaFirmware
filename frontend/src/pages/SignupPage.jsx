import { useState } from "react";
import { api, authToken } from "../api.js";

export default function SignupPage({ onAuth, goLogin }) {
  const [email,    setEmail]    = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm,  setConfirm]  = useState("");
  const [busy,     setBusy]     = useState(false);
  const [error,    setError]    = useState("");

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (password !== confirm) {
      setError("Passwords do not match");
      return;
    }
    if (password.length < 6) {
      setError("Password must be at least 6 characters");
      return;
    }
    setBusy(true);
    try {
      const r = await api.signup({
        email:    email.trim().toLowerCase(),
        username: username.trim(),
        password,
      });
      authToken.set(r.token);
      onAuth(r.user);
    } catch (err) {
      setError(err?.message || "Signup failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={submit}>
        <h1>Create account</h1>
        <p className="hint">Sign up to access the OTA host tool.</p>

        <label>Email</label>
        <input
          type="email"
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
          required
        />

        <label>Username</label>
        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          disabled={busy}
          minLength={3}
          maxLength={32}
          pattern="[A-Za-z0-9_.\-]{3,32}"
          title="3-32 chars: letters, digits, . _ -"
          required
        />

        <label>Password</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          minLength={6}
          required
        />

        <label>Confirm password</label>
        <input
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          disabled={busy}
          minLength={6}
          required
        />

        {error && <div className="auth-error">{error}</div>}

        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Creating..." : "Create account"}
        </button>

        <div className="auth-footer">
          Already have an account?{" "}
          <button type="button" className="linklike" onClick={goLogin}>
            Sign in
          </button>
        </div>
      </form>
    </div>
  );
}
