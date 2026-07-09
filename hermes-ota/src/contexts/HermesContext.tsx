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

const DEFAULT_API_BASE = "http://127.0.0.1:8100";
const DEFAULT_WS = "ws://127.0.0.1:8100/ws/events";

const LS_KEY = "hermes.config.v1";

export type BrokerState = "stopped" | "starting" | "running" | "error";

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

interface HermesConfig {
  apiBase: string;
  wsUrl: string;
}

interface HermesContextValue {
  config: HermesConfig;
  setConfig: (c: HermesConfig) => void;
  connected: boolean;
  brokerState: BrokerState;
  boards: Board[];
  firmware: FirmwareInfo | null;
  sessions: OtaSession[];
  events: HermesEvent[];
  // actions
  refreshBoards: () => Promise<void>;
  uploadFirmware: (file: File) => Promise<FirmwareInfo>;
  startOta: (boardIds: string[]) => Promise<{ sessions: OtaSession[] }>;
  abortOta: (sessionId: string) => Promise<void>;
  startBroker: () => Promise<void>;
  stopBroker: () => Promise<void>;
}

const HermesContext = createContext<HermesContextValue | null>(null);

function loadConfig(): HermesConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.apiBase && parsed?.wsUrl) return parsed;
    }
  } catch {
    /* ignore */
  }
  return { apiBase: DEFAULT_API_BASE, wsUrl: DEFAULT_WS };
}

export function HermesProvider({ children }: { children: ReactNode }) {
  const [config, setConfigState] = useState<HermesConfig>(loadConfig);
  const [connected, setConnected] = useState(false);
  const [brokerState, setBrokerState] = useState<BrokerState>("stopped");
  const [boards, setBoards] = useState<Board[]>([]);
  const [firmware, setFirmware] = useState<FirmwareInfo | null>(null);
  const [sessions, setSessions] = useState<OtaSession[]>([]);
  const [events, setEvents] = useState<HermesEvent[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectRef = useRef<number | null>(null);

  const setConfig = useCallback((c: HermesConfig) => {
    setConfigState(c);
    localStorage.setItem(LS_KEY, JSON.stringify(c));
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
          ...(init?.headers || {}),
        },
      });
      if (!res.ok) {
        const text = await res.text().catch(() => res.statusText);
        throw new Error(`${res.status} ${text}`);
      }
      if (res.headers.get("content-type")?.includes("application/json")) {
        return res.json();
      }
      return null;
    },
    [config.apiBase],
  );

  const refreshBoards = useCallback(async () => {
    const data = await api("/boards");
    setBoards(data ?? []);
  }, [api]);

  const uploadFirmware = useCallback(
    async (file: File): Promise<FirmwareInfo> => {
      const fd = new FormData();
      fd.append("file", file);
      const info = await api("/firmware", { method: "POST", body: fd });
      setFirmware(info);
      return info;
    },
    [api],
  );

  const startOta = useCallback(
    async (boardIds: string[]) => {
      const result = await api("/ota/start", {
        method: "POST",
        body: JSON.stringify({ board_ids: boardIds }),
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
    let cancelled = false;

    const connect = () => {
      if (cancelled) return;
      try {
        const ws = new WebSocket(config.wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          setConnected(true);
          // bootstrap state
          refreshBoards().catch(() => undefined);
          fetch(`${config.apiBase}/firmware/current`)
            .then((r) => (r.ok ? r.json() : null))
            .then((info) => info && setFirmware(info))
            .catch(() => undefined);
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
              case "firmware":
                setFirmware(msg.firmware);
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
  }, [config.wsUrl, config.apiBase, refreshBoards]);

  const value = useMemo<HermesContextValue>(
    () => ({
      config,
      setConfig,
      connected,
      brokerState,
      boards,
      firmware,
      sessions,
      events,
      refreshBoards,
      uploadFirmware,
      startOta,
      abortOta,
      startBroker,
      stopBroker,
    }),
    [
      config, setConfig, connected, brokerState, boards, firmware, sessions, events,
      refreshBoards, uploadFirmware, startOta, abortOta, startBroker, stopBroker,
    ],
  );

  return <HermesContext.Provider value={value}>{children}</HermesContext.Provider>;
}

export function useHermes() {
  const ctx = useContext(HermesContext);
  if (!ctx) throw new Error("useHermes must be used inside HermesProvider");
  return ctx;
}
