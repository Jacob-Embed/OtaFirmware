/* Inline-SVG icon set so we don't need to ship an icon dependency. */
const Icon = {
  dashboard: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3"  width="7" height="9"  rx="1.5" />
      <rect x="14" y="3" width="7" height="5"  rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5"  rx="1.5" />
    </svg>
  ),
  update: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2v8" />
      <path d="m8 6 4-4 4 4" />
      <rect x="3" y="13" width="18" height="8" rx="2" />
      <path d="M7 17h2M11 17h2M15 17h2" />
    </svg>
  ),
  devices: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="14" height="12" rx="2" />
      <path d="M7 20h6M9 16v4" />
      <rect x="17" y="9" width="5" height="11" rx="1.5" />
    </svg>
  ),
  history: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
      <path d="M12 7v5l3 2" />
    </svg>
  ),
  logs: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 3h11l3 3v15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M14 3v4h4" />
      <path d="M8 12h8M8 16h8M8 8h3" />
    </svg>
  ),
  diagnostics: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 12h3l2-6 4 12 2-6h7" />
    </svg>
  ),
  tools: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <path d="m14.7 6.3 3 3a4 4 0 0 1-5.6 5.6l-7 7-2.4-2.4 7-7a4 4 0 0 1 5-5.2Z" />
      <circle cx="16.5" cy="7.5" r="1" />
    </svg>
  ),
  settings: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </svg>
  ),
  about: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
         strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-5M12 8h.01" />
    </svg>
  ),
};

const NAV = [
  { id: "dashboard",   label: "Dashboard",    icon: Icon.dashboard },
  { id: "update",      label: "Connect",      icon: Icon.update },
  { id: "devices",     label: "Devices",      icon: Icon.devices },
  { id: "history",     label: "History",      icon: Icon.history },
  { id: "logs",        label: "Logs",         icon: Icon.logs },
  { id: "diagnostics", label: "Diagnostics",  icon: Icon.diagnostics },
  { id: "tools",       label: "Tools",        icon: Icon.tools },
  { id: "settings",    label: "Settings",     icon: Icon.settings },
  { id: "about",       label: "About",        icon: Icon.about },
];

export default function Sidebar({ active, onSelect, wsStatus, state, user, onLogout }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <div className="logo">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" strokeWidth="2"
               strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2v6" />
            <path d="m9 5 3-3 3 3" />
            <rect x="3" y="9" width="18" height="13" rx="2" />
            <path d="M7 14h2M11 14h2M15 14h2M7 18h10" />
          </svg>
        </div>
        <div className="sidebar-title">
          <span className="title">OTA Updater</span>
          <span className="subtitle">v1.0 · STM32H723ZG</span>
        </div>
      </div>

      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${active === item.id ? "active" : ""}`}
            onClick={() => onSelect(item.id)}
          >
            <span className="nav-icon">{item.icon}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="sidebar-footer">
        <span className={`ws-pill ${wsStatus}`}>
          {wsStatus === "online" ? "Backend connected" : "Backend offline"}
        </span>
        <span className="state-pill" data-state={state}>{state || "IDLE"}</span>
      </div>

      {user && (
        <div className="sidebar-account">
          <span className="who" title={user.email}>{user.username}</span>
          <button onClick={onLogout}>Log out</button>
        </div>
      )}
    </aside>
  );
}
