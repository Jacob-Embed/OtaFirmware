import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cpu,
  ListChecks,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { useTcpStream } from "@/hooks/useTcpStream";
import { formatEndpoint } from "@/contexts/TcpContext";
import { CHANNELS, channelLabelOf, useSequence } from "@/contexts/SequenceContext";
import { useBoards } from "@/contexts/BoardContext";

/**
 * Sequence Control Screen
 *
 * Implements the Hercules sequence control per SRS ESS-ENG-SRS-003 §6.4 / §7.3.
 * All protocol state (fleet discovery, per-channel registers, event log)
 * lives in SequenceContext (always-mounted) — see that file's docstring for
 * why: this page used to keep it as local state, which both reset on every
 * navigation away and could silently lose events to the shared feed buffer
 * being drained by nobody while unmounted.
 *
 *   Fleet Command panel  : channel select (J11/J12/J9/J10/All),
 *                          scope (All / Online / Running / Selected NodeIDs),
 *                          Start All / Stop All with confirmation,
 *                          live event feed (last 200 events across all boards).
 *
 *   Individual Board     : board selector (from NodeID list), channel select,
 *                          live raw register readout (seq_cmd/flag/error) +
 *                          translated state label, Start / Stop with red
 *                          abort confirmation, progress bar, event history.
 */

type Scope = "all" | "online" | "running" | "selected";

export default function SequenceControl() {
  const { status: tcpStatus, activeEndpoint } = useTcpStream();
  const {
    fleetIds, discoveredIds, onlineIds, manualIds, fleetText, setFleetText,
    boards, events, getChannelState, sendStart, sendStop, readRegisters, clearFault, clearEvents,
  } = useSequence();
  const { getConfig } = useBoards();
  // Shows the operator-assigned Board Configuration name instead of the raw
  // NodeID wherever a board is picked from, falling back to "#N" for boards
  // that haven't been given a custom name.
  const boardLabelOf = useCallback(
    (nid: number) => {
      const name = getConfig(`Node ${nid}`).boardName;
      return name || `#${nid}`;
    },
    [getConfig],
  );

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

  // ── Fleet Command controls ──────────────────────────────────────────
  const [fleetChannel, setFleetChannel] = useState<number | -1>(-1); // -1 = All
  const [scope, setScope] = useState<Scope>("online");

  // ── Individual Board controls ───────────────────────────────────────
  const [selectedNode, setSelectedNode] = useState<number>(1);
  const [indivChannel, setIndivChannel] = useState<number>(0);

  // Continuously poll the selected board+channel's seq_cmd/flag/error so the
  // live readout stays fresh instead of only updating when the board happens
  // to push an EVENT frame. `readRegisters` (via TcpContext's sendMessage)
  // gets a new identity on nearly every render since it isn't memoized
  // upstream — if it sat in this effect's deps directly, the interval would
  // get torn down and rebuilt before 2s ever elapsed and would never once
  // fire. A ref sidesteps that: the interval itself is only tied to
  // `isConnected`, and always reads the latest selection off the ref.
  const pollTargetRef = useRef({ readRegisters, selectedNode, indivChannel });
  useEffect(() => {
    pollTargetRef.current = { readRegisters, selectedNode, indivChannel };
  });
  useEffect(() => {
    if (!isConnected) return;
    const id = setInterval(() => {
      const { readRegisters, selectedNode, indivChannel } = pollTargetRef.current;
      void readRegisters(selectedNode, indivChannel);
    }, 2000);
    return () => clearInterval(id);
  }, [isConnected]);

  // Apply to fleet according to the current scope. Returns the targets touched.
  const collectScopeTargets = useCallback((requireRunning: boolean): { nid: number; ch: number }[] => {
    const out: { nid: number; ch: number }[] = [];
    const channelsToHit = fleetChannel === -1 ? CHANNELS.map((c) => c.id) : [fleetChannel];

    for (const nid of fleetIds) {
      if (scope === "running" || requireRunning) {
        const b = boards.get(nid);
        const anyRunning = b && [...b.channels.values()].some((c) => c.running);
        if (!anyRunning) continue;
      }
      if (scope === "online" && !onlineIds.has(nid)) continue;
      if (scope === "selected" && !manualIds.has(nid)) continue;
      for (const ch of channelsToHit) out.push({ nid, ch });
    }
    return out;
  }, [boards, fleetChannel, fleetIds, manualIds, onlineIds, scope]);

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
  const indivState = getChannelState(selectedNode, indivChannel);

  const onIndivStart = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    await sendStart(selectedNode, indivChannel);
    toast.success(`START → #${selectedNode} ${channelLabelOf(indivChannel)}`);
  }, [indivChannel, isConnected, selectedNode, sendStart]);

  const onIndivStop = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    if (indivState.running) {
      if (!window.confirm(`Abort active sequence on board #${selectedNode} / ${channelLabelOf(indivChannel)}? All outputs will turn OFF.`)) return;
    }
    await sendStop(selectedNode, indivChannel);
    toast(`STOP → #${selectedNode} ${channelLabelOf(indivChannel)}`);
  }, [indivChannel, indivState.running, isConnected, selectedNode, sendStop]);

  const onReadRegisters = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    await readRegisters(selectedNode, indivChannel);
    toast(`Requested registers → #${selectedNode} ${channelLabelOf(indivChannel)}`);
  }, [indivChannel, isConnected, readRegisters, selectedNode]);

  const [clearing, setClearing] = useState(false);
  const onClearFault = useCallback(async () => {
    if (!isConnected) { toast.error("CAN bridge disconnected"); return; }
    setClearing(true);
    try {
      await clearFault(selectedNode, indivChannel);
      // Give the board a moment to process the write, then re-read so the
      // displayed state only ever reflects what it actually confirms — not
      // an assumption that the write worked.
      await new Promise((r) => setTimeout(r, 300));
      await readRegisters(selectedNode, indivChannel);
      toast(`Clear sent → #${selectedNode} ${channelLabelOf(indivChannel)} — re-read to confirm`);
    } finally {
      setClearing(false);
    }
  }, [clearFault, indivChannel, isConnected, readRegisters, selectedNode]);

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

      {/* Two-panel layout */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* ── Fleet Command Panel ─────────────────────────────────── */}
        <Card>
          <CardHeader className="py-2 px-4 border-b border-border/20">
            <CardTitle className="text-sm flex items-center gap-2">
              <ListChecks className="h-4 w-4 text-blue-600" /> Fleet Command
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={String(fleetChannel)}
                onValueChange={(v) => setFleetChannel(Number(v))}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="-1">All channels</SelectItem>
                  {CHANNELS.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={scope} onValueChange={(v) => setScope(v as Scope)}>
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All boards</SelectItem>
                  <SelectItem value="online">Online only</SelectItem>
                  <SelectItem value="running">Running only</SelectItem>
                  <SelectItem value="selected">Selected NodeIDs</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {scope === "selected" && (
              <input
                value={fleetText}
                onChange={(e) => setFleetText(e.target.value)}
                placeholder="NodeIDs, comma or space separated (e.g. 1, 4, 6)"
                className="w-full h-8 text-xs rounded-md border border-border/30 bg-background px-2 font-mono"
              />
            )}

            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900"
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
                <Label className="text-xs font-semibold">Live Event Feed</Label>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[10px] gap-1 hover:bg-destructive/10 hover:text-destructive"
                  onClick={clearEvents}
                  disabled={events.length === 0}
                >
                  <Trash2 className="h-3 w-3" /> Clear
                </Button>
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
                      <span className="text-blue-600 shrink-0">#{e.nodeId}</span>
                      <span className="text-muted-foreground shrink-0">{e.channelLabel}</span>
                      <span className={`shrink-0 ${e.source === "tx" ? "text-blue-500" : "text-muted-foreground/40"}`} title={e.source === "tx" ? "Sent by operator" : "Received from board"}>
                        {e.source === "tx" ? "→" : "←"}
                      </span>
                      <span className={`break-all leading-snug ${
                        e.description.includes("YB ON") ? "text-emerald-600"
                        : e.description.includes("Abort") ? "text-destructive"
                        : e.description.includes("Complete") ? "text-success"
                        : "text-foreground"
                      }`}>
                        {e.description}
                      </span>
                      <span className="text-muted-foreground/50 shrink-0 ml-auto">
                        S:{e.seqCmd} F:{e.flag} E:{e.error}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* ── Individual Board Control Panel ──────────────────────── */}
        <Card>
          <CardHeader className="py-2 px-4 border-b border-border/20">
            <CardTitle className="text-sm flex items-center gap-2">
              <Cpu className="h-4 w-4 text-success" /> Individual Board Control
            </CardTitle>
          </CardHeader>
          <CardContent className="p-3 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={String(selectedNode)}
                onValueChange={(v) => setSelectedNode(Number(v))}
                disabled={fleetIds.length === 0}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue placeholder={fleetIds.length === 0 ? "Waiting for board…" : ""} />
                </SelectTrigger>
                <SelectContent>
                  {fleetIds.map((nid) => {
                    const online = onlineIds.has(nid);
                    const manual = manualIds.has(nid) && !discoveredIds.has(nid);
                    return (
                      <SelectItem key={nid} value={String(nid)}>
                        <span className={online ? "text-success" : manual ? "text-amber-600" : "text-muted-foreground"}>
                          {online ? "● " : manual ? "? " : "○ "}{boardLabelOf(nid)}
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              <Select
                value={String(indivChannel)}
                onValueChange={(v) => setIndivChannel(Number(v))}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.label} (ch{c.id})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* State indicators */}
            <div className="flex flex-wrap gap-2 items-center text-[10px] font-mono">
              <span className="text-muted-foreground">State:</span>
              <Badge variant="outline" className={`text-[10px] ${
                indivState.flag === 1 ? "text-emerald-600 border-emerald-600/40"
                : indivState.flag === 2 ? "text-destructive border-destructive/40"
                : indivState.running ? "text-blue-600 border-blue-600/40"
                : "text-muted-foreground"
              }`}>
                {indivState.state}
              </Badge>
              {indivState.running && (
                <Badge variant="outline" className="text-[10px] text-blue-600 border-blue-600/40">
                  Elapsed: {(elapsedMs / 1000).toFixed(1)} s
                </Badge>
              )}
            </div>

            {/* Live raw register readout — seq_cmd/flag/error, continuously
                updated from EVENT frames (or refreshed on demand below), not
                just the translated state label above. */}
            <div className="flex items-center gap-2">
              <div className="flex-1 grid grid-cols-3 gap-2 text-[10px] font-mono">
                <div className="rounded border border-border/30 px-2 py-1.5">
                  <div className="text-muted-foreground text-[9px] uppercase">seq_cmd (R1)</div>
                  <div className="font-semibold">{indivState.seqCmd}</div>
                </div>
                <div className="rounded border border-border/30 px-2 py-1.5">
                  <div className="text-muted-foreground text-[9px] uppercase">flag (R2)</div>
                  <div className={`font-semibold ${indivState.flag === 1 ? "text-emerald-600" : indivState.flag === 2 ? "text-destructive" : ""}`}>{indivState.flag}</div>
                </div>
                <div className="rounded border border-border/30 px-2 py-1.5">
                  <div className="text-muted-foreground text-[9px] uppercase">error (R9)</div>
                  <div className={`font-semibold ${indivState.error !== 0 ? "text-destructive" : ""}`}>{indivState.error}</div>
                </div>
              </div>
              <Button size="sm" variant="ghost" className="h-8 text-[10px] gap-1" onClick={onReadRegisters} disabled={!isConnected}>
                <RefreshCw className="h-3 w-3" /> Refresh
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-[10px] gap-1 border-amber-600/40 text-amber-700 hover:bg-amber-500/10"
                onClick={onClearFault}
                disabled={!isConnected || clearing || (indivState.flag === 0 && indivState.error === 0)}
                title="Writes flag=0 and error=0 directly to the board, then re-reads to confirm"
              >
                {clearing ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />} Clear
              </Button>
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-7 text-xs bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900"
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
              <span className="text-[10px] font-mono text-muted-foreground">
                {indivState.state}
              </span>
              <Progress value={indivState.running ? 50 : indivState.state === "Mid-Abort" ? 100 : 0} className="h-2 mt-1" />
            </div>

            {/* Per-board event history */}
            <div className="border-t border-border/20 pt-2">
              <div className="flex items-center justify-between mb-1">
                <Label className="text-xs font-semibold">Recent Events</Label>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[10px] gap-1 hover:bg-destructive/10 hover:text-destructive"
                  onClick={clearEvents}
                  disabled={events.length === 0}
                  title="Clears the event log display (does not affect board state)"
                >
                  <Trash2 className="h-3 w-3" /> Clear
                </Button>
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
                      <span className={`shrink-0 ${e.source === "tx" ? "text-blue-500" : "text-muted-foreground/40"}`} title={e.source === "tx" ? "Sent by operator" : "Received from board"}>
                        {e.source === "tx" ? "→" : "←"}
                      </span>
                      <span className={`break-all leading-snug ${
                        e.description.includes("YB ON") ? "text-emerald-600"
                        : e.description.includes("Abort") ? "text-destructive"
                        : e.description.includes("Complete") ? "text-success"
                        : "text-foreground"
                      }`}>
                        {e.description}
                      </span>
                      <span className="text-muted-foreground/50 shrink-0 ml-auto">
                        S:{e.seqCmd} F:{e.flag} E:{e.error}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
