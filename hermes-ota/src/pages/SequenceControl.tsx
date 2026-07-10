import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Cpu,
  ListChecks,
  Play,
  Square,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { useTcpStream } from "@/hooks/useTcpStream";
import { formatEndpoint } from "@/contexts/TcpContext";

/**
 * Sequence Control Screen
 *
 * Implements the Hercules sequence control per SRS ESS-ENG-SRS-003 §6.4 / §7.3.
 *
 *   Fleet Command panel  : channel select (J11/J12/J5/J7/All),
 *                          scope (All / Online / Running / Selected NodeIDs),
 *                          Start All / Stop All with confirmation,
 *                          live event feed (last 200 events across all boards).
 *
 *   Individual Board     : board selector (from NodeID list), channel select,
 *                          state + DI indicators, Start / Stop with red abort
 *                          confirmation when an active sequence is running,
 *                          progress bar, per-board event history.
 *
 * Wire-protocol (SRS §9.2):
 *   TX  CAN ID 0x200+N : seq register write
 *       data[0]=channel(0..3) data[1]=register data[2]=command
 *       data[3]=val_hi      data[4]=val_lo    data[5..7]=0
 *   RX  CAN ID 0x180+N : seq events / read responses (same 8-byte layout)
 *
 *   UI-F-14 Start: data = [ch][0x01][0x01][0x00][0x01][0x00][0x00][0x00]
 *   UI-F-15 Abort: data = [ch][0x01][0x01][0x00][0x00][0x00][0x00][0x00]
 *
 * EVENT frames carry command = 0x04 with register/value indicating what
 * happened — we translate those into plain-English state labels per §6.3.
 */

// ────────────────────────────────────────────────────────────────────────────
// Protocol constants — match SRS §9
// ────────────────────────────────────────────────────────────────────────────

const CAN_TX_BASE     = 0x200; // 0x200+N — host → board (seq commands)
const CAN_RX_BASE     = 0x180; // 0x180+N — board → host (seq events / responses)
const CAN_RX_MAX      = 0x1E4; // 0x180+100
const INPUT_RX_BASE   = 0x280; // 0x280+N — input status heartbeat from board
const INPUT_RX_MAX    = 0x2E4; // 0x280+100

// Per SRS UI-F-09: a board is online if 0x280+N seen within this window.
const ONLINE_WINDOW_MS = 800;

const CMD_WRITE         = 0x01;
const CMD_READ_REQUEST  = 0x02;  // unused here, reserved for Timing screen
const CMD_READ_RESPONSE = 0x03;
const CMD_EVENT         = 0x04;

const REG_SEQ_CMD = 0x01;
const REG_FLAG    = 0x02;
const REG_ERROR   = 0x09;

const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J5"  },
  { id: 3, label: "J7"  },
];

type Scope = "all" | "online" | "running" | "selected";

interface SeqEvent {
  ts: string;
  nodeId: number;
  channel: number;
  channelLabel: string;
  register: number;
  command: number;
  value: number;
  description: string;
}

interface ChannelState {
  state: string;          // plain-English label (IDLE / RUNNING / YB Fault / Mid-Abort / ...)
  flag: number;           // 0=OK, 1=YB, 2=abort
  running: boolean;
  startedAt: number | null;
  lastUpdate: number;
}

interface BoardState {
  nodeId: number;
  channels: Map<number, ChannelState>;
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

const blankChannel = (): ChannelState => ({
  state: "IDLE",
  flag: 0,
  running: false,
  startedAt: null,
  lastUpdate: Date.now(),
});

function buildSeqFrame(nodeId: number, channel: number, valueLow: number): string {
  // CAN ID 0x200+N (3 hex), # separator, 8 hex pairs of data, newline.
  // Bridge format: "ID#DATA\n" — see backend-py/serial_bridge.py ws_to_can().
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xFF, REG_SEQ_CMD, CMD_WRITE, 0x00, valueLow & 0xFF, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

function describeEvent(reg: number, value: number): string {
  if (reg === REG_SEQ_CMD && value === 0) return "Sequence Complete";
  if (reg === REG_SEQ_CMD && value === 1) return "Sequence Started";
  if (reg === REG_FLAG    && value === 1) return "YB Fault";
  if (reg === REG_FLAG    && value === 2) return "Mid-Abort";
  if (reg === REG_ERROR   && value === 1) return "Re-trigger Error";
  return `reg=${reg} value=${value}`;
}

function channelLabelOf(ch: number): string {
  return CHANNELS.find((c) => c.id === ch)?.label ?? `ch${ch}`;
}

// ────────────────────────────────────────────────────────────────────────────
// Page
// ────────────────────────────────────────────────────────────────────────────

export default function SequenceControl() {
  const { feed, status: tcpStatus, activeEndpoint, sendMessage } = useTcpStream();

  const isConnected = useMemo(
    () =>
      !!activeEndpoint &&
      (tcpStatus.includes("Streaming") ||
        tcpStatus.includes("BRIDGE_CONNECTED") ||
        tcpStatus.includes("CONNECTED") ||
        tcpStatus.includes("ACTIVE")),
    [tcpStatus, activeEndpoint],
  );
  const endpointLabel = formatEndpoint(activeEndpoint);

  // ── Fleet (NodeID list) ──────────────────────────────────────────────
  // The fleet is the *union* of:
  //   - boards auto-discovered from incoming 0x180+N / 0x280+N traffic
  //   - any extra IDs the operator typed in (defaults to empty — pure dynamic
  //     mode). Manual entry is a fallback for boards that aren't transmitting
  //     yet (e.g. mid-OTA), so the operator can still target them.
  const [fleetText, setFleetText] = useState("");
  const manualIds = useMemo(() => {
    const set = new Set<number>();
    for (const raw of fleetText.split(/[\s,]+/)) {
      const n = parseInt(raw, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 100) set.add(n);
    }
    return set;
  }, [fleetText]);

  // ── Per-board, per-channel state derived from EVENT frames ──────────
  const [boards, setBoards] = useState<Map<number, BoardState>>(new Map());
  const [events, setEvents] = useState<SeqEvent[]>([]);
  const lastProcessedTsRef = useRef(0);

  // ── Auto-discovery: NodeIDs we've heard ANY frame from on 0x180+N or 0x280+N.
  // Per SRS UI-F-09 a board is ONLINE on first receipt of 0x280+N. We harvest
  // both bands so the fleet list populates the instant a board shows up,
  // without the operator having to type IDs.
  const [discoveredIds, setDiscoveredIds] = useState<Set<number>>(new Set());
  const [lastSeenByNode, setLastSeenByNode] = useState<Map<number, number>>(new Map());

  // 1Hz heartbeat so "Online only" filter re-evaluates as the window slides.
  const [tick, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, []);

  // ── Effective fleet: union of discovered + manual ──────────────────
  const fleetIds = useMemo(() => {
    const set = new Set<number>(discoveredIds);
    for (const n of manualIds) set.add(n);
    return [...set].sort((a, b) => a - b);
  }, [discoveredIds, manualIds]);

  // Per-node online status — board is ONLINE if its last frame was within
  // ONLINE_WINDOW_MS (SRS UI-F-09). `tick` keeps this fresh as time passes.
  const onlineIds = useMemo(() => {
    const now = Date.now();
    const set = new Set<number>();
    for (const [nid, ts] of lastSeenByNode) {
      if (now - ts <= ONLINE_WINDOW_MS) set.add(nid);
    }
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSeenByNode, tick]);

  // ── Fleet Command controls ──────────────────────────────────────────
  const [fleetChannel, setFleetChannel] = useState<number | -1>(-1); // -1 = All
  const [scope, setScope] = useState<Scope>("online");

  // ── Individual Board controls ───────────────────────────────────────
  const [selectedNode, setSelectedNode] = useState<number>(1);
  const [indivChannel, setIndivChannel] = useState<number>(0);

  // Keep selectedNode in sync if the fleet list changes.
  useEffect(() => {
    if (fleetIds.length === 0) return;
    if (!fleetIds.includes(selectedNode)) setSelectedNode(fleetIds[0]);
  }, [fleetIds, selectedNode]);

  // ── Parse incoming RX frames for 0x180+N events ─────────────────────
  //
  // NOTE: TcpContext caps `feed` at 100 entries via `[...prev.slice(-99), rx]`
  // — a FIFO shift, not append-only growth. Tracking "already processed" by
  // array INDEX breaks the instant the buffer fills: index 99 stays "already
  // seen" forever even though the array keeps shifting new frames into that
  // slot, silently freezing discovery/liveness (a board goes "offline" even
  // while still transmitting, once ~100 frames have passed). Track by frame
  // TIMESTAMP instead — a property of the frame's content, unaffected by the
  // array reshuffling underneath it.
  useEffect(() => {
    if (feed.length === 0) return;

    const newEvents: SeqEvent[] = [];
    const stateUpdates: { nid: number; ch: number; reg: number; value: number }[] = [];
    const seenNodes: Map<number, number> = new Map(); // nodeId → ts (ms epoch)
    let maxTs = lastProcessedTsRef.current;

    for (const f of feed) {
      if (f.type !== "rx") continue;
      const frameTs = new Date(f.timestamp).getTime() || 0;
      if (frameTs <= lastProcessedTsRef.current) continue;
      if (frameTs > maxTs) maxTs = frameTs;

      // Decode hex-encoded UTF-8 "CANID#DATA\n" — same shape used everywhere
      // else in the dashboard (see BoardContext RX parser).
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

        // ── Auto-discovery: any frame on 0x180+N (sequencer events/reads) or
        // 0x280+N (input-status heartbeat) means board N exists on the wire.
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

        // Only the 0x180+N band carries the sequencer 8-byte frame layout.
        if (canId < CAN_RX_BASE + 1 || canId > CAN_RX_MAX) continue;

        const nodeId = canId - CAN_RX_BASE;
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) {
          dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        }
        if (dataBytes.length < 5) continue;

        const ch  = dataBytes[0];
        const reg = dataBytes[1];
        const cmd = dataBytes[2];
        const val = (dataBytes[3] << 8) | dataBytes[4];

        // Only treat EVENT (cmd=0x04) and READ_RESPONSE (0x03) frames as
        // state-changing. WRITE echoes are ignored.
        if (cmd !== CMD_EVENT && cmd !== CMD_READ_RESPONSE) continue;

        newEvents.push({
          ts: f.timestamp,
          nodeId,
          channel: ch,
          channelLabel: channelLabelOf(ch),
          register: reg,
          command: cmd,
          value: val,
          description: describeEvent(reg, val),
        });

        if (cmd === CMD_EVENT) {
          stateUpdates.push({ nid: nodeId, ch, reg, value: val });
        }
      }
    }
    lastProcessedTsRef.current = maxTs;

    // ── Commit discovery + last-seen ────────────────────────────────────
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
          cs.lastUpdate = Date.now();
          if (upd.reg === REG_SEQ_CMD) {
            if (upd.value === 0) {
              cs.running = false;
              cs.state   = cs.flag === 0 ? "IDLE" : cs.state; // preserve fault state until cleared
              cs.startedAt = null;
            } else if (upd.value === 1) {
              cs.running = true;
              cs.flag = 0;
              cs.state = "RUNNING";
              cs.startedAt = Date.now();
            }
          } else if (upd.reg === REG_FLAG) {
            cs.flag = upd.value;
            if (upd.value === 1) cs.state = "YB Fault";
            else if (upd.value === 2) cs.state = "Mid-Abort";
            else if (upd.value === 0 && !cs.running) cs.state = "IDLE";
          }
          channels.set(upd.ch, cs);
          next.set(upd.nid, { ...board, channels });
        }
        return next;
      });
    }
  }, [feed]);

  // ── Senders ──────────────────────────────────────────────────────────
  const sendStart = useCallback(async (nodeId: number, channel: number) => {
    await sendMessage(buildSeqFrame(nodeId, channel, 1));
  }, [sendMessage]);

  const sendStop = useCallback(async (nodeId: number, channel: number) => {
    await sendMessage(buildSeqFrame(nodeId, channel, 0));
  }, [sendMessage]);

  // Apply to fleet according to the current scope. Returns the targets touched.
  const collectScopeTargets = useCallback((requireRunning: boolean): { nid: number; ch: number }[] => {
    const out: { nid: number; ch: number }[] = [];
    const channelsToHit = fleetChannel === -1 ? CHANNELS.map((c) => c.id) : [fleetChannel];

    for (const nid of fleetIds) {
      // "Running only" / explicit requireRunning → drop boards with no live channel.
      if (scope === "running" || requireRunning) {
        const b = boards.get(nid);
        const anyRunning = b && [...b.channels.values()].some((c) => c.running);
        if (!anyRunning) continue;
      }
      // "Online only" → must have a frame on 0x280+N within ONLINE_WINDOW_MS
      // (SRS UI-F-09). Manually-entered NodeIDs we've never heard from are
      // dropped from this scope — but still reachable via "Selected".
      if (scope === "online" && !onlineIds.has(nid)) continue;
      // "Selected" → use manualIds verbatim (operator's explicit list).
      if (scope === "selected" && !manualIds.has(nid)) continue;
      for (const ch of channelsToHit) out.push({ nid, ch });
    }
    return out;
  }, [boards, fleetChannel, fleetIds, manualIds, onlineIds, scope]);

  // ── Confirm + Send batched Start All ────────────────────────────────
  const onStartAll = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    const targets = collectScopeTargets(false);
    if (targets.length === 0) { toast.warning("No targets in current scope"); return; }
    const channelDesc = fleetChannel === -1 ? "all channels" : `channel ${channelLabelOf(fleetChannel)}`;
    if (!window.confirm(`Start sequence on ${fleetIds.length} board(s), ${channelDesc}?`)) return;
    const t0 = performance.now();
    for (const { nid, ch } of targets) {
      void sendStart(nid, ch); // fire-and-forget so we hit the 50 ms target (UI-F-16)
    }
    toast.success(`Dispatched ${targets.length} START frames in ${(performance.now() - t0).toFixed(1)} ms`);
  }, [collectScopeTargets, fleetChannel, fleetIds.length, isConnected, sendStart]);

  const onStopAll = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    // UI-F-17: only send to boards/channels with an active sequence.
    const channelsToHit = fleetChannel === -1 ? CHANNELS.map((c) => c.id) : [fleetChannel];
    const targets: { nid: number; ch: number }[] = [];
    for (const nid of fleetIds) {
      const b = boards.get(nid);
      if (!b) continue;
      for (const ch of channelsToHit) {
        const cs = b.channels.get(ch);
        if (cs?.running) targets.push({ nid, ch });
      }
    }
    if (targets.length === 0) { toast.warning("No running sequences to stop"); return; }
    if (!window.confirm(`This will abort ${targets.length} active sequence(s). Confirm?`)) return;
    for (const { nid, ch } of targets) {
      void sendStop(nid, ch);
    }
    toast(`Sent STOP to ${targets.length} channel(s)`);
  }, [boards, fleetChannel, fleetIds, isConnected, sendStop]);

  // ── Individual Start/Stop ───────────────────────────────────────────
  const indivState = boards.get(selectedNode)?.channels.get(indivChannel) ?? blankChannel();

  const onIndivStart = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    await sendStart(selectedNode, indivChannel);
    toast.success(`START → #${selectedNode} ${channelLabelOf(indivChannel)}`);
  }, [indivChannel, isConnected, selectedNode, sendStart]);

  const onIndivStop = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    // UI-F-20: red confirm if active sequence on this board-channel.
    if (indivState.running) {
      if (!window.confirm(`Abort active sequence on board #${selectedNode} / ${channelLabelOf(indivChannel)}? All outputs will turn OFF.`)) return;
    }
    await sendStop(selectedNode, indivChannel);
    toast(`STOP → #${selectedNode} ${channelLabelOf(indivChannel)}`);
  }, [indivChannel, indivState.running, isConnected, selectedNode, sendStop]);

  // ── Derived ──────────────────────────────────────────────────────────
  const runningCount = useMemo(() => {
    let n = 0;
    for (const b of boards.values())
      for (const c of b.channels.values())
        if (c.running) n += 1;
    return n;
  }, [boards]);

  const indivEvents = useMemo(
    () => events.filter((e) => e.nodeId === selectedNode).slice(0, 50),
    [events, selectedNode],
  );

  const elapsedMs = indivState.startedAt ? Date.now() - indivState.startedAt : 0;

  // ────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Sequence Control</h1>
          <p className="text-muted-foreground text-sm">
            Per SRS §6.4 — Fleet command and individual board sequence triggering.
          </p>
        </div>
        <Badge
          variant="outline"
          className={`text-[10px] font-mono ${
            isConnected
              ? "border-success/30 text-success bg-success/5"
              : "border-destructive/30 text-destructive bg-destructive/5"
          }`}
        >
          {isConnected ? <Wifi className="mr-1 h-3 w-3" /> : <WifiOff className="mr-1 h-3 w-3" />}
          {isConnected ? endpointLabel || "CAN connected" : "Disconnected"}
        </Badge>
      </div>

      {/* NodeID list — dynamically discovered from the bus, plus manual fallback */}
      <Card className="glass-card">
        <CardContent className="p-3 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[240px]">
            <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">
              Additional NodeIDs (optional — fleet auto-populates from bus traffic)
            </Label>
            <Input
              value={fleetText}
              onChange={(e) => setFleetText(e.target.value)}
              placeholder="empty — leave blank unless you need to target a silent board"
              className="h-8 text-xs font-mono"
            />
          </div>
          <Badge variant="outline" className="text-[10px] font-mono">
            Discovered: {discoveredIds.size}
          </Badge>
          <Badge variant="outline" className={`text-[10px] font-mono ${
            onlineIds.size > 0 ? "text-emerald-400 border-emerald-400/40" : "text-muted-foreground"
          }`}>
            Online: {onlineIds.size}/{fleetIds.length}
          </Badge>
          <Badge variant="outline" className="text-[10px] font-mono text-blue-400 border-blue-400/40">
            Running: {runningCount}
          </Badge>
          {fleetIds.length > 0 && (
            <div className="basis-full text-[10px] font-mono text-muted-foreground">
              Fleet: {fleetIds.map((nid) => {
                const online = onlineIds.has(nid);
                const manual = manualIds.has(nid) && !discoveredIds.has(nid);
                return (
                  <span
                    key={nid}
                    className={`mr-2 ${
                      online ? "text-emerald-400" : manual ? "text-amber-400" : "text-muted-foreground/70"
                    }`}
                    title={
                      online ? "online — heard within window"
                      : manual ? "manual entry — never seen on bus"
                      : "discovered — seen but stale"
                    }
                  >
                    #{nid}{online ? "●" : manual ? "?" : "○"}
                  </span>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Two-panel layout */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ── Fleet Command Panel ─────────────────────────────────── */}
        <Card className="glass-card">
          <CardHeader className="py-2 px-4 border-b border-border/20">
            <CardTitle className="text-sm flex items-center gap-2">
              <ListChecks className="h-4 w-4 text-blue-400" /> Fleet Command
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">Channel</Label>
                <Select
                  value={String(fleetChannel)}
                  onValueChange={(v) => setFleetChannel(Number(v))}
                >
                  <SelectTrigger className="h-7 text-[11px] font-mono"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="-1">All channels</SelectItem>
                    {CHANNELS.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>{c.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">Scope</Label>
                <Select value={scope} onValueChange={(v) => setScope(v as Scope)}>
                  <SelectTrigger className="h-7 text-[11px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All boards</SelectItem>
                    <SelectItem value="online">Online only</SelectItem>
                    <SelectItem value="running">Running only</SelectItem>
                    <SelectItem value="selected">Selected NodeIDs</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs bg-emerald-600 hover:bg-emerald-500"
                onClick={onStartAll}
                disabled={!isConnected || fleetIds.length === 0}
              >
                <Play className="mr-1 h-3 w-3" /> Start All
              </Button>
              <Button
                size="sm"
                variant="destructive"
                className="h-7 text-xs"
                onClick={onStopAll}
                disabled={!isConnected || runningCount === 0}
              >
                <Square className="mr-1 h-3 w-3" /> Stop All
              </Button>
              <Badge variant="outline" className="text-[10px] font-mono ml-auto self-center">
                {runningCount} running
              </Badge>
            </div>

            <div className="border-t border-border/20 pt-2">
              <div className="flex items-center justify-between mb-1">
                <Label className="text-[10px] uppercase font-bold text-muted-foreground">Last 200 events</Label>
                <Badge variant="outline" className="text-[9px]">{events.length}</Badge>
              </div>
              <div className="font-mono text-[10px] max-h-72 overflow-y-auto space-y-0.5 scrollbar-thin">
                {events.length === 0 ? (
                  <div className="italic text-muted-foreground/60 py-4 text-center">
                    Waiting for EVENT frames on 0x180+N…
                  </div>
                ) : (
                  events.map((e, i) => (
                    <div key={i} className="flex gap-2 border-b border-border/5 pb-0.5">
                      <span className="text-muted-foreground/50 text-[9px] shrink-0">
                        {new Date(e.ts).toLocaleTimeString([], { hour12: false })}
                      </span>
                      <span className="text-blue-400 shrink-0">#{e.nodeId}</span>
                      <span className="text-muted-foreground shrink-0">{e.channelLabel}</span>
                      <span className={`break-all leading-snug ${
                        e.description.includes("Fault") ? "text-amber-400"
                        : e.description.includes("Abort") ? "text-red-400"
                        : e.description.includes("Complete") ? "text-emerald-400"
                        : "text-foreground"
                      }`}>
                        {e.description}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Individual Board Control Panel ──────────────────────── */}
        <Card className="glass-card">
          <CardHeader className="py-2 px-4 border-b border-border/20">
            <CardTitle className="text-sm flex items-center gap-2">
              <Cpu className="h-4 w-4 text-emerald-400" /> Individual Board
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">Board (NodeID)</Label>
                <Select
                  value={String(selectedNode)}
                  onValueChange={(v) => setSelectedNode(Number(v))}
                  disabled={fleetIds.length === 0}
                >
                  <SelectTrigger className="h-7 text-[11px] font-mono">
                    <SelectValue placeholder={fleetIds.length === 0 ? "Waiting for board…" : ""} />
                  </SelectTrigger>
                  <SelectContent>
                    {fleetIds.map((nid) => {
                      const online = onlineIds.has(nid);
                      const manual = manualIds.has(nid) && !discoveredIds.has(nid);
                      return (
                        <SelectItem key={nid} value={String(nid)}>
                          <span className={online ? "text-emerald-400" : manual ? "text-amber-400" : "text-muted-foreground"}>
                            {online ? "● " : manual ? "? " : "○ "}#{nid}
                          </span>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">Channel</Label>
                <Select
                  value={String(indivChannel)}
                  onValueChange={(v) => setIndivChannel(Number(v))}
                >
                  <SelectTrigger className="h-7 text-[11px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {CHANNELS.map((c) => (
                      <SelectItem key={c.id} value={String(c.id)}>{c.label} (ch{c.id})</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* State indicators */}
            <div className="flex flex-wrap gap-2 items-center text-[10px] font-mono">
              <span className="text-muted-foreground">State:</span>
              <Badge variant="outline" className={`text-[10px] ${
                indivState.flag === 1 ? "text-amber-400 border-amber-400/40"
                : indivState.flag === 2 ? "text-red-400 border-red-400/40"
                : indivState.running ? "text-blue-400 border-blue-400/40"
                : "text-muted-foreground"
              }`}>
                {indivState.state}
              </Badge>
              {indivState.running && (
                <Badge variant="outline" className="text-[10px] text-blue-400 border-blue-400/40">
                  Elapsed: {(elapsedMs / 1000).toFixed(1)} s
                </Badge>
              )}
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs bg-emerald-600 hover:bg-emerald-500"
                onClick={onIndivStart}
                disabled={!isConnected}
              >
                <Play className="mr-1 h-3 w-3" /> Start
              </Button>
              <Button
                size="sm"
                variant="destructive"
                className="h-7 text-xs"
                onClick={onIndivStop}
                disabled={!isConnected}
              >
                <Square className="mr-1 h-3 w-3" /> Stop
              </Button>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <Label className="text-[9px] uppercase font-bold text-muted-foreground">Progress</Label>
                <span className="text-[10px] font-mono text-muted-foreground">
                  {indivState.running ? indivState.state : "—"}
                </span>
              </div>
              <Progress value={indivState.running ? 50 : indivState.flag === 1 || indivState.flag === 2 ? 100 : 0} className="h-2" />
              <div className="text-[9px] text-muted-foreground italic mt-1">
                Note: full step-name / elapsed-vs-total progress (SRS UI-F-18) requires
                per-step EVENT frames from firmware — shown as running/idle for now.
              </div>
            </div>

            {/* Per-board event history */}
            <div className="border-t border-border/20 pt-2">
              <div className="flex items-center justify-between mb-1">
                <Label className="text-[10px] uppercase font-bold text-muted-foreground">
                  Recent events — board #{selectedNode}
                </Label>
                <Badge variant="outline" className="text-[9px]">{indivEvents.length}</Badge>
              </div>
              <div className="font-mono text-[10px] max-h-56 overflow-y-auto space-y-0.5 scrollbar-thin">
                {indivEvents.length === 0 ? (
                  <div className="italic text-muted-foreground/60 py-4 text-center">
                    No events received for #{selectedNode} yet.
                  </div>
                ) : (
                  indivEvents.map((e, i) => (
                    <div key={i} className="flex gap-2 border-b border-border/5 pb-0.5">
                      <span className="text-muted-foreground/50 text-[9px] shrink-0">
                        {new Date(e.ts).toLocaleTimeString([], { hour12: false })}
                      </span>
                      <span className="text-muted-foreground shrink-0">{e.channelLabel}</span>
                      <span className={`break-all leading-snug ${
                        e.description.includes("Fault") ? "text-amber-400"
                        : e.description.includes("Abort") ? "text-red-400"
                        : e.description.includes("Complete") ? "text-emerald-400"
                        : "text-foreground"
                      }`}>
                        {e.description}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Protocol cheat-sheet — useful while testing against the SRS */}
      <Card className="glass-card">
        <CardHeader className="py-2 px-4 border-b border-border/20">
          <CardTitle className="text-sm flex items-center gap-2">
            <Activity className="h-4 w-4 text-purple-400" /> Wire reference (SRS §9)
          </CardTitle>
        </CardHeader>
        <CardContent className="p-3 text-[10px] font-mono grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-1">
          <div className="flex items-center gap-2">
            <ChevronRight className="h-3 w-3 text-emerald-400 shrink-0" />
            <span className="text-muted-foreground">Start (UI-F-14):</span>
            <span>0x{(CAN_TX_BASE + selectedNode).toString(16).toUpperCase()}#
                  {[indivChannel, 0x01, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00]
                    .map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("")}</span>
          </div>
          <div className="flex items-center gap-2">
            <ChevronRight className="h-3 w-3 text-red-400 shrink-0" />
            <span className="text-muted-foreground">Stop (UI-F-15):</span>
            <span>0x{(CAN_TX_BASE + selectedNode).toString(16).toUpperCase()}#
                  {[indivChannel, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]
                    .map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("")}</span>
          </div>
          <div className="flex items-center gap-2">
            <ChevronRight className="h-3 w-3 text-blue-400 shrink-0" />
            <span className="text-muted-foreground">Event RX:</span>
            <span>0x{(CAN_RX_BASE + selectedNode).toString(16).toUpperCase()} [ch][reg][0x04 EVENT][val_hi][val_lo]…</span>
          </div>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-3 w-3 text-emerald-400 shrink-0" />
            <span className="text-muted-foreground">Complete:</span>
            <span>EVENT reg=1 value=0 → IDLE</span>
          </div>
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3 w-3 text-amber-400 shrink-0" />
            <span className="text-muted-foreground">YB Fault:</span>
            <span>EVENT reg=2 value=1 → flag=1</span>
          </div>
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-3 w-3 text-red-400 shrink-0" />
            <span className="text-muted-foreground">Mid-Abort:</span>
            <span>EVENT reg=2 value=2 → flag=2</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
