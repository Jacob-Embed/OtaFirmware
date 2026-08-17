import { useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Cpu, Play, RefreshCw, Square } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { useBoards, ONLINE_WINDOW_MS } from "@/contexts/BoardContext";
import { useTcpStream } from "@/hooks/useTcpStream";

/**
 * Board Detail — a single selected board's real data: sequencer channel
 * state (SRS §9.2, 0x180+N/0x200+N), digital inputs, recent events, and
 * output control. Outputs are fleet-wide (SRS 0x100 is a broadcast with no
 * per-node address — see BoardContext.tsx), everything else here is
 * genuinely specific to the selected board.
 */

// ── Sequencer wire format — same 8-byte layout as SequenceControl.tsx ──────
const CAN_TX_BASE = 0x200; // host → board
const CAN_RX_BASE = 0x180; // board → host
const CMD_WRITE = 0x01;
const CMD_READ_REQUEST = 0x02;
const CMD_READ_RESPONSE = 0x03;
const CMD_EVENT = 0x04;
const REG_SEQ_CMD = 0x01;
const REG_FLAG = 0x02;

// SRS Rev 3.0 UI-F-67 — per-board heartbeat period, a "system register" on
// the same 0x200+N/0x180+N frame, distinguished from the 4 real sequencer
// channels by the channel byte sentinel 0xFF (a value the per-channel logic
// always rejected before this existed).
const SYS_CHANNEL_ID = 0xff;
const SYS_REG_HEARTBEAT_PERIOD_MS = 1;
const HEARTBEAT_MIN_MS = 50;
const HEARTBEAT_MAX_MS = 60_000;
const HEARTBEAT_DEFAULT_MS = 400;

function buildSysRegFrame(nodeId: number, reg: number, cmd: number, value: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [SYS_CHANNEL_ID, reg & 0xff, cmd & 0xff, (value >> 8) & 0xff, value & 0xff, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J9" },
  { id: 3, label: "J10" },
];

interface ChannelState {
  state: string; // IDLE / RUNNING / YB Fault / Mid-Abort
  flag: number;
  running: boolean;
  startedAt: number | null;
}

const blankChannel = (): ChannelState => ({ state: "IDLE", flag: 0, running: false, startedAt: null });

function buildSeqFrame(nodeId: number, channel: number, valueLow: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xff, REG_SEQ_CMD, CMD_WRITE, 0x00, valueLow & 0xff, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

// Only real per-NodeID CAN boards (BoardContext's "Node N" ids) can be
// addressed on 0x200+N/0x180+N — MQTT/Hermes boards use a different transport.
function nodeIdOf(boardId: string): number | null {
  const m = /^Node (\d+)$/.exec(boardId);
  return m ? parseInt(m[1], 10) : null;
}

export default function BoardControl() {
  const {
    boards, selectedBoardId, selectBoard, toggleOutput, writeOutputs, refreshBoards,
    connected, isDemo, getConfig, updateConfig, logs,
  } = useBoards();
  const { feed, sendMessage } = useTcpStream();

  const board = boards.find((b) => b.id === selectedBoardId) ?? null;
  const cfg = board ? getConfig(board.id) : null;
  const nodeId = board ? nodeIdOf(board.id) : null;

  const outName = (i: number) => cfg?.outputNames[i] || `DO${i + 1}`;
  const inName = (i: number) => cfg?.inputNames[i] || `DI${i + 1}`;
  const boardLabel = (b: { id: string }) => getConfig(b.id).boardName || b.id;

  // ── Per-channel sequencer state — real data, scoped to the selected board ──
  const [channels, setChannels] = useState<Map<number, ChannelState>>(new Map());
  const lastProcessedTsRef = useRef(0);

  useEffect(() => {
    setChannels(new Map());
    lastProcessedTsRef.current = 0;
  }, [selectedBoardId]);

  // ── Heartbeat Period (UI-F-67) — read/write on the SYS_CHANNEL_ID/
  // SYS_REG_HEARTBEAT_PERIOD_MS system register, same board this page has
  // selected. Kept separate from `channels` since it's board-wide, not
  // per-channel, and only ever arrives via READ_RESPONSE (the board never
  // pushes an unsolicited EVENT for it).
  const [heartbeatPeriodMs, setHeartbeatPeriodMs] = useState<number | null>(null);
  const [heartbeatInput, setHeartbeatInput] = useState("");
  const [heartbeatBusy, setHeartbeatBusy] = useState<"read" | "write" | null>(null);
  const lastHeartbeatRespTsRef = useRef(0);

  useEffect(() => {
    setHeartbeatPeriodMs(null);
    setHeartbeatInput("");
  }, [selectedBoardId]);

  useEffect(() => {
    if (nodeId === null || feed.length === 0) return;
    let maxTs = lastProcessedTsRef.current;
    const updates: { ch: number; reg: number; value: number }[] = [];
    let heartbeatValue: number | null = null;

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
        const canId = parseInt(line.slice(0, h).trim(), 16);
        if (canId !== CAN_RX_BASE + nodeId) continue;
        const dataStr = line.slice(h + 1).trim();
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        if (dataBytes.length < 5) continue;
        const cmd = dataBytes[2];
        if (cmd !== CMD_EVENT && cmd !== CMD_READ_RESPONSE) continue;
        if (dataBytes[0] === SYS_CHANNEL_ID && dataBytes[1] === SYS_REG_HEARTBEAT_PERIOD_MS && cmd === CMD_READ_RESPONSE) {
          heartbeatValue = (dataBytes[3] << 8) | dataBytes[4];
          lastHeartbeatRespTsRef.current = Date.now();
          continue;
        }
        if (cmd === CMD_EVENT) updates.push({ ch: dataBytes[0], reg: dataBytes[1], value: (dataBytes[3] << 8) | dataBytes[4] });
      }
    }
    lastProcessedTsRef.current = maxTs;

    if (heartbeatValue !== null) {
      setHeartbeatPeriodMs(heartbeatValue);
      setHeartbeatInput(String(heartbeatValue));
      if (board) updateConfig(board.id, { heartbeatPeriodMs: heartbeatValue });
    }

    if (updates.length === 0) return;

    setChannels((prev) => {
      const next = new Map(prev);
      for (const u of updates) {
        const cs = { ...(next.get(u.ch) ?? blankChannel()) };
        if (u.reg === REG_SEQ_CMD) {
          if (u.value === 0) { cs.running = false; cs.state = cs.flag === 0 ? "IDLE" : cs.state; cs.startedAt = null; }
          else if (u.value === 1) { cs.running = true; cs.flag = 0; cs.state = "RUNNING"; cs.startedAt = Date.now(); }
        } else if (u.reg === REG_FLAG) {
          cs.flag = u.value;
          if (u.value === 1) cs.state = "YB Fault";
          else if (u.value === 2) cs.state = "Mid-Abort";
          else if (u.value === 0 && !cs.running) cs.state = "IDLE";
        }
        next.set(u.ch, cs);
      }
      return next;
    });
  }, [feed, nodeId]);

  // 1 Hz tick so elapsed-running-time labels stay live.
  const [, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const overallState = useMemo(() => {
    const list = [...channels.values()];
    if (list.some((c) => c.flag === 1)) return "YB FAULT";
    if (list.some((c) => c.flag === 2)) return "MID-ABORT";
    if (list.some((c) => c.running)) return "RUNNING";
    return "IDLE";
  }, [channels]);

  // ── Channel Control ───────────────────────────────────────────────────
  const [ctrlChannel, setCtrlChannel] = useState(0);
  const sendStart = () => { if (nodeId !== null) sendMessage(buildSeqFrame(nodeId, ctrlChannel, 1)); };
  const sendStop = () => { if (nodeId !== null) sendMessage(buildSeqFrame(nodeId, ctrlChannel, 0)); };

  // ── Heartbeat Period (UI-F-67, UI-F-68) ───────────────────────────────
  // The offline-detection threshold this board is actually being judged
  // against right now — either its own per-board override (set below) or
  // the fleet-wide default.
  const effectiveOfflineThresholdMs = cfg?.offlineThresholdMsOverride ?? ONLINE_WINDOW_MS;

  const onReadHeartbeat = async () => {
    if (nodeId === null || board === null) return;
    setHeartbeatBusy("read");
    try {
      await sendMessage(buildSysRegFrame(nodeId, SYS_REG_HEARTBEAT_PERIOD_MS, CMD_READ_REQUEST, 0));
      const startTs = Date.now();
      await new Promise((r) => setTimeout(r, 400));
      if (lastHeartbeatRespTsRef.current < startTs) {
        toast.error("No response reading heartbeat period — retry?");
      }
    } finally {
      setHeartbeatBusy(null);
    }
  };

  const onWriteHeartbeat = async () => {
    if (nodeId === null || board === null) return;
    const value = parseInt(heartbeatInput, 10);
    if (!Number.isFinite(value) || value < HEARTBEAT_MIN_MS || value > HEARTBEAT_MAX_MS) {
      toast.error("Invalid heartbeat period", {
        description: `Must be ${HEARTBEAT_MIN_MS}–${HEARTBEAT_MAX_MS} ms`,
      });
      return;
    }
    setHeartbeatBusy("write");
    try {
      await sendMessage(buildSysRegFrame(nodeId, SYS_REG_HEARTBEAT_PERIOD_MS, CMD_WRITE, value));
      toast.success(`Heartbeat period set to ${value} ms`, {
        description: "Saved to the board's flash — survives reboot.",
      });
      // UI-F-68: raising the heartbeat period above the offline-detection
      // threshold risks this board being marked OFFLINE while still
      // healthy — offer to raise the threshold to a safe margin.
      if (value > effectiveOfflineThresholdMs) {
        const recommended = value * 2;
        toast.warning(
          `Heartbeat period (${value} ms) exceeds the offline-detection threshold (${effectiveOfflineThresholdMs} ms)`,
          {
            description: `Node risks being marked OFFLINE incorrectly. Recommended threshold: ${recommended} ms — use "Raise threshold" below.`,
          },
        );
      }
      await new Promise((r) => setTimeout(r, 400));
      await sendMessage(buildSysRegFrame(nodeId, SYS_REG_HEARTBEAT_PERIOD_MS, CMD_READ_REQUEST, 0));
    } finally {
      setHeartbeatBusy(null);
    }
  };

  const onRaiseOfflineThreshold = () => {
    if (board === null || heartbeatPeriodMs === null) return;
    const recommended = Math.max(heartbeatPeriodMs * 2, effectiveOfflineThresholdMs);
    updateConfig(board.id, { offlineThresholdMsOverride: recommended });
    toast.success(`Offline-detection threshold for this board raised to ${recommended} ms`);
  };

  const boardEvents = board ? logs.filter((l) => l.boardId === board.id).slice(-30).reverse() : [];
  const onlineBoards = boards.filter((b) => b.status === "online").length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-end flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Board Detail</h1>
          <p className="text-muted-foreground text-sm">Per-board sequencer, inputs, events &amp; fleet-wide outputs</p>
        </div>
        <div className="flex items-center gap-3">
          {isDemo && (
            <Badge variant="outline" className="text-[10px] font-mono border-orange-600/40 text-orange-600 bg-orange-500/5">
              <span className="inline-block h-1.5 w-1.5 rounded-full mr-1.5 bg-orange-500" /> DEMO
            </Badge>
          )}
          <Badge variant="outline" className={`text-[10px] font-mono ${connected ? "border-success/30 text-success bg-success/5" : isDemo ? "border-orange-600/30 text-orange-600 bg-orange-500/5" : "border-destructive/30 text-destructive bg-destructive/5"}`}>
            <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 ${connected ? "bg-success animate-pulse" : "bg-orange-500"}`} />
            {connected ? `${onlineBoards}/${boards.length} Online` : isDemo ? `${onlineBoards} Simulated` : "Offline"}
          </Badge>
          <Button variant="outline" size="sm" className="h-8" onClick={refreshBoards}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </div>

      {boards.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center space-y-3">
            <Cpu className="h-10 w-10 text-muted-foreground/30" />
            <p className="text-muted-foreground">No boards discovered yet — connect on the Connect page.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="flex items-center gap-4 flex-wrap">
            <Select value={selectedBoardId ?? ""} onValueChange={selectBoard}>
              <SelectTrigger className="w-64">
                <SelectValue placeholder="Choose a board..." />
              </SelectTrigger>
              <SelectContent>
                {boards.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    <span className={`inline-block h-2 w-2 rounded-full mr-2 ${b.status === "online" ? "bg-success" : "bg-destructive"}`} />
                    {boardLabel(b)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {board && <span className="text-sm text-muted-foreground">State: <span className="font-semibold text-foreground">{overallState}</span></span>}
          </div>

          {!board ? (
            <Card className="border-dashed">
              <CardContent className="py-10 text-center text-muted-foreground">Select a board above.</CardContent>
            </Card>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Left column */}
              <div className="space-y-6">
                <Card>
                  <CardHeader className="pb-3"><CardTitle className="text-base">Channel Overview</CardTitle></CardHeader>
                  <CardContent>
                    {nodeId === null ? (
                      <p className="text-xs text-muted-foreground">
                        Not a real CAN node — no sequencer channel data available for this board.
                      </p>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Channel</TableHead>
                            <TableHead>State</TableHead>
                            <TableHead>DO1/DO2/DO3</TableHead>
                            <TableHead>Running</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {CHANNELS.map((ch) => {
                            const cs = channels.get(ch.id) ?? blankChannel();
                            const elapsed = cs.running && cs.startedAt ? Math.floor((Date.now() - cs.startedAt) / 1000) : null;
                            const doDotColor =
                              cs.state === "RUNNING" ? "bg-blue-500" :
                              cs.state === "YB Fault" ? "bg-amber-500" :
                              cs.state === "Mid-Abort" ? "bg-destructive" : "bg-muted-foreground/30";
                            return (
                              <TableRow key={ch.id}>
                                <TableCell className="font-mono font-semibold">{ch.label}</TableCell>
                                <TableCell>
                                  <span className={
                                    cs.state === "RUNNING" ? "text-blue-500" :
                                    cs.state === "YB Fault" ? "text-amber-500" :
                                    cs.state === "Mid-Abort" ? "text-destructive" : "text-muted-foreground"
                                  }>
                                    {cs.state}
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <div
                                    className="flex items-center gap-1.5"
                                    title="Suction / Cutter / Needle outputs for this channel. The CAN protocol doesn't expose live per-output telemetry, so these 3 reflect the channel's overall run state together, not each output individually."
                                  >
                                    <span className={`h-2 w-2 rounded-full ${doDotColor}`} />
                                    <span className={`h-2 w-2 rounded-full ${doDotColor}`} />
                                    <span className={`h-2 w-2 rounded-full ${doDotColor}`} />
                                  </div>
                                </TableCell>
                                <TableCell className="font-mono text-xs text-muted-foreground">
                                  {elapsed !== null ? `${elapsed}s` : "—"}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3"><CardTitle className="text-base">Digital Inputs</CardTitle></CardHeader>
                  <CardContent className="flex flex-wrap gap-2">
                    {board.inputs.map((v, i) => (
                      <Badge key={i} className={v ? "bg-success text-success-foreground hover:bg-success" : "bg-destructive text-destructive-foreground hover:bg-destructive"}>
                        {inName(i)}: {v ? "HIGH" : "LOW"}
                      </Badge>
                    ))}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3"><CardTitle className="text-base">Recent Events</CardTitle></CardHeader>
                  <CardContent>
                    {boardEvents.length === 0 ? (
                      <p className="text-xs text-muted-foreground">No events yet for this board.</p>
                    ) : (
                      <div className="space-y-1 max-h-56 overflow-y-auto">
                        {boardEvents.map((e) => (
                          <div key={e.id} className="text-[11px] font-mono flex gap-2">
                            <span className="text-muted-foreground shrink-0">{new Date(e.timestamp).toLocaleString()}</span>
                            <span>{e.label} · {e.value ? "ON" : "OFF"}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>

              {/* Right column */}
              <div className="space-y-6">
                <Card>
                  <CardHeader className="pb-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <CardTitle className="text-base">Output Control (fleet-wide, {board.outputs.length} channels)</CardTitle>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          className="h-7 text-xs bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900"
                          onClick={() => writeOutputs(board.id, Array(board.outputs.length).fill(true))}
                        >
                          On All
                        </Button>
                        <Button
                          size="sm"
                          variant="destructive"
                          className="h-7 text-xs"
                          onClick={() => writeOutputs(board.id, Array(board.outputs.length).fill(false))}
                        >
                          Off All
                        </Button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardContent>
                    <p className="text-[10px] text-muted-foreground mb-3">
                      Broadcast to every board (SRS CAN ID 0x100 has no per-node address) — On All/Off All and each toggle send immediately, fleet-wide.
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {board.outputs.map((val, i) => (
                        <div key={i} className="flex items-center justify-between gap-2 p-2 rounded border border-border/30">
                          <span className="text-xs font-medium truncate">{outName(i)}</span>
                          <Switch checked={val} onCheckedChange={(c) => toggleOutput(board.id, i, c)} />
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3"><CardTitle className="text-base">Channel Control</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    {nodeId === null ? (
                      <p className="text-xs text-muted-foreground">Not a real CAN node — no sequencer control available.</p>
                    ) : (
                      <>
                        <div className="flex items-center gap-3">
                          <Select value={String(ctrlChannel)} onValueChange={(v) => setCtrlChannel(parseInt(v, 10))}>
                            <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {CHANNELS.map((ch) => <SelectItem key={ch.id} value={String(ch.id)}>{ch.label}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <Button size="sm" className="bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900" onClick={sendStart}><Play className="mr-1.5 h-3.5 w-3.5" /> Start</Button>
                          <Button size="sm" variant="destructive" onClick={sendStop}><Square className="mr-1.5 h-3.5 w-3.5" /> Stop</Button>
                        </div>
                        {(() => {
                          const cs = channels.get(ctrlChannel) ?? blankChannel();
                          const elapsed = cs.running && cs.startedAt ? Math.floor((Date.now() - cs.startedAt) / 1000) : null;
                          return (
                            <p className="text-xs text-muted-foreground">
                              {CHANNELS.find((c) => c.id === ctrlChannel)?.label}: <span className="font-semibold text-foreground">{cs.state}</span>
                              {elapsed !== null && ` — running ${elapsed}s`}
                            </p>
                          );
                        })()}
                      </>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-3"><CardTitle className="text-base">Heartbeat Period</CardTitle></CardHeader>
                  <CardContent className="space-y-3">
                    {nodeId === null ? (
                      <p className="text-xs text-muted-foreground">Not a real CAN node — no heartbeat period to configure.</p>
                    ) : (
                      <>
                        <p className="text-xs text-muted-foreground">
                          Interval between this board's input-status frames (0x280+N). Runtime-configurable
                          per board (firmware default {HEARTBEAT_DEFAULT_MS} ms) — a written value is saved
                          to the board's flash and survives reboot.
                        </p>
                        <div className="flex items-end gap-3 flex-wrap">
                          <div>
                            <Label className="text-[10px] text-muted-foreground mb-1 block">Current period</Label>
                            <p className="h-8 flex items-center text-sm font-mono">
                              {heartbeatPeriodMs !== null ? `${heartbeatPeriodMs} ms` : "—"}
                            </p>
                          </div>
                          <Button size="sm" variant="outline" onClick={onReadHeartbeat} disabled={heartbeatBusy !== null}>
                            {heartbeatBusy === "read" ? "Reading…" : "Read"}
                          </Button>
                        </div>
                        <div className="flex items-end gap-3 flex-wrap">
                          <div>
                            <Label className="text-[10px] text-muted-foreground mb-1 block">
                              New period ({HEARTBEAT_MIN_MS}–{HEARTBEAT_MAX_MS} ms)
                            </Label>
                            <Input
                              type="number"
                              min={HEARTBEAT_MIN_MS}
                              max={HEARTBEAT_MAX_MS}
                              value={heartbeatInput}
                              onChange={(e) => setHeartbeatInput(e.target.value)}
                              className="h-8 w-32 text-xs font-mono"
                            />
                          </div>
                          <Button
                            size="sm"
                            className="bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900"
                            onClick={onWriteHeartbeat}
                            disabled={heartbeatBusy !== null}
                          >
                            {heartbeatBusy === "write" ? "Writing…" : "Write"}
                          </Button>
                        </div>
                        {heartbeatPeriodMs !== null && heartbeatPeriodMs > effectiveOfflineThresholdMs && (
                          <div className="rounded border border-amber-600/40 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-700 flex items-center gap-2 flex-wrap">
                            <AlertTriangle className="h-3 w-3 shrink-0" />
                            <span>
                              This board's heartbeat period ({heartbeatPeriodMs} ms) exceeds its offline-detection
                              threshold ({effectiveOfflineThresholdMs} ms) — it risks being marked OFFLINE while still healthy.
                            </span>
                            <Button size="sm" variant="outline" className="h-6 text-[10px] ml-auto" onClick={onRaiseOfflineThreshold}>
                              Raise threshold to {Math.max(heartbeatPeriodMs * 2, effectiveOfflineThresholdMs)} ms
                            </Button>
                          </div>
                        )}
                      </>
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
