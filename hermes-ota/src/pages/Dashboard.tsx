import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Play, Square, Wifi, WifiOff } from "lucide-react";
import { useTcpStream } from "@/hooks/useTcpStream";
import { useBoards } from "@/contexts/BoardContext";
import { formatEndpoint } from "@/contexts/TcpContext";

/**
 * Fleet Dashboard — per SRS §6.2 (UI-F-08..12) in spirit, but tiled from the
 * REAL, dynamically-sized fleet (whatever's actually in BoardContext) rather
 * than a static 1..100 roster — with only a handful of real boards, 100
 * mostly-empty placeholder tiles is noise, not signal. A "Node N" board
 * shows its real per-channel (J11/J12/J9/J10) sequencer state, discovered
 * from live CAN traffic the same way SequenceControl.tsx/BoardControl.tsx
 * do; any other board (e.g. the temporary Demo Board, or a Hermes/MQTT
 * board) shows its real digital inputs instead, since it has no sequencer.
 */

const CAN_TX_BASE = 0x200;
const CAN_RX_BASE = 0x180;
const CAN_RX_MAX = 0x1e4;
const INPUT_RX_BASE = 0x280;
const INPUT_RX_MAX = 0x2e4;
const CMD_WRITE = 0x01;
const CMD_READ_RESPONSE = 0x03;
const CMD_EVENT = 0x04;
const REG_SEQ_CMD = 0x01;
const REG_FLAG = 0x02;
const ONLINE_WINDOW_MS = 800; // SRS UI-F-09

const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J9" },
  { id: 3, label: "J10" },
];

interface ChannelState {
  running: boolean;
  flag: number; // 0=OK, 1=YB fault, 2=mid-abort
}

interface NodeState {
  channels: Map<number, ChannelState>;
  lastSeen: number;
}

const blankChannel = (): ChannelState => ({ running: false, flag: 0 });

function buildSeqFrame(nodeId: number, channel: number, valueLow: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xff, REG_SEQ_CMD, CMD_WRITE, 0x00, valueLow & 0xff, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

function nodeIdOf(boardId: string): number | null {
  const m = /^Node (\d+)$/.exec(boardId);
  return m ? parseInt(m[1], 10) : null;
}

type StateFilter = "all" | "running" | "fault" | "offline" | "idle";
type TileState = "unknown" | "offline" | "idle" | "running" | "fault";

function aggregateState(node: NodeState | undefined, now: number): TileState {
  if (!node) return "unknown";
  if (now - node.lastSeen > ONLINE_WINDOW_MS) return "offline";
  const list = [...node.channels.values()];
  if (list.some((c) => c.flag !== 0)) return "fault";
  if (list.some((c) => c.running)) return "running";
  return "idle";
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { feed, status, activeEndpoint, sendMessage } = useTcpStream();
  const { boards, selectBoard, getConfig } = useBoards();

  const isConnected = !!activeEndpoint && (status.includes("Streaming") || status.includes("BRIDGE_CONNECTED") || status.includes("ACTIVE"));

  const [nodeStates, setNodeStates] = useState<Map<number, NodeState>>(new Map());
  const lastProcessedTsRef = useRef(0);

  useEffect(() => {
    if (feed.length === 0) return;
    let maxTs = lastProcessedTsRef.current;
    const seenAt = new Map<number, number>();
    const chUpdates: { node: number; ch: number; reg: number; value: number }[] = [];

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
        if (Number.isNaN(canId)) continue;

        let node: number | null = null;
        if (canId >= CAN_RX_BASE + 1 && canId <= CAN_RX_MAX) node = canId - CAN_RX_BASE;
        else if (canId >= INPUT_RX_BASE + 1 && canId <= INPUT_RX_MAX) node = canId - INPUT_RX_BASE;
        if (node === null) continue;
        const prev = seenAt.get(node);
        if (prev === undefined || frameTs > prev) seenAt.set(node, frameTs);

        if (canId < CAN_RX_BASE + 1 || canId > CAN_RX_MAX) continue;
        const dataStr = line.slice(h + 1).trim();
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        if (dataBytes.length < 5) continue;
        const cmd = dataBytes[2];
        if (cmd !== CMD_EVENT && cmd !== CMD_READ_RESPONSE) continue;
        if (cmd === CMD_EVENT) chUpdates.push({ node, ch: dataBytes[0], reg: dataBytes[1], value: (dataBytes[3] << 8) | dataBytes[4] });
      }
    }
    lastProcessedTsRef.current = maxTs;
    if (seenAt.size === 0 && chUpdates.length === 0) return;

    setNodeStates((prev) => {
      const next = new Map(prev);
      for (const [node, ts] of seenAt) {
        const existing = next.get(node) ?? { channels: new Map<number, ChannelState>(), lastSeen: ts };
        next.set(node, { ...existing, lastSeen: Math.max(existing.lastSeen, ts) });
      }
      for (const u of chUpdates) {
        const existing = next.get(u.node) ?? { channels: new Map<number, ChannelState>(), lastSeen: Date.now() };
        const channels = new Map(existing.channels);
        const cs = { ...(channels.get(u.ch) ?? blankChannel()) };
        if (u.reg === REG_SEQ_CMD) cs.running = u.value === 1;
        else if (u.reg === REG_FLAG) cs.flag = u.value;
        channels.set(u.ch, cs);
        next.set(u.node, { ...existing, channels });
      }
      return next;
    });
  }, [feed]);

  // 1 Hz tick so "offline after ONLINE_WINDOW_MS" recomputes as time passes.
  const [, forceTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => forceTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, []);

  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const now = Date.now();

  // A tile's state: real sequencer state for a CAN node, or just
  // online/offline (bucketed as idle/offline) for anything else.
  const tileState = (b: { id: string; status: "online" | "offline" }): TileState => {
    const n = nodeIdOf(b.id);
    if (n !== null) return aggregateState(nodeStates.get(n), now);
    return b.status === "online" ? "idle" : "offline";
  };

  const onlineCount = boards.filter((b) => tileState(b) !== "offline" && tileState(b) !== "unknown").length;

  const visibleBoards = useMemo(() => {
    return boards.filter((b) => {
      const label = getConfig(b.id).boardName || b.id;
      if (search && !label.toLowerCase().includes(search.trim().toLowerCase()) && !b.id.toLowerCase().includes(search.trim().toLowerCase())) return false;
      if (stateFilter === "all") return true;
      return tileState(b) === stateFilter;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boards, search, stateFilter, nodeStates, now, getConfig]);

  const knownNodeIds = useMemo(() => {
    const ids = boards.map((b) => nodeIdOf(b.id)).filter((n): n is number => n !== null);
    return [...new Set(ids)];
  }, [boards]);

  const startAll = () => { for (const n of knownNodeIds) for (const ch of CHANNELS) sendMessage(buildSeqFrame(n, ch.id, 1)); };
  const stopAll = () => { for (const n of knownNodeIds) for (const ch of CHANNELS) sendMessage(buildSeqFrame(n, ch.id, 0)); };

  const openBoard = (id: string) => { selectBoard(id); navigate("/board-control"); };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Fleet Dashboard</h1>
          <p className="text-muted-foreground text-sm">{onlineCount}/{boards.length} online</p>
        </div>
        <Badge
          variant="outline"
          className={`text-[10px] font-mono ${isConnected ? "border-success/30 text-success bg-success/5" : "border-destructive/30 text-destructive bg-destructive/5"}`}
        >
          {isConnected ? <Wifi className="mr-1 h-3 w-3" /> : <WifiOff className="mr-1 h-3 w-3" />}
          {isConnected ? formatEndpoint(activeEndpoint) || "CAN connected" : "Disconnected"}
        </Badge>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search board..."
          className="h-9 w-48"
        />
        <Select value={stateFilter} onValueChange={(v) => setStateFilter(v as StateFilter)}>
          <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All states</SelectItem>
            <SelectItem value="running">Running</SelectItem>
            <SelectItem value="fault">Fault</SelectItem>
            <SelectItem value="idle">Idle</SelectItem>
            <SelectItem value="offline">Offline</SelectItem>
          </SelectContent>
        </Select>
        <div className="ml-auto flex gap-2">
          <Button size="sm" className="bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900" onClick={startAll} disabled={knownNodeIds.length === 0}>
            <Play className="mr-1.5 h-3.5 w-3.5" /> Start All
          </Button>
          <Button size="sm" variant="destructive" onClick={stopAll} disabled={knownNodeIds.length === 0}>
            <Square className="mr-1.5 h-3.5 w-3.5" /> Stop All
          </Button>
        </div>
      </div>

      {boards.length === 0 ? (
        <div className="text-center py-16 text-muted-foreground">No boards discovered yet — connect on the Connect page.</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">
          {visibleBoards.map((b) => {
            const n = nodeIdOf(b.id);
            const ns = n !== null ? nodeStates.get(n) : undefined;
            const state = tileState(b);
            const label = getConfig(b.id).boardName || b.id;
            const bg =
              state === "running" ? "bg-blue-500/10 border-blue-500/30 hover:bg-blue-500/20" :
              state === "fault" ? "bg-amber-500/10 border-amber-500/30 hover:bg-amber-500/20" :
              state === "idle" ? "bg-card border-border hover:bg-accent/30" :
              "bg-muted/40 border-border/40";
            const dotColor =
              state === "running" ? "bg-blue-500" :
              state === "fault" ? "bg-amber-500" :
              state === "idle" ? "bg-success" : "bg-muted-foreground/40";
            const faultChannels = ns ? [...ns.channels.entries()].filter(([, c]) => c.flag !== 0).map(([ch]) => ch) : [];

            return (
              <button
                key={b.id}
                onClick={() => openBoard(b.id)}
                title={label}
                className={`text-left p-5 rounded-xl border transition-colors ${bg}`}
              >
                <div className="flex items-center justify-between mb-3">
                  <span className="text-base font-bold font-mono truncate">{label}</span>
                  <span className={`h-3 w-3 rounded-full shrink-0 ml-2 ${dotColor}`} />
                </div>
                <div className="flex gap-2">
                  {n !== null ? (
                    CHANNELS.map((ch) => {
                      const cs = ns?.channels.get(ch.id);
                      const c = !ns || now - ns.lastSeen > ONLINE_WINDOW_MS ? "bg-muted-foreground/30" :
                        cs?.flag ? "bg-amber-500" : cs?.running ? "bg-blue-500" : "bg-success";
                      return <span key={ch.id} className={`h-2.5 w-2.5 rounded-full ${c}`} />;
                    })
                  ) : (
                    b.inputs.map((v, i) => (
                      <span key={i} className={`h-2.5 w-2.5 rounded-full ${v ? "bg-success" : "bg-muted-foreground/30"}`} />
                    ))
                  )}
                </div>
                {faultChannels.length > 0 && (
                  <p className="text-xs text-amber-500 font-mono mt-2">
                    {faultChannels.map((ch) => `F${ch + 1}`).join(" ")}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
