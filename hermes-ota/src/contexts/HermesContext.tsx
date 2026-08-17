import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  ReactNode,
} from "react";

import { API_BASE, WS_BASE } from "@/lib/backend";

const DEFAULT_API_BASE = API_BASE;
const DEFAULT_WS = `${WS_BASE}/ws/events`;

const LS_KEY = "hermes.config.v1";
const AUTH_LS_KEY = "hermes.auth.v1";
const OTA_FILE_LS_KEY = "hermes.otaFile.v1";

// The OTA firmware file (name/bytes/version) needs to survive not just
// in-app navigation but a full exe close-and-reopen — a fresh page load
// resets every in-memory context regardless of which one it lived in, so
// this has to be real localStorage persistence, same as auth/config above.
// Bytes are base64-encoded since localStorage only stores strings; a
// firmware image here is tens of KB, well inside the ~5-10MB per-origin quota.
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

interface StoredOtaFile {
  name: string;
  bytesB64: string;
  fwMajor: number;
  fwMinor: number;
}

function loadOtaFile(): { name: string | null; bytes: Uint8Array | null; fwMajor: number; fwMinor: number } {
  try {
    const raw = localStorage.getItem(OTA_FILE_LS_KEY);
    if (raw) {
      const parsed: StoredOtaFile = JSON.parse(raw);
      if (parsed?.name && parsed?.bytesB64) {
        return { name: parsed.name, bytes: base64ToBytes(parsed.bytesB64), fwMajor: parsed.fwMajor ?? 1, fwMinor: parsed.fwMinor ?? 0 };
      }
    }
  } catch {
    /* ignore */
  }
  return { name: null, bytes: null, fwMajor: 1, fwMinor: 0 };
}

export type BrokerState = "stopped" | "starting" | "running" | "error";
export type BulkTransport = "http" | "tcp";

export interface Board {
  board_id: string;
  hw_type: number;
  fw_version: string;
  bl_version: string;
  ip: string;
  last_seen: number;        // unix ms
  trial_mode: boolean;
  online: boolean;
}

export interface OtaSession {
  session_id: string;
  board_id: string;
  state: string;            // INIT / READY / DOWNLOADING / VERIFY / COMMITTED / FAILED / ABORTED
  progress_pct: number;
  bytes_total: number;
  bytes_done: number;
  started_at: number;
  updated_at: number;
  message?: string;
  error?: string;
}

export interface FirmwareInfo {
  filename: string;
  hw_type: number;
  fw_version: string;
  image_size: number;
  image_sha256: string;
  image_crc32: string;
  build_timestamp: number;
  signed: boolean;
  url: string;
}

export interface HermesEvent {
  type: string;
  ts: number;
  detail: string;
  board_id?: string;
}

export interface TcpPushState {
  state: BrokerState;
  error: string | null;
  port: number | null;
}

export interface SerialPortInfo {
  port: string;
  description: string;
  manufacturer: string;
}

export interface SerialLinkState {
  state: "disconnected" | "connected" | "error";
  error: string | null;
  port: string | null;
  baud: number | null;
  board_id: string | null;
}

export interface AuthUser {
  id: number;
  username: string;
  role: string;
}

interface HermesConfig {
  apiBase: string;
  wsUrl: string;
}

interface HermesContextValue {
  config: HermesConfig;
  setConfig: (c: HermesConfig) => void;

  // Auth
  token: string | null;
  user: AuthUser | null;
  login: (username: string, password: string) => Promise<void>;
  sendSignupOtp: (email: string) => Promise<string>;
  signup: (username: string, email: string, password: string, otp: string) => Promise<void>;
  logout: () => Promise<void>;

  connected: boolean;
  brokerState: BrokerState;
  boards: Board[];
  sessions: OtaSession[];
  events: HermesEvent[];

  // Firmware library (multiple images)
  firmwareLibrary: FirmwareInfo[];
  activeFirmwareName: string | null;
  activeFirmware: FirmwareInfo | null;
  uploadFirmware: (file: File) => Promise<FirmwareInfo>;
  activateFirmware: (filename: string) => Promise<void>;
  overrideFirmwareVersion: (filename: string, fwVersion: string) => Promise<void>;
  deleteFirmware: (filename: string) => Promise<void>;

  // Bulk transport — HTTP file server vs raw TCP push
  bulkTransport: BulkTransport;
  setBulkTransport: (mode: BulkTransport) => Promise<void>;
  tcpPushState: TcpPushState;
  startTcpPush: () => Promise<void>;
  stopTcpPush: () => Promise<void>;

  // Board link — USB / UART serial gateway (CAN is handled by the existing /ws/bus bridge)
  serialPorts: SerialPortInfo[];
  refreshSerialPorts: () => Promise<void>;
  serialLinkState: SerialLinkState;
  connectSerial: (port: string, baud: number, boardId?: string) => Promise<void>;
  disconnectSerial: () => Promise<void>;

  // Fleet / OTA
  refreshBoards: () => Promise<void>;
  removeBoard: (boardId: string) => Promise<void>;
  startOta: (boardIds: string[], firmwareFilename?: string) => Promise<{ sessions: OtaSession[] }>;
  abortOta: (sessionId: string) => Promise<void>;
  startBroker: () => Promise<void>;
  stopBroker: () => Promise<void>;

  // CanOta.tsx's locally-picked firmware file (raw CAN push, separate from
  // the server-managed firmware library above) — lifted up here instead of
  // living as local useState on that page, so it survives navigating away
  // and back (a route change unmounts the page component, which would
  // otherwise silently drop the loaded file and detected version).
  otaFileName: string | null;
  otaFileBytes: Uint8Array | null;
  otaFwMajor: number;
  otaFwMinor: number;
  setOtaFile: (name: string | null, bytes: Uint8Array | null) => void;
  setOtaFwMajor: (n: number) => void;
  setOtaFwMinor: (n: number) => void;
}

const HermesContext = createContext<HermesContextValue | null>(null);

// Deliberately NEVER restored from localStorage — apiBase/wsUrl are always
// derived fresh from window.location (see src/lib/backend.ts) so every API/WS
// call goes to whatever host actually served this page. Nothing in the app
// legitimately sets these to anything else; a value persisted here would
// only ever be a stale leftover from an earlier session accessed via a
// different host/port (e.g. a LAN IP), silently breaking calls that read it
// (like signup's "Failed to fetch") while calls using the fresh API_BASE
// constant kept working — hard to diagnose since it looked half-broken.
function loadConfig(): HermesConfig {
  return { apiBase: DEFAULT_API_BASE, wsUrl: DEFAULT_WS };
}

function loadAuth(): { token: string | null; user: AuthUser | null } {
  try {
    const raw = localStorage.getItem(AUTH_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.token && parsed?.user) return parsed;
    }
  } catch {
    /* ignore */
  }
  return { token: null, user: null };
}

export function HermesProvider({ children }: { children: ReactNode }) {
  const [config, setConfigState] = useState<HermesConfig>(loadConfig);
  const [{ token, user }, setAuthState] = useState<{ token: string | null; user: AuthUser | null }>(loadAuth);
  const [connected, setConnected] = useState(false);
  const [brokerState, setBrokerState] = useState<BrokerState>("stopped");
  const [boards, setBoards] = useState<Board[]>([]);
  const [sessions, setSessions] = useState<OtaSession[]>([]);
  const [events, setEvents] = useState<HermesEvent[]>([]);

  const [firmwareLibrary, setFirmwareLibrary] = useState<FirmwareInfo[]>([]);
  const [activeFirmwareName, setActiveFirmwareName] = useState<string | null>(null);

  const [otaFileName, setOtaFileName] = useState<string | null>(() => loadOtaFile().name);
  const [otaFileBytes, setOtaFileBytes] = useState<Uint8Array | null>(() => loadOtaFile().bytes);
  const [otaFwMajor, setOtaFwMajor] = useState(() => loadOtaFile().fwMajor);
  const [otaFwMinor, setOtaFwMinor] = useState(() => loadOtaFile().fwMinor);
  const setOtaFile = useCallback((name: string | null, bytes: Uint8Array | null) => {
    setOtaFileName(name);
    setOtaFileBytes(bytes);
  }, []);

  // Persist across a full app restart, not just in-app navigation — see
  // loadOtaFile's comment above for why this needs real localStorage rather
  // than just living in this always-mounted context.
  useEffect(() => {
    try {
      if (otaFileName && otaFileBytes) {
        const entry: StoredOtaFile = { name: otaFileName, bytesB64: bytesToBase64(otaFileBytes), fwMajor: otaFwMajor, fwMinor: otaFwMinor };
        localStorage.setItem(OTA_FILE_LS_KEY, JSON.stringify(entry));
      } else {
        localStorage.removeItem(OTA_FILE_LS_KEY);
      }
    } catch {
      /* ignore — e.g. quota exceeded on a very large firmware file */
    }
  }, [otaFileName, otaFileBytes, otaFwMajor, otaFwMinor]);

  // Tells the backend process the UI is still open. The packaged exe has no
  // window-close hook of its own (the browser window is a separate OS
  // process from the Python server), so without this the server just keeps
  // running forever after the window closes — the heartbeat timeout on the
  // backend is what lets it notice and fully exit.
  //
  // Deliberately does NOT also fire an immediate close signal on
  // beforeunload/pagehide anymore — those fire for ANY tab closing or
  // reloading (including just refreshing this same tab, or closing one of
  // several open tabs), and there is no way to tell "the user is truly done
  // with the app" apart from "this one tab happened to unload." An instant
  // close-on-unload was killing the entire backend — CAN session, embedded
  // Postgres, everything — out from under an active connection just from a
  // page refresh. Relying solely on the heartbeat lapsing (see main.py's
  // _HEARTBEAT_TIMEOUT_S) means a real close still cleans up, just up to
  // that timeout later instead of instantly — a far better trade than
  // randomly killing a live session.
  useEffect(() => {
    const ping = () => { fetch(`${API_BASE}/app/heartbeat`, { method: "POST" }).catch(() => {}); };
    ping();
    const id = setInterval(ping, 3000);
    return () => clearInterval(id);
  }, []);

  const [bulkTransport, setBulkTransportState] = useState<BulkTransport>("http");
  const [tcpPushState, setTcpPushState] = useState<TcpPushState>({ state: "stopped", error: null, port: null });

  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [serialLinkState, setSerialLinkState] = useState<SerialLinkState>({
    state: "disconnected", error: null, port: null, baud: null, board_id: null,
  });

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);

  const setConfig = useCallback((c: HermesConfig) => {
    setConfigState(c);
    localStorage.setItem(LS_KEY, JSON.stringify(c));
  }, []);

  const clearAuth = useCallback(() => {
    setAuthState({ token: null, user: null });
    localStorage.removeItem(AUTH_LS_KEY);
  }, []);

  const persistAuth = useCallback((t: string, u: AuthUser) => {
    setAuthState({ token: t, user: u });
    localStorage.setItem(AUTH_LS_KEY, JSON.stringify({ token: t, user: u }));
  }, []);

  // ── REST helpers ─────────────────────────────────────────────────
  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(`${config.apiBase}${path}`, {
        ...init,
        headers: {
          ...(init?.body && !(init.body instanceof FormData)
            ? { "Content-Type": "application/json" }
            : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init?.headers || {}),
        },
      });
      if (!res.ok) {
        if (res.status === 401) clearAuth();
        const text = await res.text().catch(() => res.statusText);
        // FastAPI's HTTPException body is {"detail": "..."} — surface just
        // that human-readable message, not the raw "400 {...}" blob (which
        // is what every toast.error(...) description was showing verbatim).
        let message = text || res.statusText;
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed?.detail === "string") message = parsed.detail;
        } catch {
          /* not JSON — fall back to the raw text as-is */
        }
        throw new Error(message);
      }
      if (res.headers.get("content-type")?.includes("application/json")) {
        return res.json();
      }
      return null;
    },
    [config.apiBase, token, clearAuth],
  );

  const login = useCallback(async (username: string, password: string) => {
    const res = await api("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
    persistAuth(res.token, res.user);
  }, [api, persistAuth]);

  // Returns where the code actually went — normally the same address, but
  // can differ if the backend's HERMES_OTP_STATIC_RECIPIENT redirects every
  // signup OTP to one fixed inbox; the caller should display THIS, not the
  // email the operator typed, or the two visibly disagree.
  const sendSignupOtp = useCallback(async (email: string): Promise<string> => {
    const res = await api("/auth/signup/send-otp", { method: "POST", body: JSON.stringify({ email }) });
    return res?.sent_to ?? email;
  }, [api]);

  const signup = useCallback(async (username: string, email: string, password: string, otp: string) => {
    const res = await api("/auth/signup", { method: "POST", body: JSON.stringify({ username, email, password, otp }) });
    persistAuth(res.token, res.user);
  }, [api, persistAuth]);

  const logout = useCallback(async () => {
    try {
      await api("/auth/logout", { method: "POST" });
    } catch {
      /* token may already be invalid/expired — clear locally regardless */
    }
    clearAuth();
  }, [api, clearAuth]);

  const refreshBoards = useCallback(async () => {
    const data = await api("/boards");
    setBoards(data ?? []);
  }, [api]);

  const removeBoard = useCallback(async (boardId: string) => {
    await api(`/boards/${encodeURIComponent(boardId)}`, { method: "DELETE" });
    setBoards((prev) => prev.filter((b) => b.board_id !== boardId));
  }, [api]);

  const uploadFirmware = useCallback(
    async (file: File): Promise<FirmwareInfo> => {
      const fd = new FormData();
      fd.append("file", file);
      const info = await api("/firmware", { method: "POST", body: fd });
      setFirmwareLibrary((prev) => [...prev.filter((f) => f.filename !== info.filename), info]);
      setActiveFirmwareName(info.filename);
      return info;
    },
    [api],
  );

  const activateFirmware = useCallback(async (filename: string) => {
    await api(`/firmware/${encodeURIComponent(filename)}/activate`, { method: "POST" });
    setActiveFirmwareName(filename);
  }, [api]);

  const overrideFirmwareVersion = useCallback(async (filename: string, fwVersion: string) => {
    const res = await api(`/firmware/${encodeURIComponent(filename)}/override-version`, {
      method: "POST",
      body: JSON.stringify({ fw_version: fwVersion }),
    });
    setFirmwareLibrary((prev) => prev.map((f) => (f.filename === filename ? { ...f, fw_version: res.fw_version } : f)));
  }, [api]);

  const deleteFirmware = useCallback(async (filename: string) => {
    const res = await api(`/firmware/${encodeURIComponent(filename)}`, { method: "DELETE" });
    setFirmwareLibrary((prev) => prev.filter((f) => f.filename !== filename));
    setActiveFirmwareName(res?.active ?? null);
  }, [api]);

  const setBulkTransport = useCallback(async (mode: BulkTransport) => {
    await api("/transport/bulk", { method: "POST", body: JSON.stringify({ mode }) });
    setBulkTransportState(mode);
  }, [api]);

  const startTcpPush = useCallback(async () => {
    await api("/transport/tcp/start", { method: "POST" });
  }, [api]);

  const stopTcpPush = useCallback(async () => {
    await api("/transport/tcp/stop", { method: "POST" });
  }, [api]);

  const refreshSerialPorts = useCallback(async () => {
    const data = await api("/link/serial/ports");
    setSerialPorts(data?.ports ?? []);
  }, [api]);

  const connectSerial = useCallback(async (port: string, baud: number, boardId?: string) => {
    await api("/link/serial/connect", {
      method: "POST",
      body: JSON.stringify({ port, baud, board_id: boardId || undefined }),
    });
  }, [api]);

  const disconnectSerial = useCallback(async () => {
    await api("/link/serial/disconnect", { method: "POST" });
  }, [api]);

  const startOta = useCallback(
    async (boardIds: string[], firmwareFilename?: string) => {
      const result = await api("/ota/start", {
        method: "POST",
        body: JSON.stringify({ board_ids: boardIds, firmware_filename: firmwareFilename }),
      });
      return result;
    },
    [api],
  );

  const abortOta = useCallback(
    async (sessionId: string) => {
      await api(`/ota/${sessionId}/abort`, { method: "POST" });
    },
    [api],
  );

  const startBroker = useCallback(async () => {
    await api("/broker/start", { method: "POST" });
  }, [api]);

  const stopBroker = useCallback(async () => {
    await api("/broker/stop", { method: "POST" });
  }, [api]);

  // ── WebSocket — event stream ─────────────────────────────────────
  useEffect(() => {
    if (!token) {
      wsRef.current?.close();
      wsRef.current = null;
      setConnected(false);
      return;
    }
    let cancelled = false;

    const connect = () => {
      if (cancelled) return;
      try {
        const ws = new WebSocket(`${config.wsUrl}?token=${encodeURIComponent(token)}`);
        wsRef.current = ws;

        ws.onopen = () => {
          setConnected(true);
          // bootstrap state
          refreshBoards().catch(() => undefined);
          refreshSerialPorts().catch(() => undefined);
          fetch(`${config.apiBase}/broker/state`)
            .then((r) => (r.ok ? r.json() : null))
            .then((s) => s?.state && setBrokerState(s.state))
            .catch(() => undefined);
        };

        ws.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data);
            if (!msg?.type) return;
            switch (msg.type) {
              case "boards":
                setBoards(msg.boards);
                break;
              case "board_update":
                setBoards((prev) => {
                  const idx = prev.findIndex((b) => b.board_id === msg.board.board_id);
                  if (idx < 0) return [...prev, msg.board];
                  const copy = [...prev];
                  copy[idx] = msg.board;
                  return copy;
                });
                break;
              case "board_removed":
                setBoards((prev) => prev.filter((b) => b.board_id !== msg.board_id));
                break;
              case "session":
                setSessions((prev) => {
                  const idx = prev.findIndex((s) => s.session_id === msg.session.session_id);
                  if (idx < 0) return [msg.session, ...prev].slice(0, 50);
                  const copy = [...prev];
                  copy[idx] = msg.session;
                  return copy;
                });
                break;
              case "broker_state":
                setBrokerState(msg.state);
                break;
              case "firmware_library":
                setFirmwareLibrary(msg.items ?? []);
                setActiveFirmwareName(msg.active ?? null);
                break;
              case "bulk_transport":
                setBulkTransportState(msg.mode);
                break;
              case "tcp_push_state":
                setTcpPushState((prev) => ({ ...prev, state: msg.state }));
                break;
              case "serial_link_state":
                setSerialLinkState((prev) => ({ ...prev, state: msg.state === "connected" ? "connected" : "disconnected", board_id: msg.board_id ?? null }));
                break;
              case "event":
                setEvents((prev) => [
                  { type: msg.event_type, ts: msg.ts, detail: msg.detail, board_id: msg.board_id },
                  ...prev,
                ].slice(0, 200));
                break;
            }
          } catch {
            /* malformed event — ignore */
          }
        };

        ws.onerror = () => undefined;
        ws.onclose = () => {
          setConnected(false);
          wsRef.current = null;
          if (cancelled) return;
          reconnectRef.current = window.setTimeout(connect, 2000);
        };
      } catch {
        reconnectRef.current = window.setTimeout(connect, 2000);
      }
    };

    connect();
    return () => {
      cancelled = true;
      if (reconnectRef.current !== null) window.clearTimeout(reconnectRef.current);
      wsRef.current?.close();
    };
  }, [config.wsUrl, config.apiBase, token, refreshBoards, refreshSerialPorts]);

  // Poll the TCP push server + serial link REST state occasionally — the WS
  // events cover changes, but a fresh page load needs an initial snapshot too.
  useEffect(() => {
    if (!connected) return;
    api("/transport/tcp/state").then((s) => s && setTcpPushState(s)).catch(() => undefined);
    api("/link/serial/state").then((s) => s && setSerialLinkState(s)).catch(() => undefined);
  }, [connected, api]);

  const activeFirmware = useMemo(
    () => firmwareLibrary.find((f) => f.filename === activeFirmwareName) ?? null,
    [firmwareLibrary, activeFirmwareName],
  );

  const value = useMemo<HermesContextValue>(
    () => ({
      config,
      setConfig,
      token,
      user,
      login,
      sendSignupOtp,
      signup,
      logout,
      connected,
      brokerState,
      boards,
      sessions,
      events,
      firmwareLibrary,
      activeFirmwareName,
      activeFirmware,
      uploadFirmware,
      activateFirmware,
      overrideFirmwareVersion,
      deleteFirmware,
      bulkTransport,
      setBulkTransport,
      tcpPushState,
      startTcpPush,
      stopTcpPush,
      serialPorts,
      refreshSerialPorts,
      serialLinkState,
      connectSerial,
      disconnectSerial,
      refreshBoards,
      removeBoard,
      startOta,
      abortOta,
      startBroker,
      stopBroker,
      otaFileName,
      otaFileBytes,
      otaFwMajor,
      otaFwMinor,
      setOtaFile,
      setOtaFwMajor,
      setOtaFwMinor,
    }),
    [
      config, setConfig, token, user, login, sendSignupOtp, signup, logout, connected, brokerState, boards, sessions, events,
      firmwareLibrary, activeFirmwareName, activeFirmware, uploadFirmware, activateFirmware, overrideFirmwareVersion, deleteFirmware,
      bulkTransport, setBulkTransport, tcpPushState, startTcpPush, stopTcpPush,
      serialPorts, refreshSerialPorts, serialLinkState, connectSerial, disconnectSerial,
      refreshBoards, removeBoard, startOta, abortOta, startBroker, stopBroker,
      otaFileName, otaFileBytes, otaFwMajor, otaFwMinor, setOtaFile, setOtaFwMajor, setOtaFwMinor,
    ],
  );

  return <HermesContext.Provider value={value}>{children}</HermesContext.Provider>;
}

export function useHermes() {
  const ctx = useContext(HermesContext);
  if (!ctx) throw new Error("useHermes must be used inside HermesProvider");
  return ctx;
}
