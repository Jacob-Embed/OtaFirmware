import { useCallback, useEffect, useState } from "react";
import { api, authToken } from "./api.js";
import { openEventStream } from "./ws.js";

import Sidebar from "./components/Sidebar.jsx";
import Modal from "./components/Modal.jsx";

import DashboardPage    from "./pages/DashboardPage.jsx";
import UpdatePage       from "./pages/UpdatePage.jsx";
import DevicesPage      from "./pages/DevicesPage.jsx";
import HistoryPage      from "./pages/HistoryPage.jsx";
import LogsPage         from "./pages/LogsPage.jsx";
import DiagnosticsPage  from "./pages/DiagnosticsPage.jsx";
import ToolsPage        from "./pages/ToolsPage.jsx";
import SettingsPage     from "./pages/SettingsPage.jsx";
import AboutPage        from "./pages/AboutPage.jsx";
import LoginPage        from "./pages/LoginPage.jsx";
import SignupPage       from "./pages/SignupPage.jsx";

const ACTIVE_STATES = new Set([
  "CONNECTING", "STARTING", "TRANSFERRING", "COMPLETING", "ABORTING",
]);

export default function App() {
  /* ---- auth ----------------------------------------------------------- */
  const [authStatus, setAuthStatus] = useState("loading"); // loading | out | in
  const [user, setUser]             = useState(null);
  const [authPage, setAuthPage]     = useState("login");   // login | signup

  /* ---- session-wide state (shared across pages) ----------------------- */
  const [page, setPage]         = useState("dashboard");
  const [wsStatus, setWsStatus] = useState("offline");
  const [state, setState]       = useState("IDLE");
  const [firmware, setFirmware] = useState(null);
  const [device, setDevice]     = useState({});
  const [progress, setProgress] = useState({ sent: 0, total: 0, percent: 0 });
  const [connection, setConnection]   = useState(null);
  const [connectionTarget, setTarget] = useState("");
  const [logs, setLogs]               = useState([]);
  const [history, setHistory]         = useState([]);
  const [settings, setSettings]       = useState(null);
  const [modal, setModal]             = useState(null);

  const showError = useCallback((err) => {
    setModal({ type: "error", title: "Error",
               message: err?.message || String(err) });
  }, []);

  /* ---- auth bootstrap ------------------------------------------------ */
  useEffect(() => {
    (async () => {
      if (!authToken.get()) { setAuthStatus("out"); return; }
      try {
        const me = await api.me();
        setUser(me);
        setAuthStatus("in");
      } catch {
        authToken.clear();
        setAuthStatus("out");
      }
    })();
  }, []);

  const onAuth = useCallback((u) => {
    setUser(u);
    setAuthStatus("in");
  }, []);

  const onLogout = useCallback(async () => {
    try { await api.logout(); } catch { /* ignore */ }
    authToken.clear();
    setUser(null);
    setAuthStatus("out");
    setPage("dashboard");
  }, []);

  /* ---- websocket ----------------------------------------------------- */
  useEffect(() => {
    if (authStatus !== "in") return undefined;
    const stop = openEventStream((ev) => {
      switch (ev.type) {
        case "log":
          setLogs((prev) => [...prev, {
            timestamp: ev.timestamp,
            level:     (ev.level || "INFO").toUpperCase(),
            message:   ev.message,
          }].slice(-2000));
          break;
        case "state": {
          const snap = ev.snapshot || {};
          if (snap.state)        setState(snap.state);
          if (snap.firmware !== undefined) setFirmware(snap.firmware);
          if (snap.device)       setDevice(snap.device);
          if (snap.progress)     setProgress(snap.progress);
          if (snap.connection !== undefined) setConnection(snap.connection);
          if (snap.connection_target !== undefined) setTarget(snap.connection_target);
          break;
        }
        case "progress":
          setProgress(ev.progress);
          break;
        case "history":
          if (ev.entry) setHistory((prev) => [...prev, ev.entry].slice(-500));
          break;
        case "info":
          setModal({ type: "info", title: ev.title || "Info",
                     message: ev.message || "" });
          break;
        case "error":
          setModal({ type: "error", title: ev.title || "Error",
                     message: ev.message || "" });
          break;
        default: break;
      }
    }, setWsStatus);
    return stop;
  }, [authStatus]);

  /* ---- prime initial state ------------------------------------------- */
  useEffect(() => {
    if (authStatus !== "in") return;
    (async () => {
      try {
        const snap = await api.state();
        if (snap.state)              setState(snap.state);
        if (snap.firmware)           setFirmware(snap.firmware);
        if (snap.device)             setDevice(snap.device);
        if (snap.progress)           setProgress(snap.progress);
        if (snap.connection)         setConnection(snap.connection);
        if (snap.connection_target)  setTarget(snap.connection_target);
      } catch { /* websocket will deliver it */ }
      try {
        const h = await api.listHistory();
        setHistory(h.history || []);
      } catch { /* non-fatal */ }
      try {
        setSettings(await api.getSettings());
      } catch { /* non-fatal */ }
    })();
  }, [authStatus]);

  const busy      = ACTIVE_STATES.has(state);
  const connected = state === "CONNECTED" || state === "DONE";

  const shared = {
    state, busy, connected, connection, connectionTarget,
    wsStatus,
    firmware, setFirmware,
    device, progress, logs, history, settings,
    setLogs, setHistory, setSettings,
    setModal, showError,
    goTo: setPage,
  };

  let content;
  switch (page) {
    case "dashboard":   content = <DashboardPage   {...shared} />; break;
    case "update":      content = <UpdatePage      {...shared} />; break;
    case "devices":     content = <DevicesPage     {...shared} />; break;
    case "history":     content = <HistoryPage     {...shared} />; break;
    case "logs":        content = <LogsPage        {...shared} />; break;
    case "diagnostics": content = <DiagnosticsPage {...shared} />; break;
    case "tools":       content = <ToolsPage       {...shared} />; break;
    case "settings":    content = <SettingsPage    {...shared} />; break;
    case "about":       content = <AboutPage       {...shared} />; break;
    default:            content = <DashboardPage   {...shared} />;
  }

  if (authStatus === "loading") {
    return <div className="auth-shell"><div className="hint">Loading...</div></div>;
  }
  if (authStatus === "out") {
    return authPage === "signup"
      ? <SignupPage onAuth={onAuth} goLogin={() => setAuthPage("login")} />
      : <LoginPage  onAuth={onAuth} goSignup={() => setAuthPage("signup")} />;
  }

  return (
    <div className="shell">
      <Sidebar
        active={page}
        onSelect={setPage}
        wsStatus={wsStatus}
        state={state}
        user={user}
        onLogout={onLogout}
      />
      <main className="main">
        {content}
      </main>
      {modal && <Modal modal={modal} close={() => setModal(null)} />}
    </div>
  );
}
