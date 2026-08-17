import { createContext, useContext, useState, useEffect, useMemo, useRef, useCallback, ReactNode } from "react";
import { useTcpStream } from "@/hooks/useTcpStream";
import { useHermes } from "@/contexts/HermesContext";
import { API_BASE } from "@/lib/backend";
import { getLogsIntervalMs } from "@/lib/appSettings";

// ── Types ────────────────────────────────────────────────────────────────

export interface BoardData {
  id: string;
  outputs: boolean[];
  inputs: boolean[];
  status: "online" | "offline";
  ip: string;
  port: number;
  last_heartbeat: number;
}

export interface BoardLogEntry {
  id: number;
  boardId: string;
  type: "output" | "input" | "timer" | "rule";
  index: number;
  value: boolean;
  label: string;
  timestamp: string;
}

export interface AlarmEntry {
  id: string;
  severity: "critical" | "warning";
  message: string;
  since: number; // ms epoch — when this condition first became true
}

// Timer with multiple outputs, each with ON/OFF delay
export interface TimerOutputConfig {
  outputIndex: number;
  onDelaySec: number;   // seconds before turning ON
  offDelaySec: number;  // seconds before turning OFF
  onAuto: boolean;      // true = auto ON when Run clicked
  offAuto: boolean;     // true = auto OFF after ON completes
}

export interface TimerPreset {
  id: number;
  name: string;
  outputs: TimerOutputConfig[];
  enabled: boolean;
}

// A running countdown for a single output toggle
export interface RunningTimer {
  presetId: number;
  name: string;
  outputIndex: number;
  value: boolean;        // what to apply when done
  remainingSec: number;
  // Cycle support: if set, after this timer fires schedule next phase
  cycle?: true;
  nextValue?: boolean;   // the value for the next phase
  nextDelaySec?: number; // the delay for the next phase
  autoPhase?: "on" | "off";  // for auto mode: current phase
}

export interface InputRule {
  id: number;
  name: string;
  inputIndex: number;
  trigger: "high" | "low";
  actions: { outputIndex: number; value: boolean }[];
  enabled: boolean;
  linkedTimerId?: number;  // if set, use timer delays instead of immediate
}

export interface BoardConfig {
  boardName: string;
  outputNames: string[];
  inputNames: string[];
  timerPresets: TimerPreset[];
  inputRules: InputRule[];
  // SRS Rev 3.0 UI-F-67/68 — last-known configured heartbeat period (ms) for
  // this board's 0x280+N input-status frame, and an optional per-board
  // override of the offline-detection threshold. Both undefined until the
  // operator actually reads/raises them on the Board Detail screen; the
  // threshold override exists because raising a board's heartbeat period
  // above the (otherwise fleet-wide) ONLINE_WINDOW_MS would make this board
  // get marked OFFLINE even while healthy.
  heartbeatPeriodMs?: number;
  offlineThresholdMsOverride?: number;
}

interface BoardContextType {
  boards: BoardData[];
  selectedBoardId: string | null;
  selectBoard: (id: string) => void;
  toggleOutput: (boardId: string, outputIndex: number, value: boolean) => void;
  writeOutputs: (boardId: string, outputs: boolean[]) => void;
  refreshBoards: () => void;
  connected: boolean;
  isDemo: boolean;
  logs: BoardLogEntry[];
  clearLogs: () => void;
  getConfig: (boardId: string) => BoardConfig;
  updateConfig: (boardId: string, config: Partial<BoardConfig>) => void;
  addTimerPreset: (boardId: string, preset: Omit<TimerPreset, "id">) => void;
  removeTimerPreset: (boardId: string, presetId: number) => void;
  runAutoTimer: (boardId: string, presetId: number) => void;
  stopAutoTimer: (boardId: string, presetId: number) => void;
  runningTimers: Record<string, RunningTimer[]>;
  addInputRule: (boardId: string, rule: Omit<InputRule, "id">) => void;
  removeInputRule: (boardId: string, ruleId: number) => void;
  toggleInputRule: (boardId: string, ruleId: number) => void;
  alarms: AlarmEntry[];
  acknowledgedAlarmIds: string[];
  acknowledgeAlarm: (id: string) => void;
}

const BoardContext = createContext<BoardContextType | null>(null);

// ── Helpers ─────────────────────────────────────────────────────────────

function loadJSON<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch { return fallback; }
}
function saveJSON(key: string, value: unknown) { localStorage.setItem(key, JSON.stringify(value)); }

const DEFAULT_CONFIG: BoardConfig = {
  boardName: "", outputNames: Array(15).fill(""), inputNames: Array(4).fill(""),
  timerPresets: [], inputRules: [],
};

const HW_OUT = ["DO1 (PA8)","DO2 (PA9)","DO3 (PA10)","DO4 (PA11)","DO6 (PC6)","DO7 (PC7)","DO8 (PC8)","DO9 (PC9)","DO10 (PB12)","DO11 (PB13)","DO12 (PB14)","DO13 (PB15)","DO14 (PA15)","DO15 (PD0)","DO16"];
const HW_IN = ["DI1 (PA4)","DI2 (PA5)","DI3 (PA6)","DI4 (PA7)"];

// TEMPORARY — shows one placeholder board so Board Control's layout can be
// previewed with nothing connected. Auto-clears the moment any real board
// (CAN-discovered or Hermes/MQTT) shows up; remove this block entirely once
// it's no longer needed for UI review.
const DEMO_BOARD_ID = "Demo Board";

let logCounter = 0;
let presetIdCounter = 100;
let ruleIdCounter = 100;
const CAN_OUTPUT_ID = "100";     // SRS 0x100 — broadcast DO output control (same frame for every board)
const CAN_RX_BASE   = 0x180;     // SRS 0x180+N — board → host seq events/read-responses (liveness only here)
const CAN_RX_MAX    = 0x1E4;     // 0x180+100
const INPUT_RX_BASE = 0x280;     // SRS 0x280+N — board → host input-status heartbeat (DI bits)
const INPUT_RX_MAX  = 0x2E4;     // 0x280+100
// SRS UI-F-09 specifies 800ms; loosened to 3s deliberately — the USB-CAN-FD
// adapter has occasional 1-2s silent gaps that self-recover on their own
// (see ota/main.py's idle-reopen), and 800ms was flagging every one of those
// as a real "board offline" event. 3s still catches a genuinely dead board
// quickly, just without alarming on a recovery blip. Revert to 800 if this
// needs to match the spec value exactly.
export const ONLINE_WINDOW_MS = 3000;
// Was 500 — with the 30s log-interval throttling already cutting down entry
// volume a lot, older entries were still getting silently evicted (FIFO)
// well before a normal work session ended, reading as "logs disappearing."
// 5000 gives realistic day-long headroom; still bounded so localStorage
// (which has its own ~5-10MB origin quota) doesn't fail to save.
const MAX_LOGS = 5000;

// Real per-NodeID board identity, matching SequenceControl.tsx's discovery
// scheme, instead of one synthetic board per USB/TCP connection.
const nodeBoardId = (nodeId: number) => `Node ${nodeId}`;

function encodeOutputs(outputs: boolean[]): [number, number] {
  let b0 = 0, b1 = 0;
  for (let i = 0; i < Math.min(8, outputs.length); i++) { if (outputs[i]) b0 |= 1 << i; }
  for (let i = 8; i < Math.min(15, outputs.length); i++) { if (outputs[i]) b1 |= 1 << (i - 8); }
  return [b0, b1];
}
function decodeInputs(b: number): boolean[] { return [!!(b & 1), !!(b & 2), !!(b & 4), !!(b & 8)]; }
function sendFrame(outputs: boolean[], send: (msg: string) => void) {
  const [b0, b1] = encodeOutputs(outputs);
  send(`${CAN_OUTPUT_ID}#${b0.toString(16).padStart(2,'0').toUpperCase()}${b1.toString(16).padStart(2,'0').toUpperCase()}\n`);
}

// ── Provider ─────────────────────────────────────────────────────────────

export function BoardProvider({ children }: { children: ReactNode }) {
  const { feed, status, activeEndpoint, sendMessage } = useTcpStream();
  const { token } = useHermes();
  // Backend routes now require auth — read via ref so the fetch helpers below
  // (all defined with stable deps) always see the latest token without
  // needing to be redeclared on every login/logout.
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const authHeaders = useCallback((): Record<string, string> => (
    tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {}
  ), []);

  const [boards, setBoards] = useState<BoardData[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const isDemo = boards.length === 1 && boards[0].id === DEMO_BOARD_ID;
  const [logs, setLogs] = useState<BoardLogEntry[]>(() => loadJSON("boards.logs", []));
  const [configs, setConfigs] = useState<Record<string, BoardConfig>>(() => loadJSON("boards.configs", {}));
  const [runningTimers, setRunningTimers] = useState<Record<string, RunningTimer[]>>({});
  // Track which rule IDs are currently active (input is still in triggered state)
  const activeRulesRef = useRef<Set<number>>(new Set());


  const prevBoardsRef = useRef<BoardData[]>(boards);
  const boardsRef = useRef(boards); boardsRef.current = boards;
  const sendRef = useRef(sendMessage); sendRef.current = sendMessage;
  const configsRef = useRef(configs); configsRef.current = configs;
  const connected = !!activeEndpoint && (status.includes("Streaming") || status.includes("BRIDGE_CONNECTED") || status.includes("ACTIVE"));
  // Exact moment (ms epoch, computed from the board's OWN last_heartbeat —
  // not wall-clock "now" when some poll tick happens to notice it) that each
  // board actually crossed the offline threshold. The alarm effect below
  // reads this so an alarm's `since` reflects when the data really went
  // stale, not whenever React got around to re-rendering.
  const offlineSinceRef = useRef<Record<string, number>>({});

  useEffect(() => { saveJSON("boards.logs", logs.slice(-MAX_LOGS)); }, [logs]);
  useEffect(() => { saveJSON("boards.configs", configs); }, [configs]);
  // Outputs are fleet-wide/shared (see toggleOutput/writeOutputs) — persist
  // the last-commanded state so a page reload, sleep, or PC restart shows
  // what was actually last sent to the board instead of resetting to "off".
  useEffect(() => {
    if (boards[0]?.outputs) saveJSON("boards.outputs", boards[0].outputs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boards[0]?.outputs]);

  // Reset inputs to LOW when connection drops — those are live sensor
  // readings, unknown once we stop hearing from the board. Outputs are NOT
  // reset: they're physically latched relays on the board itself, which
  // don't revert just because the CAN link (or the PC) went to sleep. The
  // last commanded state stays displayed, matching physical reality — see
  // the persisted "boards.outputs" load/save below.
  useEffect(() => {
    if (!connected) {
      setBoards(prev => prev.map(b => ({
        ...b,
        status: "offline" as const,
        inputs: Array(4).fill(false),
      })));
    }
  }, [connected]);

  // ── Sync configs to backend DB ──
  const syncConfigToBackend = useCallback(async (boardId: string, cfg: BoardConfig) => {
    try {
      await fetch(`${API_BASE}/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          board_id: boardId,
          board_name: cfg.boardName,
          output_names: cfg.outputNames,
          input_names: cfg.inputNames,
        }),
      });
    } catch { /* backend may not be running */ }
  }, [authHeaders]);

  const syncTimerToBackend = useCallback(async (boardId: string, preset: Omit<TimerPreset, "id"> & { id?: number }) => {
    try {
      const res = await fetch(`${API_BASE}/timers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ board_id: boardId, name: preset.name, outputs: preset.outputs, enabled: preset.enabled }),
      });
      const data = await res.json();
      return data.timer?.id;
    } catch { return undefined; }
  }, [authHeaders]);

  const syncRuleToBackend = useCallback(async (boardId: string, rule: Omit<InputRule, "id"> & { id?: number }) => {
    try {
      await fetch(`${API_BASE}/rules`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          board_id: boardId, name: rule.name, input_index: rule.inputIndex,
          trigger: rule.trigger, actions: rule.actions, enabled: rule.enabled,
          linked_timer_id: rule.linkedTimerId || null,
        }),
      });
    } catch { /* backend may not be running */ }
  }, [authHeaders]);

  const deleteTimerFromBackend = useCallback(async (timerId: number) => {
    try { await fetch(`${API_BASE}/timers/${timerId}`, { method: "DELETE", headers: authHeaders() }); } catch {}
  }, [authHeaders]);

  const deleteRuleFromBackend = useCallback(async (ruleId: number) => {
    try { await fetch(`${API_BASE}/rules/${ruleId}`, { method: "DELETE", headers: authHeaders() }); } catch {}
  }, [authHeaders]);

  const toggleRuleOnBackend = useCallback(async (ruleId: number) => {
    try { await fetch(`${API_BASE}/rules/${ruleId}/toggle`, { method: "PATCH", headers: authHeaders() }); } catch {}
  }, [authHeaders]);

  // Load configs from backend — re-runs on login since /config requires auth
  // and this provider mounts before the user necessarily has a token yet.
  useEffect(() => {
    if (!token) return;
    const loadFromBackend = async () => {
      try {
        const res = await fetch(`${API_BASE}/config`, { headers: authHeaders() });
        const data = await res.json();
        if (data && typeof data === "object" && Object.keys(data).length > 0) {
          setConfigs(prev => {
            const merged = { ...prev };
            for (const [boardId, cfg] of Object.entries(data) as [string, any][]) {
              const existing = prev[boardId];
              const incomingName: string = cfg.board_name ?? cfg.boardName ?? "";
              const incomingOutputs: string[] = cfg.output_names ?? cfg.outputNames ?? Array(15).fill("");
              const incomingInputs: string[] = cfg.input_names ?? cfg.inputNames ?? Array(4).fill("");
              // The backend sync is fire-and-forget best-effort (see
              // syncConfigToBackend) — if it never landed (or landed before a
              // later local edit), this fetch would otherwise blindly stomp a
              // real local name/labels back to blank on every login. Prefer
              // whichever side actually has something for each field.
              merged[boardId] = {
                boardName: incomingName || existing?.boardName || "",
                outputNames: incomingOutputs.some(Boolean) ? incomingOutputs : (existing?.outputNames ?? incomingOutputs),
                inputNames: incomingInputs.some(Boolean) ? incomingInputs : (existing?.inputNames ?? incomingInputs),
                timerPresets: (cfg.timerPresets || []).map((t: any) => ({
                  id: t.id, name: t.name, enabled: t.enabled ?? true,
                  outputs: (t.outputs || []).map((o: any) => ({
                    ...o, onAuto: o.onAuto ?? false, offAuto: o.offAuto ?? false,
                  })),
                })),
                inputRules: (cfg.inputRules || []).map((r: any) => ({
                  id: r.id, name: r.name, inputIndex: r.inputIndex ?? r.input_index ?? 0,
                  trigger: r.trigger ?? r.trigger_type ?? "high",
                  actions: r.actions ?? [], enabled: r.enabled ?? true,
                  linkedTimerId: r.linkedTimerId ?? r.linked_timer_id ?? undefined,
                })),
              };
            }
            return merged;
          });
        }
      } catch { /* backend not running, use localStorage */ }
    };
    loadFromBackend();
  }, [token, authHeaders]);

  // Log helper
  const addLog = useCallback((boardId: string, type: BoardLogEntry["type"], index: number, value: boolean, customLabel?: string) => {
    const cfg = configsRef.current[boardId] || DEFAULT_CONFIG;
    const names = (type === "output" || type === "timer") ? cfg.outputNames : cfg.inputNames;
    const hw = (type === "output" || type === "timer") ? HW_OUT[index] : HW_IN[index];
    const label = customLabel || names[index] || hw || `${(type === "input" || type === "rule") ? "DI" : "DO"}${index+1}`;
    setLogs(prev => [...prev, { id: logCounter++, boardId, type, index, value, label, timestamp: new Date().toISOString() }].slice(-MAX_LOGS));
  }, []);

  // Raw per-bit input/output changes happen far more often than is useful to
  // read (potentially once per incoming CAN frame that touches that bit) —
  // buffered and flushed as one batch every the configured interval (default
  // 30s, see Settings), not logged immediately as each change arrives. Uses
  // the LATEST value per (board, type, index) at flush time, so a signal
  // that changes several times inside the window still ends up logged
  // correctly — nothing is silently lost, only delayed and de-duplicated
  // down to one row per signal per interval tick.
  const pendingLogRef = useRef<Record<string, { boardId: string; type: BoardLogEntry["type"]; index: number; value: boolean }>>({});
  // Seeded to "now" at mount, NOT 0 — a 0 sentinel would make the very first
  // 1s tick below see `now - 0` as a huge elapsed duration and flush
  // immediately, defeating the whole point of waiting out the interval
  // before the first entries ever appear.
  const lastGlobalFlushRef = useRef(Date.now());

  const logThrottled = useCallback((boardId: string, type: BoardLogEntry["type"], index: number, value: boolean) => {
    const key = `${boardId}/${type}/${index}`;
    pendingLogRef.current[key] = { boardId, type, index, value };
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      const interval = getLogsIntervalMs();
      if (now - lastGlobalFlushRef.current < interval) return;
      lastGlobalFlushRef.current = now;
      const pending = pendingLogRef.current;
      pendingLogRef.current = {};
      for (const entry of Object.values(pending)) {
        addLog(entry.boardId, entry.type, entry.index, entry.value);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [addLog]);

  // Fetch boards from backend API
  useEffect(() => {
    const fetchBoards = async () => {
      try {
        const res = await fetch(`${API_BASE}/boards`, { headers: authHeaders() });
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          // Prune any cached phantom entries — boards whose ID looks like an
          // IP/port that ISN'T in the server's authoritative list. These come
          // from legacy code paths (Hercules TCP-as-board) that the MQTT
          // backend should override. Real Hermes board ids look like
          // "board-001"; phantoms look like "127.0.0.1:1883".
          const serverIds = new Set(data.map((b: { id: string }) => b.id));
          const looksLikeEndpoint = (id: string) => /^[\d.]+:\d+$/.test(id) || /^USB:/.test(id) === false && /:\d+$/.test(id);
          setBoards(prev => prev.filter(b => serverIds.has(b.id) || !looksLikeEndpoint(b.id)));
          setBoards(prev => {
            let changed = false;
            const merged = [...prev];
            for (const b of data) {
              const idx = merged.findIndex(m => m.id === b.id);
              if (idx >= 0) {
                const existing = merged[idx];
                const newInputs = b.inputs || existing.inputs;
                const inputsSame = existing.inputs.every((v: boolean, i: number) => v === newInputs[i]);
                const backendOutputs: boolean[] | undefined = b.outputs;
                const outputsSame = !backendOutputs || existing.outputs.every((v: boolean, i: number) => v === backendOutputs[i]);
                if (existing.status !== b.status || !inputsSame || !outputsSame) {
                  const wentOffline = existing.status === "online" && b.status === "offline";
                  // Relays are physically latched — they do NOT reset
                  // themselves when the board drops off the bus (a backend
                  // restart is exactly this transition, every time), so keep
                  // showing the last known state instead of fabricating an
                  // "all OFF" reset here. Only adopt a new outputs value
                  // when the backend actually reports one that differs —
                  // e.g. a real CAN output-echo confirmation (main.py's
                  // _handle_can_rx, 0x301-0x364 band) once the board is back.
                  const newOutputs = !outputsSame && backendOutputs ? backendOutputs : existing.outputs;
                  merged[idx] = { ...existing, status: b.status, ip: b.ip, port: b.port, last_heartbeat: b.last_heartbeat, inputs: newInputs, outputs: newOutputs };
                  changed = true;
                  if (wentOffline) {
                    setRunningTimers(prev => {
                      const next = { ...prev };
                      delete next[existing.id];
                      return next;
                    });
                    addLog(existing.id, "output", 0, false, "Connection Lost");
                  }
                }
              } else {
                merged.push({ ...b, outputs: b.outputs || merged[0]?.outputs || Array(15).fill(false), inputs: b.inputs || Array(4).fill(false) });
                changed = true;
              }
            }
            return changed ? merged : prev;
          });
          setSelectedBoardId(prev => prev || data[0].id);
        }
      } catch { /* backend not running */ }
    };
    fetchBoards();
    const interval = setInterval(fetchBoards, 5000);
    return () => clearInterval(interval);
  }, []);

  // Discover real per-NodeID boards from live CAN traffic (SRS 0x180+N /
  // 0x280+N bands) and decode their input status — the same wire bands
  // SequenceControl.tsx uses, so every page agrees on which boards exist and
  // whether they're online. Replaces the old single-synthetic-board-per-
  // connection scheme (which broke down to "USB:undefined" because a real
  // multi-node CAN bus isn't "one board per USB port").
  //
  // MQTT/Hermes boards arrive via the /boards REST poll + announce topic
  // instead (real board_id strings like "board-001"), so this is skipped
  // for that transport.
  //
  // NOTE: TcpContext caps `feed` at 100 entries via `[...prev.slice(-99), rx]`
  // — a FIFO shift, not append-only growth. Tracking "last processed" by
  // array INDEX breaks the instant the buffer fills: index 99 stays "already
  // seen" forever even though the array keeps shifting new frames into that
  // slot, silently freezing discovery/liveness forever after the first ~100
  // frames. Track by frame TIMESTAMP instead — a property of the frame's
  // content, unaffected by the array reshuffling underneath it.
  const lastProcessedTsRef = useRef(0);
  useEffect(() => {
    if (!activeEndpoint || activeEndpoint.protocol === "mqtt") return;
    if (feed.length === 0) return;

    const seenNodes = new Map<number, number>();       // nodeId → last-seen ts (ms)
    const inputsByNode = new Map<number, boolean[]>();  // nodeId → decoded DI bits
    let maxTs = lastProcessedTsRef.current;

    for (const f of feed) {
      if (f.type !== 'rx') continue;
      const frameTs = new Date(f.timestamp).getTime() || 0;
      if (frameTs <= lastProcessedTsRef.current) continue;
      if (frameTs > maxTs) maxTs = frameTs;
      let text = f.message;
      if (f.raw) {
        const bytes: number[] = [];
        for (let k = 0; k < f.raw.length; k += 2) bytes.push(parseInt(f.raw.slice(k, k + 2), 16));
        text = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(bytes));
      }
      for (const line of text.split(/[\r\n]+/).filter(l => l.trim())) {
        const h = line.indexOf('#');
        if (h === -1) continue;
        const canId = parseInt(line.slice(0, h).trim(), 16);
        if (Number.isNaN(canId)) continue;

        let node: number | null = null;
        if (canId >= CAN_RX_BASE + 1 && canId <= CAN_RX_MAX) node = canId - CAN_RX_BASE;
        else if (canId >= INPUT_RX_BASE + 1 && canId <= INPUT_RX_MAX) node = canId - INPUT_RX_BASE;
        if (node === null) continue;

        const ts = new Date(f.timestamp).getTime() || Date.now();
        const prevTs = seenNodes.get(node);
        if (prevTs === undefined || ts > prevTs) seenNodes.set(node, ts);

        // Only the 0x280+N band carries the DI-status byte.
        if (canId < INPUT_RX_BASE + 1 || canId > INPUT_RX_MAX) continue;
        const v = parseInt(line.slice(h + 1).trim().slice(0, 2), 16);
        if (!isNaN(v)) inputsByNode.set(node, decodeInputs(v));
      }
    }
    lastProcessedTsRef.current = maxTs;
    if (seenNodes.size === 0) return;

    setBoards(prev => {
      const next = [...prev];
      for (const [node, ts] of seenNodes) {
        const id = nodeBoardId(node);
        const newInputs = inputsByNode.get(node);
        delete offlineSinceRef.current[id]; // back online — clear any stale offline-crossing timestamp
        const idx = next.findIndex(b => b.id === id);
        if (idx === -1) {
          // Outputs are a single shared fleet-wide relay state (SRS 0x100 is a
          // broadcast — there is no per-node output CAN ID), so a newly
          // discovered board starts mirroring whatever the fleet already
          // shows — or, if this is the first board since a page reload,
          // whatever was last commanded (persisted below), not a blind
          // "all off" guess that could contradict the board's real relays.
          next.push({
            id, outputs: next[0]?.outputs ?? loadJSON("boards.outputs", Array(15).fill(false)), inputs: newInputs ?? Array(4).fill(false),
            status: "online", ip: "Node", port: node, last_heartbeat: ts / 1000,
          });
        } else {
          const existing = next[idx];
          next[idx] = { ...existing, status: "online", last_heartbeat: ts / 1000, inputs: newInputs ?? existing.inputs };
        }
      }
      return next;
    });
    setConfigs(prev => {
      let changed = false;
      const merged = { ...prev };
      for (const node of seenNodes.keys()) {
        const id = nodeBoardId(node);
        if (!merged[id]) { merged[id] = { boardName: "", outputNames: [...HW_OUT], inputNames: [...HW_IN], timerPresets: [], inputRules: [] }; changed = true; }
      }
      return changed ? merged : prev;
    });
    setSelectedBoardId(prev => prev ?? nodeBoardId([...seenNodes.keys()][0]));
  }, [feed, activeEndpoint]);

  // Per-node online/offline timeout (SRS UI-F-09, ONLINE_WINDOW_MS) — keeps a
  // node that's gone quiet reflected as offline everywhere, not just on the
  // page that happens to be open when the last frame arrived. A board once
  // discovered is never removed from the fleet list just because its
  // heartbeat stopped — per explicit operator request, a scanned board stays
  // visible (as offline) rather than disappearing after a silence window.
  useEffect(() => {
    if (!activeEndpoint || activeEndpoint.protocol === "mqtt") return;
    const id = setInterval(() => {
      const now = Date.now();
      setBoards(prev => {
        let changed = false;
        const next: BoardData[] = [];
        for (const b of prev) {
          if (!b.id.startsWith("Node ")) { next.push(b); continue; }
          const silentMs = now - b.last_heartbeat * 1000;
          // SRS Rev 3.0 UI-F-68: a board's heartbeat period is configurable
          // per-board (see BoardControl.tsx), so the fleet-wide
          // ONLINE_WINDOW_MS is only safe for boards left at the firmware
          // default — a board deliberately raised above it needs its own
          // longer threshold or it gets marked offline while still healthy.
          const effectiveWindowMs = configsRef.current[b.id]?.offlineThresholdMsOverride ?? ONLINE_WINDOW_MS;
          if (b.status === "online" && silentMs > effectiveWindowMs) {
            changed = true;
            setRunningTimers(rt => { const n = { ...rt }; delete n[b.id]; return n; });
            addLog(b.id, "output", 0, false, "Node offline");
            // The threshold was actually crossed at last_heartbeat + window —
            // record that exact instant, not "now" (this tick can land up to
            // one poll interval after the real crossing).
            offlineSinceRef.current[b.id] = b.last_heartbeat * 1000 + effectiveWindowMs;
            // Outputs are physically latched on the board — they don't reset
            // just because we stopped hearing its heartbeat. Only inputs
            // (live readings) become unknown/LOW when offline.
            next.push({ ...b, status: "offline" as const, inputs: Array(4).fill(false) });
          } else {
            next.push(b);
          }
        }
        return changed ? next : prev;
      });
    }, 100);
    return () => clearInterval(id);
  }, [activeEndpoint, addLog]);

  // Track changes + evaluate input rules (only on actual value changes)
  useEffect(() => {
    const prev = prevBoardsRef.current;
    // Outputs are a single shared fleet-wide relay state (see the discovery
    // effect above), so every board's `outputs` array changes identically at
    // the same time — log that change once, not once per board.
    let outputsLoggedThisPass = false;
    for (const board of boards) {
      const old = prev.find(b => b.id === board.id);
      if (!old) continue;

      // Compare by value, not reference
      const inputsChanged = board.inputs.some((v, i) => v !== old.inputs[i]);
      const outputsChanged = board.outputs.some((v, i) => v !== old.outputs[i]);

      if (!inputsChanged && !outputsChanged) continue;

      if (inputsChanged) board.inputs.forEach((v, i) => { if (v !== old.inputs[i]) logThrottled(board.id, "input", i, v); });
      if (outputsChanged && !outputsLoggedThisPass) {
        outputsLoggedThisPass = true;
        board.outputs.forEach((v, i) => { if (v !== old.outputs[i]) logThrottled(board.id, "output", i, v); });
      }

      if (!inputsChanged) continue; // rules only fire on input changes

      const cfg = configsRef.current[board.id];
      if (cfg?.inputRules) {
        for (const rule of cfg.inputRules) {
          if (!rule.enabled) continue;
          const oldVal = old.inputs[rule.inputIndex];
          const newVal = board.inputs[rule.inputIndex];
          if (oldVal === newVal) continue; // this specific input didn't change

          const inputNow = newVal;
          const triggered = (rule.trigger === "high" && inputNow) || (rule.trigger === "low" && !inputNow);

          // Edge detection: only fire ON rising/falling edge, not while level stays same
          if (triggered && activeRulesRef.current.has(rule.id)) continue; // already running
          if (!triggered) activeRulesRef.current.delete(rule.id); // input went back — allow re-arm

          // If triggered → apply actions as configured
          // If reverse (input went opposite) → apply REVERSE of actions automatically
          const updated = [...board.outputs];
          let changed = false;

          // Check if this rule is linked to a timer (created via "Both")
          const linkedTimer = rule.linkedTimerId ? cfg.timerPresets.find(t => t.id === rule.linkedTimerId) : null;

          if (triggered) {
            activeRulesRef.current.add(rule.id); // mark as active — block re-trigger
            if (linkedTimer) {
              // ── INPUT HIGH → schedule ON with onDelay ──
              // No cycling. Timer is just a lead-in delay for the start phase.
              for (const a of rule.actions) {
                const timerCfg = linkedTimer.outputs.find(o => o.outputIndex === a.outputIndex);
                const onDelay = timerCfg?.onDelaySec ?? 0;
                const startVal = a.value;

                // Cancel any pending timers for this output first
                setRunningTimers(prev => ({
                  ...prev,
                  [board.id]: (prev[board.id]||[]).filter(t =>
                    !(t.outputIndex === a.outputIndex && t.presetId === linkedTimer.id)
                  ),
                }));

                if (onDelay > 0) {
                  // Schedule ON after delay
                  addLog(board.id, "rule", a.outputIndex, startVal,
                    `${rule.name}: DO${a.outputIndex+1}→${startVal?"ON":"OFF"} in ${onDelay}s`);
                  setRunningTimers(prev => ({
                    ...prev,
                    [board.id]: [...(prev[board.id]||[]).filter(t =>
                      !(t.outputIndex === a.outputIndex && t.presetId === linkedTimer.id)
                    ), { presetId: linkedTimer.id, name: rule.name, outputIndex: a.outputIndex,
                         value: startVal, remainingSec: onDelay }],
                  }));
                } else {
                  // onDelay = 0 → apply start phase immediately
                  updated[a.outputIndex] = startVal;
                  changed = true;
                  addLog(board.id, "rule", a.outputIndex, startVal,
                    `${rule.name}: DO${a.outputIndex+1}→${startVal?"ON":"OFF"}`);
                }
              }
              // Send only outputs that have 0 delay
              const zeroDelayOutputs = rule.actions.filter(a => {
                const tc = linkedTimer.outputs.find(o => o.outputIndex === a.outputIndex);
                return (tc?.onDelaySec ?? 0) === 0;
              });
              if (zeroDelayOutputs.length > 0) {
                setBoards(p => p.map(b => ({ ...b, outputs: updated })));
                sendFrame(updated, sendRef.current);
              } else {
                setBoards(p => p.map(b => ({ ...b, outputs: updated })));
              }
            } else {
              // Not linked — immediate
              for (const a of rule.actions) {
                if (updated[a.outputIndex] !== a.value) { updated[a.outputIndex] = a.value; changed = true; addLog(board.id, "rule", a.outputIndex, a.value, `${rule.name}: DO${a.outputIndex+1}→${a.value?"ON":"OFF"}`); }
              }
            }
          } else {
            // Input went back — cancel all cycling timers for this rule's outputs, turn OFF
            if (linkedTimer) {
              // ── INPUT LOW → schedule OFF with offDelay ──
              for (const a of rule.actions) {
                const timerCfg = linkedTimer.outputs.find(o => o.outputIndex === a.outputIndex);
                const offDelay = timerCfg?.offDelaySec ?? 0;
                const nextVal = !a.value;

                // Cancel any pending ON timer for this output
                setRunningTimers(prev => ({
                  ...prev,
                  [board.id]: (prev[board.id]||[]).filter(t =>
                    !(t.outputIndex === a.outputIndex && t.presetId === linkedTimer.id)
                  ),
                }));

                if (offDelay > 0) {
                  // Schedule OFF after delay
                  addLog(board.id, "rule", a.outputIndex, nextVal,
                    `${rule.name}: DO${a.outputIndex+1}→${nextVal?"ON":"OFF"} in ${offDelay}s`);
                  setRunningTimers(prev => ({
                    ...prev,
                    [board.id]: [...(prev[board.id]||[]).filter(t =>
                      !(t.outputIndex === a.outputIndex && t.presetId === linkedTimer.id)
                    ), { presetId: linkedTimer.id, name: rule.name, outputIndex: a.outputIndex,
                         value: nextVal, remainingSec: offDelay }],
                  }));
                } else {
                  // offDelay = 0 → apply reverse phase immediately
                  updated[a.outputIndex] = nextVal;
                  changed = true;
                  addLog(board.id, "rule", a.outputIndex, nextVal,
                    `${rule.name}: DO${a.outputIndex+1}→${nextVal?"ON":"OFF"} (reverse)`);
                }
              }
              const zeroDelayOutputs = rule.actions.filter(a => {
                const tc = linkedTimer.outputs.find(o => o.outputIndex === a.outputIndex);
                return (tc?.offDelaySec ?? 0) === 0;
              });
              if (zeroDelayOutputs.length > 0) {
                setBoards(p => p.map(b => ({ ...b, outputs: updated })));
                sendFrame(updated, sendRef.current);
              } else {
                setBoards(p => p.map(b => ({ ...b, outputs: updated })));
              }
            } else {
              for (const a of rule.actions) {
                const reverseVal = !a.value;
                if (updated[a.outputIndex] !== reverseVal) { updated[a.outputIndex] = reverseVal; changed = true; addLog(board.id, "rule", a.outputIndex, reverseVal, `${rule.name}: DO${a.outputIndex+1}→${reverseVal?"ON":"OFF"} (reverse)`); }
              }
            }
          }

          if (changed && !linkedTimer) {
            setBoards(p => p.map(b => ({ ...b, outputs: updated })));
            sendFrame(updated, sendRef.current);
            const affectedIndices = rule.actions.map(a => a.outputIndex);
            setRunningTimers(prev => ({
              ...prev,
              [board.id]: (prev[board.id] || []).filter(t => !affectedIndices.includes(t.outputIndex)),
            }));
          }
        }
      }
    }
    prevBoardsRef.current = boards;
  }, [boards, addLog, logThrottled]);

  // ── Timer countdown — every second, with auto-mode cycling ──
  useEffect(() => {
    const id = setInterval(() => {
      setRunningTimers(prev => {
        const next = { ...prev };
        let anyChanged = false;
        for (const boardId of Object.keys(next)) {
          const nextList: RunningTimer[] = [];
          for (const t of next[boardId]) {
            const rem = t.remainingSec - 1;
            if (rem <= 0) {
              // Timer done — apply value to hardware
              const board = boardsRef.current.find(b => b.id === boardId);
              if (board) {
                const updated = [...board.outputs];
                updated[t.outputIndex] = t.value;
                setBoards(p => p.map(b => ({ ...b, outputs: updated })));
                sendFrame(updated, sendRef.current);
                addLog(boardId, "timer", t.outputIndex, t.value,
                  `${t.name} — DO${t.outputIndex+1} → ${t.value?"ON":"OFF"}`);
              }

              // Auto single-shot: after ON fires → schedule OFF if offAuto is true
              if (t.autoPhase === "on") {
                // ON just fired → check if OFF should auto-fire
                const cfg = configsRef.current[boardId];
                const preset = cfg?.timerPresets.find(p => p.id === t.presetId);
                const timerCfg = preset?.outputs.find(o => o.outputIndex === t.outputIndex);
                if (timerCfg?.offAuto && timerCfg.offDelaySec > 0) {
                  nextList.push({
                    presetId: t.presetId, name: t.name, outputIndex: t.outputIndex,
                    value: false, remainingSec: timerCfg.offDelaySec, autoPhase: "off",
                  });
                }
                // No further cycling — single shot only
              }
              // autoPhase === "off" → done, no more scheduling
              anyChanged = true;
            } else {
              nextList.push({ ...t, remainingSec: rem });
              anyChanged = true;
            }
          }
          next[boardId] = nextList;
        }
        return anyChanged ? next : prev;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [addLog]);

  // ── Toggle output: checks timer config for ON/OFF delays ──
  //
  // Outputs are a single shared fleet-wide relay state — SRS 0x100 is a
  // broadcast frame with no per-node variant, so every board's outputs
  // array always mirrors the same value. `boardId` here only selects whose
  // Board Configuration timer presets govern the ON/OFF delay.
  const toggleOutput = useCallback((boardId: string, outputIndex: number, value: boolean) => {
    // Always update UI immediately
    setBoards(prev => {
      const base = prev.find(b => b.id === boardId)?.outputs ?? prev[0]?.outputs ?? Array(15).fill(false);
      const o = [...base]; o[outputIndex] = value;
      return prev.map(b => ({ ...b, outputs: o }));
    });

    // Check if this output has a timer preset
    const cfg = configsRef.current[boardId];
    // Find timer that includes this outputIndex
    const timer = cfg?.timerPresets.find(t => t.enabled && t.outputs.some(o => o.outputIndex === outputIndex));
    const timerCfg = timer?.outputs.find(o => o.outputIndex === outputIndex);

    if (timer && timerCfg) {
      const delay = value ? timerCfg.onDelaySec : timerCfg.offDelaySec;
      if (delay > 0) {
        addLog(boardId, "timer", outputIndex, value, `DO${outputIndex+1} → ${value?"ON":"OFF"} (${delay}s delay)`);
        setRunningTimers(prev => ({
          ...prev,
          [boardId]: [
            ...(prev[boardId]||[]).filter(t => t.outputIndex !== outputIndex),
            { presetId: timer.id, name: timer.name, outputIndex, value, remainingSec: delay },
          ],
        }));
        return;
      }
    }

    // No timer or delay=0 — send instantly
    const board = boardsRef.current.find(b => b.id === boardId);
    if (board) {
      const n = [...board.outputs]; n[outputIndex] = value;
      sendFrame(n, sendRef.current);
    }
  }, [addLog]);

  // All ON / All OFF — respects per-output timers. Fleet-wide (see toggleOutput).
  const writeOutputs = useCallback((boardId: string, outputs: boolean[]) => {
    setBoards(prev => prev.map(b => ({ ...b, outputs })));

    const cfg = configsRef.current[boardId];
    const instantOutputs = [...outputs];
    const timersToStart: RunningTimer[] = [];

    outputs.forEach((val, i) => {
      // Find timer config for this output
      const timer = cfg?.timerPresets.find(t => t.enabled && t.outputs.some(o => o.outputIndex === i));
      const timerCfg = timer?.outputs.find(o => o.outputIndex === i);
      if (timer && timerCfg) {
        const delay = val ? timerCfg.onDelaySec : timerCfg.offDelaySec;
        if (delay > 0) {
          const board = boardsRef.current.find(b => b.id === boardId);
          instantOutputs[i] = board?.outputs[i] ?? false;
          timersToStart.push({ presetId: timer.id, name: timer.name, outputIndex: i, value: val, remainingSec: delay });
        }
      }
    });

    sendFrame(instantOutputs, sendRef.current);

    if (timersToStart.length > 0) {
      setRunningTimers(prev => ({
        ...prev,
        [boardId]: [
          ...(prev[boardId]||[]).filter(t => !timersToStart.some(ts => ts.outputIndex === t.outputIndex)),
          ...timersToStart,
        ],
      }));
    }
  }, []);

  // Timer CRUD
  const addTimerPreset = useCallback((boardId: string, preset: Omit<TimerPreset, "id">) => {
    const localId = presetIdCounter++;
    setConfigs(prev => {
      const cfg = prev[boardId] || { ...DEFAULT_CONFIG };
      return { ...prev, [boardId]: { ...cfg, timerPresets: [...(cfg.timerPresets||[]), { ...preset, id: localId }] } };
    });
    // Sync to backend — backend returns real DB id
    syncTimerToBackend(boardId, { ...preset, id: localId });
  }, [syncTimerToBackend]);

  const removeTimerPreset = useCallback((boardId: string, presetId: number) => {
    setConfigs(prev => {
      const cfg = prev[boardId]; if (!cfg) return prev;
      return { ...prev, [boardId]: { ...cfg, timerPresets: cfg.timerPresets.filter(t => t.id !== presetId) } };
    });
    setRunningTimers(prev => ({ ...prev, [boardId]: (prev[boardId]||[]).filter(t => t.presetId !== presetId) }));
    deleteTimerFromBackend(presetId);
  }, [deleteTimerFromBackend]);

  // Run auto timer — for each output with onAuto: schedule ON after onDelaySec
  // When ON fires, if offAuto: schedule OFF after offDelaySec. Single shot, no cycling.
  const runAutoTimer = useCallback((boardId: string, presetId: number) => {
    const cfg = configsRef.current[boardId];
    const preset = cfg?.timerPresets.find(t => t.id === presetId);
    if (!preset) return;

    const board = boardsRef.current.find(b => b.id === boardId);
    if (!board) return;

    const updated = [...board.outputs];
    const newTimers: RunningTimer[] = [];

    for (const o of preset.outputs) {
      if (o.onAuto) {
        if (o.onDelaySec > 0) {
          // Schedule ON after delay
          addLog(boardId, "timer", o.outputIndex, true, `${preset.name}: DO${o.outputIndex+1} → ON in ${o.onDelaySec}s`);
          newTimers.push({
            presetId, name: preset.name, outputIndex: o.outputIndex,
            value: true, remainingSec: o.onDelaySec, autoPhase: "on",
          });
        } else {
          // ON instantly
          updated[o.outputIndex] = true;
          addLog(boardId, "timer", o.outputIndex, true, `${preset.name}: DO${o.outputIndex+1} → ON`);
          // If offAuto, schedule OFF
          if (o.offAuto && o.offDelaySec > 0) {
            newTimers.push({
              presetId, name: preset.name, outputIndex: o.outputIndex,
              value: false, remainingSec: o.offDelaySec, autoPhase: "off",
            });
          }
        }
      }
    }

    // Apply immediate changes
    setBoards(p => p.map(b => ({ ...b, outputs: updated })));
    if (updated.some((v, i) => v !== board.outputs[i])) {
      sendFrame(updated, sendRef.current);
    }

    // Add running timers
    if (newTimers.length > 0) {
      setRunningTimers(prev => ({
        ...prev,
        [boardId]: [
          ...(prev[boardId] || []).filter(t => t.presetId !== presetId),
          ...newTimers,
        ],
      }));
    }
  }, [addLog]);

  // Stop auto timer — cancel all running timers for this preset and turn off outputs
  const stopAutoTimer = useCallback((boardId: string, presetId: number) => {
    const cfg = configsRef.current[boardId];
    const preset = cfg?.timerPresets.find(t => t.id === presetId);

    // Cancel running timers
    setRunningTimers(prev => ({
      ...prev,
      [boardId]: (prev[boardId] || []).filter(t => t.presetId !== presetId),
    }));

    // Turn off all outputs in this preset
    if (preset) {
      const board = boardsRef.current.find(b => b.id === boardId);
      if (board) {
        const updated = [...board.outputs];
        for (const o of preset.outputs) {
          updated[o.outputIndex] = false;
          addLog(boardId, "timer", o.outputIndex, false, `${preset.name}: DO${o.outputIndex+1} → OFF (stopped)`);
        }
        setBoards(p => p.map(b => ({ ...b, outputs: updated })));
        sendFrame(updated, sendRef.current);
      }
    }
  }, [addLog]);

  // Input rule CRUD
  const addInputRule = useCallback((boardId: string, rule: Omit<InputRule, "id">) => {
    const localId = ruleIdCounter++;
    setConfigs(prev => {
      const cfg = prev[boardId] || { ...DEFAULT_CONFIG };
      return { ...prev, [boardId]: { ...cfg, inputRules: [...(cfg.inputRules||[]), { ...rule, id: localId }] } };
    });
    syncRuleToBackend(boardId, { ...rule, id: localId });
  }, [syncRuleToBackend]);

  const removeInputRule = useCallback((boardId: string, ruleId: number) => {
    setConfigs(prev => {
      const cfg = prev[boardId]; if (!cfg) return prev;
      return { ...prev, [boardId]: { ...cfg, inputRules: cfg.inputRules.filter(r => r.id !== ruleId) } };
    });
    deleteRuleFromBackend(ruleId);
  }, [deleteRuleFromBackend]);

  const toggleInputRule = useCallback((boardId: string, ruleId: number) => {
    setConfigs(prev => {
      const cfg = prev[boardId]; if (!cfg) return prev;
      return { ...prev, [boardId]: { ...cfg, inputRules: cfg.inputRules.map(r => r.id === ruleId ? { ...r, enabled: !r.enabled } : r) } };
    });
    toggleRuleOnBackend(ruleId);
  }, [toggleRuleOnBackend]);

  const refreshBoards = useCallback(() => {
    const now = Date.now()/1000;
    // Outputs stay as last commanded — see the offline-transition note above.
    setBoards(prev => prev.map(b => b.status === "online" && now - b.last_heartbeat > 10 ? { ...b, status: "offline" as const, inputs: Array(4).fill(false) } : b));
  }, []);

  const selectBoard = useCallback((id: string) => { setSelectedBoardId(id); }, []);
  const clearLogs = useCallback(() => { setLogs([]); }, []);
  const getConfig = useCallback((boardId: string): BoardConfig => configsRef.current[boardId] || { ...DEFAULT_CONFIG }, []);
  const updateConfig = useCallback((boardId: string, partial: Partial<BoardConfig>) => {
    setConfigs(prev => {
      const updated = { ...(prev[boardId] || { ...DEFAULT_CONFIG }), ...partial };
      // Debounced sync to backend (config updates happen on every keystroke)
      syncConfigToBackend(boardId, updated);
      return { ...prev, [boardId]: updated };
    });
  }, [syncConfigToBackend]);

  // ── Alarms ───────────────────────────────────────────────────────────
  // Real, derived conditions — a board reported offline (SRS UI-F-09 window
  // already expired) or the CAN bus link itself dropped. No fabricated data:
  // this is exactly the same `boards`/`connected` state Dashboard/Board
  // Control already render from.
  const [alarmSince, setAlarmSince] = useState<Record<string, number>>({});
  const [acknowledged, setAcknowledged] = useState<Set<string>>(new Set());

  useEffect(() => {
    const ids = new Set<string>();
    if (!connected) ids.add("bus-disconnected");
    for (const b of boards) if (b.status === "offline" && b.id !== DEMO_BOARD_ID) ids.add(`offline:${b.id}`);

    setAlarmSince(prev => {
      let changed = false;
      const next = { ...prev };
      for (const id of ids) {
        if (id in next) continue;
        // For "offline:<boardId>" alarms, use the exact instant computed from
        // the board's own last_heartbeat (see offlineSinceRef above) so the
        // alarm is timestamped to when the data actually went stale, not to
        // whatever moment this effect happened to run.
        const boardId = id.startsWith("offline:") ? id.slice("offline:".length) : null;
        next[id] = (boardId && offlineSinceRef.current[boardId]) || Date.now();
        changed = true;
      }
      for (const id of Object.keys(next)) if (!ids.has(id)) { delete next[id]; changed = true; }
      return changed ? next : prev;
    });
    setAcknowledged(prev => {
      let changed = false;
      const next = new Set(prev);
      for (const id of next) if (!ids.has(id)) { next.delete(id); changed = true; }
      return changed ? next : prev;
    });
  }, [boards, connected]);

  const alarms = useMemo<AlarmEntry[]>(() => {
    const list: AlarmEntry[] = [];
    if (!connected) {
      list.push({ id: "bus-disconnected", severity: "warning", message: "CAN bus not connected", since: alarmSince["bus-disconnected"] ?? Date.now() });
    }
    for (const b of boards) {
      if (b.status === "offline" && b.id !== DEMO_BOARD_ID) {
        const id = `offline:${b.id}`;
        list.push({ id, severity: "critical", message: `${b.id} is offline`, since: alarmSince[id] ?? Date.now() });
      }
    }
    return list.sort((a, b) => b.since - a.since);
  }, [boards, connected, alarmSince]);

  const acknowledgeAlarm = useCallback((id: string) => {
    setAcknowledged(prev => new Set(prev).add(id));
  }, []);

  return (
    <BoardContext.Provider value={{
      boards, selectedBoardId, selectBoard, toggleOutput, writeOutputs, refreshBoards,
      connected, isDemo, logs, clearLogs, getConfig, updateConfig,
      addTimerPreset, removeTimerPreset, runAutoTimer, stopAutoTimer, runningTimers,
      addInputRule, removeInputRule, toggleInputRule,
      alarms, acknowledgedAlarmIds: Array.from(acknowledged), acknowledgeAlarm,
    }}>
      {children}
    </BoardContext.Provider>
  );
}

export function useBoards() {
  const ctx = useContext(BoardContext);
  if (!ctx) throw new Error("useBoards must be used within BoardProvider");
  return ctx;
}
