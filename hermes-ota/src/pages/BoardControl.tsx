import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Cpu, CircleDot, ListChecks, Play, RefreshCw, Square, ToggleLeft } from "lucide-react";
import { useBoards } from "@/contexts/BoardContext";
import { useTcpStream } from "@/hooks/useTcpStream";

// ── Sequencer (SRS §9.2) — the one genuinely per-node control this protocol
// supports. CAN ID 0x200+N, same 8-byte layout Sequence Control uses.
const CAN_TX_BASE = 0x200;
const REG_SEQ_CMD = 0x01;
const CMD_WRITE = 0x01;
const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J5" },
  { id: 3, label: "J7" },
];

function buildSeqFrame(nodeId: number, channel: number, valueLow: number): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const bytes = [channel & 0xff, REG_SEQ_CMD, CMD_WRITE, 0x00, valueLow & 0xff, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

// Only real per-NodeID CAN boards (BoardContext's "Node N" ids) can be
// addressed on 0x200+N — MQTT/Hermes boards use a different transport.
function nodeIdOf(boardId: string): number | null {
  const m = /^Node (\d+)$/.exec(boardId);
  return m ? parseInt(m[1], 10) : null;
}

export default function BoardControl() {
  const { boards, selectedBoardId, selectBoard, writeOutputs, refreshBoards, connected, isDemo, getConfig } = useBoards();
  const { sendMessage } = useTcpStream();

  const onlineBoards = boards.filter(b => b.status === "online").length;
  // Outputs are a single shared fleet-wide relay state (SRS 0x100 is a
  // broadcast with no per-node address) — every board entry mirrors the same
  // array, so any one of them is the fleet's current output state.
  const sharedOutputs = boards[0]?.outputs ?? Array(15).fill(false);
  const anyBoardId = boards[0]?.id ?? "";

  const inNameFor = (boardId: string, i: number) => getConfig(boardId).inputNames[i] || `Input ${i + 1}`;
  const boardLabel = (b: { id: string }) => {
    const c = getConfig(b.id);
    return c.boardName || b.id;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex justify-between items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Board Control</h1>
          <p className="text-muted-foreground text-sm">
            Fleet-wide output control (broadcast, SRS 0x100) &amp; per-board input monitoring
          </p>
        </div>
        <div className="flex items-center gap-3">
          {isDemo && (
            <Badge variant="outline" className="text-[10px] font-mono border-orange-400/40 text-orange-400 bg-orange-500/5">
              <span className="inline-block h-1.5 w-1.5 rounded-full mr-1.5 bg-orange-400" />
              DEMO
            </Badge>
          )}
          <Badge variant="outline" className={`text-[10px] font-mono ${connected ? "border-success/30 text-success bg-success/5" : isDemo ? "border-orange-400/30 text-orange-400 bg-orange-500/5" : "border-destructive/30 text-destructive bg-destructive/5"}`}>
            <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1.5 ${connected ? "bg-success animate-pulse" : "bg-orange-400"}`} />
            {connected ? `${onlineBoards}/${boards.length} Online` : isDemo ? `${onlineBoards} Simulated` : "Backend Offline"}
          </Badge>
          <Button variant="outline" size="sm" className="h-8" onClick={refreshBoards}>
            <RefreshCw className="mr-2 h-3.5 w-3.5" /> Refresh
          </Button>
        </div>
      </div>

      {boards.length === 0 ? (
        <Card className="glass-card border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center space-y-3">
            <Cpu className="h-10 w-10 text-muted-foreground/30" />
            <p className="text-muted-foreground">No boards discovered yet — connect on the Connect page.</p>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* All Boards — the only real output control this protocol supports */}
          <Card className="glass-card border-primary/20">
            <CardHeader className="pb-3 border-b border-border/20">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base flex items-center gap-2">
                  <ToggleLeft className="h-4 w-4 text-orange-400" /> All Boards — Outputs (Relay Control)
                </CardTitle>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" className="h-7 text-[10px] uppercase" onClick={() => writeOutputs(anyBoardId, Array(15).fill(true))}>
                    All ON
                  </Button>
                  <Button variant="outline" size="sm" className="h-7 text-[10px] uppercase" onClick={() => writeOutputs(anyBoardId, Array(15).fill(false))}>
                    All OFF
                  </Button>
                </div>
              </div>
              <p className="text-[10px] text-muted-foreground pt-1">
                Broadcast to every board on the bus (SRS CAN ID 0x100 has no per-node address) — there is
                only one shared output state for the whole fleet.
              </p>
            </CardHeader>
            <CardContent className="pt-4">
              <div className="flex items-center gap-3">
                <span className="text-[9px] uppercase font-bold text-muted-foreground tracking-wider">Raw Bytes:</span>
                <code className="text-xs font-mono text-primary">
                  {(() => {
                    let b0 = 0, b1 = 0;
                    sharedOutputs.forEach((v, i) => {
                      if (v) { if (i < 8) b0 |= 1 << i; else b1 |= 1 << (i - 8); }
                    });
                    return `0x${b0.toString(16).padStart(2, '0').toUpperCase()} 0x${b1.toString(16).padStart(2, '0').toUpperCase()}`;
                  })()}
                </code>
                <span className="text-[9px] text-muted-foreground">({sharedOutputs.filter(Boolean).length}/15 active)</span>
              </div>
            </CardContent>
          </Card>

          {/* Per-board cards — output switches shown here are the SAME shared
              state as above (toggling any one updates every card instantly),
              while inputs are genuinely per-board real data. */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {boards.map((b) => (
              <Card
                key={b.id}
                className={`glass-card cursor-pointer transition-colors ${b.id === selectedBoardId ? "ring-1 ring-primary/40" : ""}`}
                onClick={() => selectBoard(b.id)}
              >
                <CardHeader className="pb-2 border-b border-border/20">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${b.status === "online" ? "bg-success animate-pulse" : "bg-destructive"}`} />
                      {boardLabel(b)}
                    </CardTitle>
                    <Badge variant="outline" className={`text-[9px] ${b.status === "online" ? "border-success/30 text-success" : "border-destructive/30 text-destructive"}`}>
                      {b.status}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="pt-3 space-y-3">
                  <div>
                    <p className="text-[9px] uppercase font-bold text-muted-foreground mb-1.5 flex items-center gap-1">
                      <CircleDot className="h-3 w-3 text-blue-400" /> Inputs
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {b.inputs.map((val, i) => (
                        <div
                          key={i}
                          title={`${inNameFor(b.id, i)}: ${val ? "HIGH" : "LOW"}`}
                          className={`h-6 w-6 rounded-full border flex items-center justify-center text-[9px] font-mono ${
                            val ? "bg-green-500/20 border-green-400/50 text-green-400" : "bg-muted/30 border-border/30 text-muted-foreground/50"
                          }`}
                        >
                          {i + 1}
                        </div>
                      ))}
                    </div>
                  </div>
                  {nodeIdOf(b.id) !== null && (
                    <div>
                      <p className="text-[9px] uppercase font-bold text-muted-foreground mb-1.5 flex items-center gap-1">
                        <ListChecks className="h-3 w-3 text-primary" /> Sequencer (per-board, real)
                      </p>
                      <div className="grid grid-cols-2 gap-1.5">
                        {CHANNELS.map((ch) => (
                          <div key={ch.id} className="flex items-center justify-between gap-1 p-1.5 rounded border border-border/30 bg-muted/20">
                            <span className="text-[9px] font-mono text-muted-foreground">{ch.label}</span>
                            <div className="flex gap-1">
                              <button
                                onClick={(e) => { e.stopPropagation(); sendMessage(buildSeqFrame(nodeIdOf(b.id)!, ch.id, 1)); }}
                                title={`Start ${ch.label} on ${boardLabel(b)}`}
                                className="h-5 w-5 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 flex items-center justify-center"
                              >
                                <Play className="h-3 w-3" />
                              </button>
                              <button
                                onClick={(e) => { e.stopPropagation(); sendMessage(buildSeqFrame(nodeIdOf(b.id)!, ch.id, 0)); }}
                                title={`Stop ${ch.label} on ${boardLabel(b)}`}
                                className="h-5 w-5 rounded bg-red-500/10 border border-red-500/30 text-red-400 flex items-center justify-center"
                              >
                                <Square className="h-3 w-3" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
