import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  RadioTower,
  RotateCcw,
  ShieldAlert,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { useTcpStream } from "@/hooks/useTcpStream";
import { formatEndpoint } from "@/contexts/TcpContext";

/**
 * NodeID Provisioning Screen
 *
 * Implements the Hercules NodeID provisioning workflow per SRS ESS-ENG-SRS-003
 * §6.9 / §7.5 (UI-F-28..UI-F-33a) — the UID-based discover/assign/factory-reset
 * scheme, NOT a fixed-address single command.
 *
 * Wire protocol (SRS §9 / Appendix B):
 *   TX  0x7F0 PROV_CMD  : [0xA4][round_nonce]                     DISCOVER
 *                         [0xA5][uid0..3][new_id]                 ASSIGN
 *                         [0xA9][target_node_id]                  FACTORY_RESET
 *   RX  0x7F1 PROV_ACK  : [0xA7][uid0..3]                         DISCOVER_RESP
 *                         [0xA6][uid0..3][new_id]                 ASSIGN_ACK
 *                         [0xA8][uid0..3][reason]                 ASSIGN_NAK
 *                         [0xAA][target_node_id]                  RESET_ACK
 *                         [0xAB][target_node_id]                  RESET_NAK
 *
 * Step 3 (Verify) reuses the ordinary sequencer register channel (0x200+N /
 * 0x180+N) — a READ_REQUEST that gets any reply confirms the board is alive
 * and answering on its newly-assigned NodeID.
 */

// ────────────────────────────────────────────────────────────────────────────
// Protocol constants — match SRS §9 / Appendix B
// ────────────────────────────────────────────────────────────────────────────

const PROV_CMD_ID = 0x7f0;
const PROV_ACK_ID = 0x7f1;

const CMD_DISCOVER = 0xa4;
const CMD_DISCOVER_RESP = 0xa7;
const CMD_ASSIGN = 0xa5;
const CMD_ASSIGN_ACK = 0xa6;
const CMD_ASSIGN_NAK = 0xa8;
const CMD_FACTORY_RESET = 0xa9;
const CMD_RESET_ACK = 0xaa;
const CMD_RESET_NAK = 0xab;

// Reused from the sequencer channel for the Verify step (SRS §9.1/§9.2).
const CAN_TX_BASE = 0x200; // 0x200+N — host → board
const CAN_RX_BASE = 0x180; // 0x180+N — board → host
const REG_SEQ_CMD = 0x01;
const CMD_READ_REQUEST = 0x02;

const ASSIGN_NAK_REASONS: Record<number, string> = {
  0x01: "out of range",
  0x02: "flash write failed",
};

type AssignState = "idle" | "sending" | "ack" | "nak" | "timeout";
type ResetState = "idle" | "sending" | "ack" | "nak" | "timeout";

interface VerifyChecklist {
  ackReceived: boolean;
  rebooted: boolean;
  onlineConfirmed: boolean | null; // null = still waiting
}

interface ProvLogEntry {
  ts: string;
  message: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Frame helpers
// ────────────────────────────────────────────────────────────────────────────

function buildFrame(canId: number, bytes: number[], idWidth = 3): string {
  const id = canId.toString(16).toUpperCase().padStart(idWidth, "0");
  const padded = [...bytes, ...Array(Math.max(0, 8 - bytes.length)).fill(0)].slice(0, 8);
  const data = padded.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

function uidToHex(bytes: number[]): string {
  return bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
}

function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const out: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}

// ────────────────────────────────────────────────────────────────────────────
// Page
// ────────────────────────────────────────────────────────────────────────────

export default function Provisioning() {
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

  const [provLog, setProvLog] = useState<ProvLogEntry[]>([]);
  const addProvLog = useCallback((message: string) => {
    setProvLog((prev) => [{ ts: new Date().toLocaleTimeString([], { hour12: false }), message }, ...prev].slice(0, 20));
  }, []);

  // ── Step 1: Discover ────────────────────────────────────────────────
  const [discovering, setDiscovering] = useState(false);
  const [discoveredUids, setDiscoveredUids] = useState<Map<string, number>>(new Map());
  // Single field for the target UID — clicking a discovered chip fills it,
  // typing does too. One source of truth instead of two states that could
  // silently disagree about which UID is actually selected.
  const [uidInput, setUidInput] = useState("");

  const runDiscover = useCallback(async () => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    setDiscovering(true);
    setDiscoveredUids(new Map());
    addProvLog("Discovery started — 3 rounds, 1 s listen each (UI-F-28)");
    for (let round = 1; round <= 3; round++) {
      const nonce = Math.floor(Math.random() * 256);
      await sendMessage(buildFrame(PROV_CMD_ID, [CMD_DISCOVER, nonce]));
      await new Promise((r) => setTimeout(r, 1000));
    }
    setDiscovering(false);
    addProvLog("Discovery complete");
  }, [isConnected, sendMessage, addProvLog]);

  // ── Step 2: Assign ──────────────────────────────────────────────────
  const [newNodeId, setNewNodeId] = useState(1);
  const [assignState, setAssignState] = useState<AssignState>("idle");
  const [assignNakReason, setAssignNakReason] = useState<number | null>(null);
  const assignWaiterRef = useRef<{ uid: string; newId: number; resolve: (r: "ack" | "nak") => void } | null>(null);

  const effectiveUid = hexToBytes(uidInput).length === 4 ? uidInput.replace(/[^0-9a-fA-F]/g, "").toUpperCase() : null;

  // ── Step 3: Verify ──────────────────────────────────────────────────
  const [verify, setVerify] = useState<VerifyChecklist | null>(null);
  const verifyWaiterRef = useRef<{ nodeId: number; resolve: (ok: boolean) => void } | null>(null);

  const runVerify = useCallback(async (nodeId: number) => {
    setVerify({ ackReceived: true, rebooted: false, onlineConfirmed: null });
    addProvLog(`Waiting 600 ms for board reboot (NodeID ${nodeId})…`);
    await new Promise((r) => setTimeout(r, 600));
    setVerify((prev) => (prev ? { ...prev, rebooted: true } : prev));

    await sendMessage(buildFrame(CAN_TX_BASE + nodeId, [0, REG_SEQ_CMD, CMD_READ_REQUEST, 0, 0, 0, 0, 0]));
    const online = await new Promise<boolean>((resolve) => {
      verifyWaiterRef.current = { nodeId, resolve };
      setTimeout(() => {
        if (verifyWaiterRef.current?.nodeId === nodeId) { verifyWaiterRef.current = null; resolve(false); }
      }, 1000);
    });
    setVerify((prev) => (prev ? { ...prev, onlineConfirmed: online } : prev));
    addProvLog(online ? `NodeID ${nodeId} confirmed online` : `NodeID ${nodeId} did not respond on 0x${(CAN_RX_BASE + nodeId).toString(16).toUpperCase()} within 1000 ms`);
    if (online) toast.success(`Board provisioned as NodeID ${nodeId}`);
    else toast.warning(`NodeID ${nodeId} assigned, but not yet confirmed online — check manually`);
  }, [sendMessage, addProvLog]);

  const runAssign = useCallback(async () => {
    if (!effectiveUid) { toast.error("Select a discovered UID or enter one manually (4 bytes / 8 hex digits)"); return; }
    setAssignState("sending");
    setAssignNakReason(null);
    setVerify(null);
    const uidBytes = hexToBytes(effectiveUid);
    await sendMessage(buildFrame(PROV_CMD_ID, [CMD_ASSIGN, ...uidBytes, newNodeId]));
    addProvLog(`Assign NodeID ${newNodeId} → UID ${effectiveUid} sent`);

    const result = await new Promise<"ack" | "nak" | "timeout">((resolve) => {
      assignWaiterRef.current = { uid: effectiveUid, newId: newNodeId, resolve: (r) => resolve(r) };
      setTimeout(() => {
        if (assignWaiterRef.current?.uid === effectiveUid && assignWaiterRef.current?.newId === newNodeId) {
          assignWaiterRef.current = null;
          resolve("timeout");
        }
      }, 2000);
    });

    setAssignState(result);
    if (result === "ack") {
      addProvLog(`ASSIGN_ACK received for NodeID ${newNodeId}`);
      runVerify(newNodeId);
    } else if (result === "nak") {
      addProvLog(`ASSIGN_NAK received — ${ASSIGN_NAK_REASONS[assignNakReason ?? -1] ?? "unknown reason"}`);
      toast.error("Assign rejected by board");
    } else {
      addProvLog(`Assign timed out — no ACK/NAK within 2000 ms`);
      toast.warning("No response — retry?");
    }
  }, [effectiveUid, newNodeId, sendMessage, addProvLog, runVerify, assignNakReason]);

  // ── Factory Reset ───────────────────────────────────────────────────
  const [resetNodeId, setResetNodeId] = useState(1);
  const [resetState, setResetState] = useState<ResetState>("idle");
  const resetWaiterRef = useRef<{ nodeId: number; resolve: (r: "ack" | "nak") => void } | null>(null);

  const runFactoryReset = useCallback(async () => {
    if (!window.confirm(
      `Factory reset board NodeID ${resetNodeId}? This erases its flash-stored NodeID and timing ` +
      `calibration back to firmware defaults — it must be re-discovered and re-assigned before further use.`
    )) return;
    setResetState("sending");
    await sendMessage(buildFrame(PROV_CMD_ID, [CMD_FACTORY_RESET, resetNodeId]));
    addProvLog(`Factory Reset sent to NodeID ${resetNodeId}`);

    const result = await new Promise<"ack" | "nak" | "timeout">((resolve) => {
      resetWaiterRef.current = { nodeId: resetNodeId, resolve: (r) => resolve(r) };
      setTimeout(() => {
        if (resetWaiterRef.current?.nodeId === resetNodeId) { resetWaiterRef.current = null; resolve("timeout"); }
      }, 2000);
    });
    setResetState(result);
    if (result === "ack") {
      addProvLog(`RESET_ACK received for NodeID ${resetNodeId}`);
      toast.success(`NodeID ${resetNodeId} factory reset — unprovisioned`);
    } else if (result === "nak") {
      addProvLog(`RESET_NAK received for NodeID ${resetNodeId}`);
      toast.error("Factory reset rejected by board");
    } else {
      addProvLog(`Factory Reset timed out — no ACK/NAK within 2000 ms`);
      toast.warning("No response — retry?");
    }
  }, [resetNodeId, sendMessage, addProvLog]);

  // ── RX: discover responses, assign/reset ACK-NAK ──────────────────────
  //
  // NOTE: TcpContext caps `feed` at 100 entries via `[...prev.slice(-99), rx]`
  // — a FIFO shift, not append-only growth. Track by frame TIMESTAMP (not
  // array index) so this doesn't silently freeze once the buffer fills —
  // see BoardContext.tsx / SequenceControl.tsx for the same fix.
  const lastProcessedTsRef = useRef(0);
  useEffect(() => {
    if (feed.length === 0) return;
    let maxTs = lastProcessedTsRef.current;
    const uidsNow = new Map<string, number>();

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
        const dataStr = line.slice(h + 1).trim();
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) {
          dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        }

        // Verify step — any reply on 0x180+N confirms that NodeID is alive.
        if (verifyWaiterRef.current && canId === CAN_RX_BASE + verifyWaiterRef.current.nodeId) {
          verifyWaiterRef.current.resolve(true);
          verifyWaiterRef.current = null;
        }

        if (canId !== PROV_ACK_ID || dataBytes.length === 0) continue;
        const cmd = dataBytes[0];

        if (cmd === CMD_DISCOVER_RESP && dataBytes.length >= 5) {
          uidsNow.set(uidToHex(dataBytes.slice(1, 5)), frameTs);
        } else if (cmd === CMD_ASSIGN_ACK && dataBytes.length >= 6) {
          const uid = uidToHex(dataBytes.slice(1, 5));
          const newId = dataBytes[5];
          if (assignWaiterRef.current?.uid === uid && assignWaiterRef.current?.newId === newId) {
            assignWaiterRef.current.resolve("ack");
            assignWaiterRef.current = null;
          }
        } else if (cmd === CMD_ASSIGN_NAK && dataBytes.length >= 6) {
          const uid = uidToHex(dataBytes.slice(1, 5));
          const reason = dataBytes[5];
          if (assignWaiterRef.current?.uid === uid) {
            setAssignNakReason(reason);
            assignWaiterRef.current.resolve("nak");
            assignWaiterRef.current = null;
          }
        } else if (cmd === CMD_RESET_ACK && dataBytes.length >= 2) {
          const targetId = dataBytes[1];
          if (resetWaiterRef.current?.nodeId === targetId) {
            resetWaiterRef.current.resolve("ack");
            resetWaiterRef.current = null;
          }
        } else if (cmd === CMD_RESET_NAK && dataBytes.length >= 2) {
          const targetId = dataBytes[1];
          if (resetWaiterRef.current?.nodeId === targetId) {
            resetWaiterRef.current.resolve("nak");
            resetWaiterRef.current = null;
          }
        }
      }
    }
    lastProcessedTsRef.current = maxTs;
    if (uidsNow.size > 0) {
      setDiscoveredUids((prev) => {
        const next = new Map(prev);
        for (const [uid, ts] of uidsNow) next.set(uid, ts);
        return next;
      });
    }
  }, [feed]);

  // ────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Provisioning</h1>
          <p className="text-muted-foreground text-sm">
            Per SRS §6.9/§7.5 — one-time NodeID assignment via UID discovery, plus Factory Reset.
          </p>
        </div>
        <Badge
          variant="outline"
          className={`text-[10px] font-mono ${
            isConnected ? "border-success/30 text-success bg-success/5" : "border-destructive/30 text-destructive bg-destructive/5"
          }`}
        >
          {isConnected ? <Wifi className="mr-1 h-3 w-3" /> : <WifiOff className="mr-1 h-3 w-3" />}
          {isConnected ? endpointLabel || "CAN connected" : "Disconnected"}
        </Badge>
      </div>

      {/* Step 1: Discover */}
      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <RadioTower className="h-4 w-4 text-primary" /> Step 1 — Discover
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3">
            <Button size="sm" onClick={runDiscover} disabled={discovering || !isConnected}>
              {discovering ? "Discovering… (3 s)" : "Discover"}
            </Button>
            <Badge variant="outline" className="text-[10px] font-mono">
              Found: {discoveredUids.size}
            </Badge>
          </div>
          {discoveredUids.size > 0 && (
            <div className="flex flex-wrap gap-2">
              {[...discoveredUids.keys()].map((uid) => (
                <button
                  key={uid}
                  onClick={() => setUidInput(uid)}
                  className={`px-3 py-1.5 rounded-md border text-xs font-mono transition-colors ${
                    uidInput === uid ? "border-primary bg-primary/10 text-primary" : "border-border/30 hover:bg-accent/30"
                  }`}
                >
                  {uid}
                </button>
              ))}
            </div>
          )}
          <p className="text-[10px] text-muted-foreground">
            Multi-round UID discovery (SRS UI-F-28): each unprovisioned board replies after a UID- and
            round-nonce-derived backoff, so several new boards resolve without colliding.
          </p>
        </CardContent>
      </Card>

      {/* Step 2: Assign */}
      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-primary" /> Step 2 — Assign
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">
                UID (click a discovered chip above, or type one)
              </Label>
              <Input
                value={uidInput}
                onChange={(e) => setUidInput(e.target.value)}
                placeholder="e.g. A3F2C1D0"
                className="h-8 text-xs font-mono w-40"
              />
            </div>
            <div>
              <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">New NodeID (1–100)</Label>
              <Input
                type="number"
                min={1}
                max={100}
                value={newNodeId}
                onChange={(e) => setNewNodeId(Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                className="h-8 text-xs font-mono w-24"
              />
            </div>
            <Button size="sm" onClick={runAssign} disabled={!effectiveUid || assignState === "sending"}>
              {assignState === "sending" ? "Assigning…" : "Assign NodeID"}
            </Button>
          </div>
          {assignState === "nak" && (
            <div className="flex items-center gap-1.5 text-[10px] text-destructive">
              <AlertTriangle className="h-3 w-3" /> ASSIGN_NAK — {ASSIGN_NAK_REASONS[assignNakReason ?? -1] ?? "unknown reason"}
            </div>
          )}
          {assignState === "timeout" && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-amber-500">No ACK/NAK within 2000 ms.</span>
              <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={runAssign}>Retry</Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Step 3: Verify */}
      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-primary" /> Step 3 — Verify
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!verify ? (
            <p className="text-xs text-muted-foreground">Runs automatically after a successful Assign.</p>
          ) : (
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center gap-2">
                {verify.ackReceived ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" />}
                ASSIGN_ACK received
              </div>
              <div className="flex items-center gap-2">
                {verify.rebooted ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" />}
                Board rebooted (600 ms)
              </div>
              <div className="flex items-center gap-2">
                {verify.onlineConfirmed === true && <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
                {verify.onlineConfirmed === false && <AlertTriangle className="h-3.5 w-3.5 text-destructive" />}
                {verify.onlineConfirmed === null && <Circle className="h-3.5 w-3.5 text-muted-foreground animate-pulse" />}
                Board online with new NodeID
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Factory Reset */}
      <Card className="glass-card border-destructive/20">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-destructive" /> Factory Reset
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-[10px] text-muted-foreground">
            Works even on an already-provisioned board (UI-F-33a). Erases its flash-stored NodeID and
            timing calibration back to firmware defaults — it must be re-discovered and re-assigned afterward.
          </p>
          <div className="flex items-end gap-3">
            <div>
              <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">Target NodeID</Label>
              <Input
                type="number"
                min={1}
                max={100}
                value={resetNodeId}
                onChange={(e) => setResetNodeId(Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                className="h-8 text-xs font-mono w-24"
              />
            </div>
            <Button size="sm" variant="destructive" onClick={runFactoryReset} disabled={resetState === "sending"}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              {resetState === "sending" ? "Resetting…" : "Factory Reset"}
            </Button>
          </div>
          {resetState === "nak" && <p className="text-[10px] text-destructive">RESET_NAK — board rejected the reset.</p>}
          {resetState === "timeout" && <p className="text-[10px] text-amber-500">No ACK/NAK within 2000 ms.</p>}
        </CardContent>
      </Card>

      {/* Provisioning Log */}
      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Provisioning Log</CardTitle>
        </CardHeader>
        <CardContent>
          {provLog.length === 0 ? (
            <p className="text-xs text-muted-foreground">No operations yet.</p>
          ) : (
            <div className="space-y-1 max-h-64 overflow-y-auto">
              {provLog.map((entry, i) => (
                <div key={i} className="flex gap-2 text-[10px] font-mono">
                  <span className="text-muted-foreground shrink-0">{entry.ts}</span>
                  <span>{entry.message}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
