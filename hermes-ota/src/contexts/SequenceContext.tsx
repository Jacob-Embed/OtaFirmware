import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from "react";
import { useTcpStream } from "@/hooks/useTcpStream";

/**
 * Sequence Control state — lives in its own always-mounted provider, not
 * local state on SequenceControl.tsx. Two reasons, both bugs this fixes:
 *
 * 1. A route change unmounts the page, which used to wipe `boards`/`events`
 *    entirely — the exact same class of bug OtaPushContext.tsx fixed for
 *    the CAN OTA page (see that file's docstring).
 * 2. Worse here specifically: TcpContext's `feed` is a single GLOBAL ring
 *    buffer capped at the last 100 frames across every subsystem (OTA,
 *    timing, MQTT heartbeats, everything). While this page isn't mounted to
 *    drain it, unrelated traffic can evict a sequence EVENT frame from that
 *    buffer before anything ever decodes it — so those events were being
 *    lost for good, not just hidden. Draining `feed` continuously from an
 *    always-mounted provider means every frame gets decoded into permanent
 *    local state (`events`, `boards`) the moment it arrives, regardless of
 *    which page the operator currently has open.
 *
 * Wire-protocol (SRS §9.2), same as the page previously documented:
 *   TX  CAN ID 0x200+N : seq register write/read-request
 *       data[0]=channel(0..3) data[1]=register data[2]=command
 *       data[3]=val_hi      data[4]=val_lo    data[5..7]=0
 *   RX  CAN ID 0x180+N : seq events / read responses (same 8-byte layout)
 */

const CAN_TX_BASE = 0x200; // 0x200+N — host → board (seq commands)
const CAN_RX_BASE = 0x180; // 0x180+N — board → host (seq events / responses)
const CAN_RX_MAX = 0x1e4; // 0x180+100
const INPUT_RX_BASE = 0x280; // 0x280+N — input status heartbeat from board
const INPUT_RX_MAX = 0x2e4; // 0x280+100

// Per SRS UI-F-09: a board is online if 0x280+N seen within this window.
const ONLINE_WINDOW_MS = 800;

const CMD_WRITE = 0x01;
const CMD_READ_REQUEST = 0x02;
const CMD_READ_RESPONSE = 0x03;
const CMD_EVENT = 0x04;

const REG_SEQ_CMD = 0x01;
const REG_FLAG = 0x02;
const REG_ERROR = 0x09;

// Registers 3-8 are the Timing Configuration values (same 0x180+N band,
// same 8-byte layout) — named here too so any READ_RESPONSE for them that
// arrives while this page is mounted (e.g. Timing Config's Read/Write All)
// shows up in the Sequence event log with its real name and value instead
// of a bare "R3=400".
const TIMING_REG_NAMES: Record<number, string> = {
  3: "cutter_delay",
  4: "tailend_delay",
  5: "threading_on",
  6: "suction_off",
  7: "yb_delay",
  8: "ack_delay",
};
const TIMING_REG_IDS = Object.keys(TIMING_REG_NAMES).map(Number);
const TIMING_READ_GAP_MS = 5; // matches Timing Config's own READ_GAP_MS

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J9" },
  { id: 3, label: "J10" },
];

export function channelLabelOf(ch: number): string {
  return CHANNELS.find((c) => c.id === ch)?.label ?? `ch${ch}`;
}

export interface SeqEvent {
  ts: string;
  nodeId: number;
  channel: number;
  channelLabel: string;
  register: number;
  command: number;
  value: number;
  description: string;
  // Full seq_cmd/flag/error snapshot as of THIS event, not just the one
  // register that changed — the log used to show e.g. only "FLAG=1" with no
  // way to tell what SEQ_CMD/ERROR were at that same moment.
  seqCmd: number;
  flag: number;
  error: number;
  // "tx" = logged locally the instant the operator issued Start/Stop/Clear —
  // otherwise the log stayed empty until the board eventually echoed
  // something back, so clicking Start gave no feedback that anything
  // happened. "rx" = decoded from an actual frame off the bus.
  source: "tx" | "rx";
}

export interface ChannelState {
  state: string; // plain-English label (IDLE / RUNNING / YB ON / Mid-Abort / ...)
  seqCmd: number; // raw register 1 — 0=stopped, 1=running (live, not just derived)
  flag: number; // raw register 2 — plain ON/OFF toggle, not a fault code: 0=YB OFF, 1=YB ON. 2=abort is the only real fault.
  error: number; // raw register 9 — 0=none, 1=re-trigger error (previously discarded entirely)
  running: boolean;
  startedAt: number | null;
  lastUpdate: number;
}

export interface BoardState {
  nodeId: number;
  channels: Map<number, ChannelState>;
}

export const blankChannel = (): ChannelState => ({
  state: "IDLE",
  seqCmd: 0,
  flag: 0,
  error: 0,
  running: false,
  startedAt: null,
  lastUpdate: Date.now(),
});

function buildSeqFrame(nodeId: number, channel: number, valueLow: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xff, REG_SEQ_CMD, CMD_WRITE, 0x00, valueLow & 0xff, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

// Direct write to an arbitrary register — used by clearFault() to reset
// flag/error to 0. Unlike buildSeqFrame (register 1 / seq_cmd only, for
// Start/Stop), this is new: the original protocol usage here never wrote
// anything but seq_cmd. Confirmed working by re-reading the register right
// after (see readRegisters in SequenceControl.tsx's onClearFault) rather
// than assumed to succeed just because the frame was sent.
function buildRegWriteFrame(nodeId: number, channel: number, reg: number, value: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xff, reg & 0xff, CMD_WRITE, (value >> 8) & 0xff, value & 0xff, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

function buildReadFrame(nodeId: number, channel: number, reg: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xff, reg & 0xff, CMD_READ_REQUEST, 0x00, 0x00, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

function regNameOf(reg: number): string {
  if (reg === REG_SEQ_CMD) return "SEQ_CMD";
  if (reg === REG_FLAG) return "FLAG";
  if (reg === REG_ERROR) return "ERROR";
  return TIMING_REG_NAMES[reg] ?? `R${reg}`;
}

// Always leads with the raw register + value that actually arrived — the
// friendly label (when one applies) is appended, not a replacement, so the
// log never hides which register changed and what it changed to.
function describeEvent(reg: number, value: number): string {
  const prefix = `${regNameOf(reg)}=${value}`;
  let label: string | null = null;
  if (reg === REG_SEQ_CMD && value === 0) label = "Sequence Complete";
  else if (reg === REG_SEQ_CMD && value === 1) label = "Sequence Started";
  // FLAG is a plain ON/OFF toggle, not a fault code — 1=YB ON, 0=YB OFF.
  // 2 (Mid-Abort) is the only value that's an actual fault condition.
  else if (reg === REG_FLAG && value === 1) label = "YB ON";
  else if (reg === REG_FLAG && value === 0) label = "YB OFF";
  else if (reg === REG_FLAG && value === 2) label = "Mid-Abort";
  else if (reg === REG_ERROR && value === 1) label = "Re-trigger Error";
  return label ? `${prefix} — ${label}` : prefix;
}

function applyRegToTriplet(
  t: { seqCmd: number; flag: number; error: number },
  reg: number,
  value: number,
): void {
  if (reg === REG_SEQ_CMD) t.seqCmd = value;
  else if (reg === REG_FLAG) t.flag = value;
  else if (reg === REG_ERROR) t.error = value;
}

// Mutates a ChannelState in place per an incoming seq_cmd/flag/error update.
// Shared by the RX effect (real confirmed values) and the TX-side optimistic
// updates in sendStart/sendStop/clearFault — Start/Stop used to only update
// the event log immediately, leaving the live SEQ_CMD/FLAG/ERROR readout
// boxes frozen at their pre-run values for as long as the board took to
// actually confirm (which can be the whole run, if it defers reads while
// busy the same way it defers timing writes per SRS C-06).
function applySeqRegUpdate(cs: ChannelState, reg: number, value: number): void {
  cs.lastUpdate = Date.now();
  if (reg === REG_SEQ_CMD) {
    cs.seqCmd = value;
    if (value === 0) {
      cs.running = false;
      cs.state = cs.flag === 0 ? "IDLE" : cs.state; // preserve YB ON / Mid-Abort until it clears
      cs.startedAt = null;
    } else if (value === 1) {
      cs.running = true;
      cs.flag = 0;
      cs.state = "RUNNING";
      cs.startedAt = Date.now();
    }
  } else if (reg === REG_FLAG) {
    cs.flag = value;
    // FLAG is a plain ON/OFF toggle, not a fault — only 2 (Mid-Abort) is an
    // actual fault condition.
    if (value === 1) cs.state = "YB ON";
    else if (value === 2) cs.state = "Mid-Abort";
    else if (value === 0 && !cs.running) cs.state = "IDLE";
  } else if (reg === REG_ERROR) {
    cs.error = value;
  }
}

interface SequenceContextValue {
  fleetIds: number[];
  discoveredIds: Set<number>;
  onlineIds: Set<number>;
  manualIds: Set<number>;
  fleetText: string;
  setFleetText: (t: string) => void;
  boards: Map<number, BoardState>;
  events: SeqEvent[];
  getChannelState: (nodeId: number, channel: number) => ChannelState;
  sendStart: (nodeId: number, channel: number) => Promise<void>;
  sendStop: (nodeId: number, channel: number) => Promise<void>;
  readRegisters: (nodeId: number, channel: number) => Promise<void>;
  clearFault: (nodeId: number, channel: number) => Promise<void>;
  clearEvents: () => void;
}

const SequenceContext = createContext<SequenceContextValue | null>(null);

export function SequenceProvider({ children }: { children: ReactNode }) {
  const { feed, sendMessage } = useTcpStream();

  const [fleetText, setFleetText] = useState("");
  const manualIds = useMemo(() => {
    const set = new Set<number>();
    for (const raw of fleetText.split(/[\s,]+/)) {
      const n = parseInt(raw, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 100) set.add(n);
    }
    return set;
  }, [fleetText]);

  const [boards, setBoards] = useState<Map<number, BoardState>>(new Map());
  const [events, setEvents] = useState<SeqEvent[]>([]);
  const lastProcessedTsRef = useRef(0);
  // Mirrors `boards` so the RX effect (keyed only on [feed]) can read the
  // latest known seq_cmd/flag/error to seed each event's snapshot without a
  // stale closure over `boards` itself.
  const boardsRef = useRef(boards);
  useEffect(() => { boardsRef.current = boards; }, [boards]);
  // Stamped whenever ANY register (SEQ_CMD/FLAG/ERROR or the R3-R8 timing
  // regs) gets an actual RX response for a given node/channel/reg — lets
  // sendStart's timing-register pull retry only whichever registers stayed
  // silent, the same no-ack-on-CAN-reads issue already fixed for Timing
  // Config's Read All.
  const lastRegResponseTsRef = useRef<Map<string, number>>(new Map());
  const regRespKey = (nid: number, ch: number, reg: number) => `${nid}/${ch}/${reg}`;
  // Last confirmed value per (node/channel/reg) — the continuous poll in
  // SequenceControl.tsx re-requests SEQ_CMD/FLAG/ERROR every 2s, and without
  // this the log would grow a new "ERROR=0 — Error Cleared" (etc.) line on
  // every single poll tick even when nothing changed. Only log an event when
  // the value actually differs from what was last confirmed.
  const lastRegValueRef = useRef<Map<string, number>>(new Map());

  const [discoveredIds, setDiscoveredIds] = useState<Set<number>>(new Set());
  const [lastSeenByNode, setLastSeenByNode] = useState<Map<number, number>>(new Map());

  const fleetIds = useMemo(() => {
    const set = new Set<number>(discoveredIds);
    for (const n of manualIds) set.add(n);
    return [...set].sort((a, b) => a - b);
  }, [discoveredIds, manualIds]);

  const [, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, []);

  const onlineIds = useMemo(() => {
    const now = Date.now();
    const set = new Set<number>();
    for (const [nid, ts] of lastSeenByNode) {
      if (now - ts <= ONLINE_WINDOW_MS) set.add(nid);
    }
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSeenByNode]);

  useEffect(() => {
    if (feed.length === 0) return;

    const newEvents: SeqEvent[] = [];
    const stateUpdates: { nid: number; ch: number; reg: number; value: number }[] = [];
    const seenNodes: Map<number, number> = new Map();
    let maxTs = lastProcessedTsRef.current;
    // Per (node/channel) running seq_cmd/flag/error snapshot, seeded from the
    // last known state and updated in wire order as this batch of frames is
    // processed, so each event carries what all three registers were at that
    // instant — not just the one that happened to change.
    const liveTriplets = new Map<string, { seqCmd: number; flag: number; error: number }>();
    const tripletFor = (nid: number, ch: number) => {
      const k = `${nid}/${ch}`;
      let t = liveTriplets.get(k);
      if (!t) {
        const existing = boardsRef.current.get(nid)?.channels.get(ch);
        t = { seqCmd: existing?.seqCmd ?? 0, flag: existing?.flag ?? 0, error: existing?.error ?? 0 };
        liveTriplets.set(k, t);
      }
      return t;
    };

    for (const f of feed) {
      if (f.type !== "rx") continue;
      const frameTs = new Date(f.timestamp).getTime() || 0;
      if (frameTs <= lastProcessedTsRef.current) continue;
      if (frameTs > maxTs) maxTs = frameTs;

      let text = f.message;
      if (f.raw) {
        const bytes: number[] = [];
        for (let k = 0; k < f.raw.length; k += 2) bytes.push(parseInt(f.raw.slice(k, k + 2), 16));
        text = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
      }

      for (const line of text.split(/[\r\n]+/).filter((l) => l.trim())) {
        const h = line.indexOf("#");
        if (h === -1) continue;
        const idStr = line.slice(0, h).trim();
        const dataStr = line.slice(h + 1).trim();
        const canId = parseInt(idStr, 16);
        if (Number.isNaN(canId)) continue;

        let discoveredNode: number | null = null;
        if (canId >= CAN_RX_BASE + 1 && canId <= CAN_RX_MAX) {
          discoveredNode = canId - CAN_RX_BASE;
        } else if (canId >= INPUT_RX_BASE + 1 && canId <= INPUT_RX_MAX) {
          discoveredNode = canId - INPUT_RX_BASE;
        }
        if (discoveredNode !== null) {
          const tsMs = new Date(f.timestamp).getTime() || Date.now();
          const prev = seenNodes.get(discoveredNode);
          if (prev === undefined || tsMs > prev) seenNodes.set(discoveredNode, tsMs);
        }

        if (canId < CAN_RX_BASE + 1 || canId > CAN_RX_MAX) continue;

        const nodeId = canId - CAN_RX_BASE;
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) {
          dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        }
        if (dataBytes.length < 5) continue;

        const ch = dataBytes[0];
        const reg = dataBytes[1];
        const cmd = dataBytes[2];
        const val = (dataBytes[3] << 8) | dataBytes[4];

        if (cmd !== CMD_EVENT && cmd !== CMD_READ_RESPONSE) continue;

        const key = regRespKey(nodeId, ch, reg);
        lastRegResponseTsRef.current.set(key, Date.now());

        const triplet = tripletFor(nodeId, ch);
        applyRegToTriplet(triplet, reg, val);

        // EVENT frames are always a genuine board-pushed transition — log
        // them. READ_RESPONSE frames also arrive from the 2s background
        // poll (SequenceControl.tsx) though, so only log those when the
        // value actually differs from what was last confirmed — otherwise
        // an unchanged register floods the log with a fresh line every tick.
        const prevVal = lastRegValueRef.current.get(key);
        const isRedundantPoll = cmd === CMD_READ_RESPONSE && prevVal === val;
        lastRegValueRef.current.set(key, val);

        if (!isRedundantPoll) {
          newEvents.push({
            ts: f.timestamp,
            nodeId,
            channel: ch,
            channelLabel: channelLabelOf(ch),
            register: reg,
            command: cmd,
            value: val,
            description: describeEvent(reg, val),
            seqCmd: triplet.seqCmd,
            flag: triplet.flag,
            error: triplet.error,
            source: "rx",
          });
        }

        // Both EVENT (proactive push) and READ_RESPONSE (answer to
        // readRegisters()) update live state — the whole point of tracking
        // raw seq_cmd/flag/error continuously instead of only reacting to
        // EVENT frames is that a freshly-opened page can request current
        // values immediately instead of waiting for the next state change.
        stateUpdates.push({ nid: nodeId, ch, reg, value: val });
      }
    }
    lastProcessedTsRef.current = maxTs;

    if (seenNodes.size > 0) {
      setDiscoveredIds((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const nid of seenNodes.keys()) {
          if (!next.has(nid)) { next.add(nid); changed = true; }
        }
        return changed ? next : prev;
      });
      setLastSeenByNode((prev) => {
        const next = new Map(prev);
        for (const [nid, ts] of seenNodes) {
          const prevTs = next.get(nid);
          if (prevTs === undefined || ts > prevTs) next.set(nid, ts);
        }
        return next;
      });
    }

    if (newEvents.length === 0 && stateUpdates.length === 0) return;

    if (newEvents.length > 0) {
      setEvents((prev) => [...newEvents.reverse(), ...prev].slice(0, 200));
    }

    if (stateUpdates.length > 0) {
      setBoards((prev) => {
        const next = new Map(prev);
        for (const upd of stateUpdates) {
          const board: BoardState = next.get(upd.nid) ?? { nodeId: upd.nid, channels: new Map() };
          const channels = new Map(board.channels);
          const cs: ChannelState = { ...(channels.get(upd.ch) ?? blankChannel()) };
          applySeqRegUpdate(cs, upd.reg, upd.value);
          channels.set(upd.ch, cs);
          next.set(upd.nid, { ...board, channels });
        }
        return next;
      });
    }
  }, [feed]);

  // Logs a TX event the instant the operator issues a command — Start/Stop
  // used to be silent until the board eventually echoed something back on
  // its own schedule, so the log looked empty right when the operator hit
  // Start. Snapshot the seq_cmd/flag/error triplet the same way RX events
  // do, applying this command's effect so the log line is self-consistent.
  const pushLocalEvent = useCallback(
    (nodeId: number, channel: number, reg: number, value: number, description: string) => {
      const existing = boardsRef.current.get(nodeId)?.channels.get(channel);
      const triplet = { seqCmd: existing?.seqCmd ?? 0, flag: existing?.flag ?? 0, error: existing?.error ?? 0 };
      applyRegToTriplet(triplet, reg, value);
      setEvents((prev) => [
        {
          ts: new Date().toISOString(),
          nodeId,
          channel,
          channelLabel: channelLabelOf(channel),
          register: reg,
          command: CMD_WRITE,
          value,
          description,
          seqCmd: triplet.seqCmd,
          flag: triplet.flag,
          error: triplet.error,
          source: "tx" as const,
        },
        ...prev,
      ].slice(0, 200));
    },
    [],
  );

  // Optimistically applies a seq_cmd/flag/error change to `boards` the
  // instant a command is sent, mirroring pushLocalEvent's optimistic log
  // entry — otherwise the live SEQ_CMD/FLAG/ERROR readout boxes stay frozen
  // at their pre-command values for as long as the board takes to actually
  // confirm, which can be the entire run if it defers responding to reads
  // while busy (same as it defers timing writes, per SRS C-06). A later real
  // RX confirmation (EVENT or poll response) always overwrites this.
  const optimisticallyUpdateChannel = useCallback((nodeId: number, channel: number, reg: number, value: number) => {
    setBoards((prev) => {
      const next = new Map(prev);
      const board: BoardState = next.get(nodeId) ?? { nodeId, channels: new Map() };
      const channels = new Map(board.channels);
      const cs: ChannelState = { ...(channels.get(channel) ?? blankChannel()) };
      applySeqRegUpdate(cs, reg, value);
      channels.set(channel, cs);
      next.set(nodeId, { ...board, channels });
      return next;
    });
  }, []);

  // Requests the 6 timing registers and retries only whichever ones stayed
  // silent — a single pass drops responses often enough (CAN reads have no
  // ack) that only 4 of 6 would show up in the log after Start.
  const TIMING_READ_RETRY_ATTEMPTS = 3;
  const TIMING_READ_CONFIRM_WAIT_MS = 400;
  const pullTimingRegsWithRetry = useCallback(async (nodeId: number, channel: number) => {
    const pending = new Set(TIMING_REG_IDS);
    for (let attempt = 1; attempt <= TIMING_READ_RETRY_ATTEMPTS && pending.size > 0; attempt++) {
      const startTs = Date.now();
      for (const reg of pending) {
        await sendMessage(buildReadFrame(nodeId, channel, reg));
        await sleep(TIMING_READ_GAP_MS);
      }
      await sleep(TIMING_READ_CONFIRM_WAIT_MS);
      for (const reg of [...pending]) {
        const ts = lastRegResponseTsRef.current.get(regRespKey(nodeId, channel, reg));
        if (ts && ts >= startTs) pending.delete(reg);
      }
    }
  }, [sendMessage]);

  const sendStart = useCallback(async (nodeId: number, channel: number) => {
    await sendMessage(buildSeqFrame(nodeId, channel, 1));
    pushLocalEvent(nodeId, channel, REG_SEQ_CMD, 1, `${regNameOf(REG_SEQ_CMD)}=1 — Start sent`);
    optimisticallyUpdateChannel(nodeId, channel, REG_SEQ_CMD, 1);
    // Pull this run's timing config (cutter/tailend/threading/suction/yb/ack)
    // right away so the operator sees what values are actually in effect for
    // this start, in the same log, without a separate trip to Timing Config.
    await pullTimingRegsWithRetry(nodeId, channel);
  }, [sendMessage, pushLocalEvent, optimisticallyUpdateChannel, pullTimingRegsWithRetry]);

  const sendStop = useCallback(async (nodeId: number, channel: number) => {
    await sendMessage(buildSeqFrame(nodeId, channel, 0));
    pushLocalEvent(nodeId, channel, REG_SEQ_CMD, 0, `${regNameOf(REG_SEQ_CMD)}=0 — Stop sent`);
    optimisticallyUpdateChannel(nodeId, channel, REG_SEQ_CMD, 0);
  }, [sendMessage, pushLocalEvent, optimisticallyUpdateChannel]);

  // Request current seq_cmd/flag/error immediately (rather than waiting for
  // the next EVENT push) — e.g. right after selecting a board, so the live
  // register readout isn't blank/stale until something happens to change.
  const readRegisters = useCallback(async (nodeId: number, channel: number) => {
    await sendMessage(buildReadFrame(nodeId, channel, REG_SEQ_CMD));
    await sendMessage(buildReadFrame(nodeId, channel, REG_FLAG));
    await sendMessage(buildReadFrame(nodeId, channel, REG_ERROR));
  }, [sendMessage]);

  // Directly writes seq_cmd=0, flag=0 and error=0 to the board, attempting
  // to reset the fault latch there (not just hide it locally) — see
  // buildRegWriteFrame's comment: this is unverified against real firmware
  // since the original protocol usage never wrote these registers directly,
  // only seq_cmd. Clears all three registers, not just FLAG/ERROR, per
  // operator request that Clear zero out everything at once. Note this is
  // the same write Stop sends, so pressing Clear while a sequence is
  // actively RUNNING (flag can legitimately be 1 = "YB ON" mid-run now,
  // enabling this button) will also stop that run. The readout boxes update
  // optimistically immediately (onClearFault in SequenceControl.tsx also
  // re-reads afterward, which will correct this if the board disagrees).
  const clearFault = useCallback(async (nodeId: number, channel: number) => {
    await sendMessage(buildSeqFrame(nodeId, channel, 0));
    await sendMessage(buildRegWriteFrame(nodeId, channel, REG_FLAG, 0));
    await sendMessage(buildRegWriteFrame(nodeId, channel, REG_ERROR, 0));
    setEvents((prev) => [
      {
        ts: new Date().toISOString(),
        nodeId,
        channel,
        channelLabel: channelLabelOf(channel),
        register: REG_FLAG,
        command: CMD_WRITE,
        value: 0,
        description: "Clear sent — SEQ_CMD=0, FLAG=0, ERROR=0 requested",
        seqCmd: 0,
        flag: 0,
        error: 0,
        source: "tx" as const,
      },
      ...prev,
    ].slice(0, 200));
    optimisticallyUpdateChannel(nodeId, channel, REG_SEQ_CMD, 0);
    optimisticallyUpdateChannel(nodeId, channel, REG_FLAG, 0);
    optimisticallyUpdateChannel(nodeId, channel, REG_ERROR, 0);
  }, [sendMessage, optimisticallyUpdateChannel]);

  // UI-only: clears the displayed event history (Live Event Feed / Recent
  // Events lists). Distinct from clearFault — this never touches the board,
  // it just empties the local log the same way clearLogs does in
  // BoardContext for the Board Logs page.
  const clearEvents = useCallback(() => { setEvents([]); }, []);

  const getChannelState = useCallback(
    (nodeId: number, channel: number): ChannelState =>
      boards.get(nodeId)?.channels.get(channel) ?? blankChannel(),
    [boards],
  );

  const value = useMemo<SequenceContextValue>(
    () => ({
      fleetIds, discoveredIds, onlineIds, manualIds, fleetText, setFleetText,
      boards, events, getChannelState, sendStart, sendStop, readRegisters, clearFault, clearEvents,
    }),
    [fleetIds, discoveredIds, onlineIds, manualIds, fleetText, boards, events, getChannelState, sendStart, sendStop, readRegisters, clearFault, clearEvents],
  );

  return <SequenceContext.Provider value={value}>{children}</SequenceContext.Provider>;
}

export function useSequence() {
  const ctx = useContext(SequenceContext);
  if (!ctx) throw new Error("useSequence must be used inside SequenceProvider");
  return ctx;
}
