import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  RotateCcw,
  Upload,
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
import { useBoards } from "@/contexts/BoardContext";

/**
 * NodeID Provisioning Wizard — SRS ESS-ENG-SRS-003 §6.9/§7.5 (UI-F-28..UI-F-33a):
 * UID-based discover/assign/factory-reset scheme, not a fixed-address command.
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
 * Step 3 (Verify) reuses the sequencer register channel (0x200+N/0x180+N) — a
 * READ_REQUEST that gets any reply confirms the board answers on its new NodeID.
 *
 * "Label" (Step 2) has no wire representation — it's a local operator-facing
 * name, persisted via BoardContext's board_config (boardName), same field
 * Board Config/Board Control display.
 */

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
// SRS Rev 3.0 UI-F-72/73 — mirror image of DISCOVER: answered only by
// already-provisioned boards (Discover is answered only by unprovisioned
// ones), so a combined Scan Bus can report a real fleet device count that
// doesn't depend on any board's configured heartbeat period.
const CMD_PING = 0xac;
const CMD_PING_RESP = 0xad;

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

interface BulkRow {
  nodeId: number;
  label: string;
}

interface BulkResult extends BulkRow {
  status: "assigned" | "no board found" | "rejected" | "timeout";
}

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

function parseBulkCsv(text: string): BulkRow[] {
  const rows: BulkRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(",").map((c) => c.trim());
    if (cells.length < 1 || !cells[0]) continue;
    const nodeId = parseInt(cells[0], 10);
    if (Number.isNaN(nodeId) || nodeId < 1 || nodeId > 100) continue; // skips header row too
    rows.push({ nodeId, label: cells[1] || "" });
  }
  return rows;
}

const DARK_BTN = "bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900";

export default function Provisioning() {
  const { feed, status: tcpStatus, activeEndpoint, sendMessage } = useTcpStream();
  const { updateConfig } = useBoards();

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
    setProvLog((prev) => [{ ts: new Date().toLocaleTimeString([], { hour12: false }), message }, ...prev].slice(0, 30));
  }, []);

  // ── Step 1: Scan ─────────────────────────────────────────────────────
  const [discovering, setDiscovering] = useState(false);
  const [discoveredUids, setDiscoveredUids] = useState<Map<string, number>>(new Map());
  const discoveredUidsRef = useRef(discoveredUids);
  useEffect(() => { discoveredUidsRef.current = discoveredUids; }, [discoveredUids]);

  const [uidInput, setUidInput] = useState("");
  const uidInputRef = useRef(uidInput);
  useEffect(() => { uidInputRef.current = uidInput; }, [uidInput]);
  const effectiveUid = hexToBytes(uidInput).length === 4 ? uidInput.replace(/[^0-9a-fA-F]/g, "").toUpperCase() : null;

  // ── Scan Bus: Ping (provisioned) + Discover (unprovisioned) ──────────
  // SRS Rev 3.0 UI-F-72/73 — a real fleet device count independent of any
  // board's configured heartbeat period (see BoardControl.tsx's Heartbeat
  // Period control): passively counting 0x280+N alone would miss a board
  // whose period was raised above the passive-listen window.
  const [pingedNodeIds, setPingedNodeIds] = useState<Set<number>>(new Set());
  const pingedNodeIdsRef = useRef(pingedNodeIds);
  useEffect(() => { pingedNodeIdsRef.current = pingedNodeIds; }, [pingedNodeIds]);
  const [scanningBus, setScanningBus] = useState(false);
  const [scanBusResult, setScanBusResult] = useState<{ provisioned: number; unprovisioned: number } | null>(null);

  const runScanBus = useCallback(async () => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    setScanningBus(true);
    setPingedNodeIds(new Set());
    setDiscoveredUids(new Map());
    setUidInput("");
    setScanBusResult(null);
    addProvLog("Scan Bus started — Ping + Discover, 3 rounds, 1 s listen each (UI-F-72/73)");
    for (let round = 1; round <= 3; round++) {
      const nonce = Math.floor(Math.random() * 256);
      await sendMessage(buildFrame(PROV_CMD_ID, [CMD_PING, nonce]));
      await sendMessage(buildFrame(PROV_CMD_ID, [CMD_DISCOVER, nonce]));
      await new Promise((r) => setTimeout(r, 1000));
    }
    setScanningBus(false);
    const provisioned = pingedNodeIdsRef.current.size;
    const unprovisioned = discoveredUidsRef.current.size;
    setScanBusResult({ provisioned, unprovisioned });
    addProvLog(`Scan Bus complete — ${provisioned} provisioned + ${unprovisioned} unprovisioned = ${provisioned + unprovisioned} total`);
  }, [isConnected, sendMessage, addProvLog]);

  const runDiscover = useCallback(async () => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    setDiscovering(true);
    setDiscoveredUids(new Map());
    setUidInput("");
    addProvLog("Scan started — 3 rounds, 1 s listen each (UI-F-28)");
    for (let round = 1; round <= 3; round++) {
      const nonce = Math.floor(Math.random() * 256);
      await sendMessage(buildFrame(PROV_CMD_ID, [CMD_DISCOVER, nonce]));
      await new Promise((r) => setTimeout(r, 1000));
    }
    setDiscovering(false);
    addProvLog(`Scan complete — ${discoveredUidsRef.current.size} board(s) found`);
  }, [isConnected, sendMessage, addProvLog]);

  // ── Step 2: Assign ──────────────────────────────────────────────────
  const [newNodeId, setNewNodeId] = useState(1);
  const [labelInput, setLabelInput] = useState("");
  const [assignState, setAssignState] = useState<AssignState>("idle");
  const [assignNakReason, setAssignNakReason] = useState<number | null>(null);
  const assignWaiterRef = useRef<{ uid: string; newId: number; resolve: (r: "ack" | "nak") => void } | null>(null);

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
    return online;
  }, [sendMessage, addProvLog]);

  // Shared by the manual Assign button and the bulk-provision runner.
  const assignOne = useCallback(async (uid: string, nodeId: number, label: string): Promise<"ack" | "nak" | "timeout"> => {
    setAssignState("sending");
    setAssignNakReason(null);
    setVerify(null);
    const uidBytes = hexToBytes(uid);
    await sendMessage(buildFrame(PROV_CMD_ID, [CMD_ASSIGN, ...uidBytes, nodeId]));
    addProvLog(`Assign NodeID ${nodeId} → UID ${uid} sent`);

    const result = await new Promise<"ack" | "nak" | "timeout">((resolve) => {
      assignWaiterRef.current = { uid, newId: nodeId, resolve: (r) => resolve(r) };
      setTimeout(() => {
        if (assignWaiterRef.current?.uid === uid && assignWaiterRef.current?.newId === nodeId) {
          assignWaiterRef.current = null;
          resolve("timeout");
        }
      }, 2000);
    });

    setAssignState(result);
    if (result === "ack") {
      addProvLog(`ASSIGN_ACK received for NodeID ${nodeId}`);
      if (label.trim()) updateConfig(`Node ${nodeId}`, { boardName: label.trim() });
      await runVerify(nodeId);
    } else if (result === "nak") {
      addProvLog(`ASSIGN_NAK received — ${ASSIGN_NAK_REASONS[assignNakReason ?? -1] ?? "unknown reason"}`);
      toast.error("Assign rejected by board");
    } else {
      addProvLog(`Assign timed out — no ACK/NAK within 2000 ms`);
      toast.warning("No response — retry?");
    }
    return result;
  }, [sendMessage, addProvLog, runVerify, assignNakReason, updateConfig]);

  const runAssign = useCallback(() => {
    if (!effectiveUid) { toast.error("Select a scanned UID or enter one manually (4 bytes / 8 hex digits)"); return; }
    assignOne(effectiveUid, newNodeId, labelInput);
  }, [effectiveUid, newNodeId, labelInput, assignOne]);

  // ── Bulk Provision (CSV) ────────────────────────────────────────────
  const bulkFileInputRef = useRef<HTMLInputElement>(null);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkResults, setBulkResults] = useState<BulkResult[]>([]);

  const runBulkProvision = useCallback(async (rows: BulkRow[]) => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    if (rows.length === 0) { toast.error("CSV has no valid NodeID rows"); return; }
    setBulkRunning(true);
    setBulkResults([]);
    addProvLog(`Bulk provision started — ${rows.length} board(s) queued from CSV`);
    const usedUids = new Set<string>();

    for (const row of rows) {
      addProvLog(`Bulk: scanning for a new board for NodeID ${row.nodeId}${row.label ? ` (${row.label})` : ""}…`);
      await runDiscover();
      const candidate = [...discoveredUidsRef.current.keys()].find((u) => !usedUids.has(u));
      if (!candidate) {
        addProvLog(`Bulk: no unassigned board found for NodeID ${row.nodeId} — skipped`);
        setBulkResults((prev) => [...prev, { ...row, status: "no board found" }]);
        continue;
      }
      usedUids.add(candidate);
      setUidInput(candidate);
      setNewNodeId(row.nodeId);
      setLabelInput(row.label);
      const result = await assignOne(candidate, row.nodeId, row.label);
      setBulkResults((prev) => [...prev, { ...row, status: result === "ack" ? "assigned" : result === "nak" ? "rejected" : "timeout" }]);
    }
    setBulkRunning(false);
    addProvLog("Bulk provision complete");
  }, [isConnected, addProvLog, runDiscover, assignOne]);

  const onBulkFileChosen = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    file.text().then((text) => {
      const rows = parseBulkCsv(text);
      runBulkProvision(rows);
    });
  }, [runBulkProvision]);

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
    const pingedNow = new Set<number>();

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
        } else if (cmd === CMD_PING_RESP && dataBytes.length >= 6) {
          pingedNow.add(dataBytes[5]); // [0xAD][uid0..3][node_id]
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
    if (pingedNow.size > 0) {
      setPingedNodeIds((prev) => {
        const next = new Set(prev);
        for (const nid of pingedNow) next.add(nid);
        return next;
      });
    }
    if (uidsNow.size > 0) {
      const merged = new Set([...discoveredUidsRef.current.keys(), ...uidsNow.keys()]);
      setDiscoveredUids((prev) => {
        const next = new Map(prev);
        for (const [uid, ts] of uidsNow) next.set(uid, ts);
        return next;
      });
      // First (and so-far only) board found this scan — select it automatically
      // instead of making the operator click its chip.
      if (!uidInputRef.current && merged.size === 1) {
        const onlyUid = [...merged][0];
        setUidInput(onlyUid);
        addProvLog(`Board found — UID ${onlyUid} selected for assignment`);
      }
    }
  }, [feed]);

  // ────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex justify-between items-center flex-wrap gap-2">
        <h1 className="text-2xl font-bold tracking-tight">Provisioning Wizard</h1>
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

      {/* Scan Bus — Ping + Discover combined fleet device count (UI-F-72/73) */}
      <Card>
        <CardContent className="p-4 flex flex-wrap items-center gap-3">
          <Button size="sm" variant="outline" onClick={runScanBus} disabled={scanningBus || !isConnected}>
            {scanningBus ? "Scanning bus… (3 s)" : "Scan Bus"}
          </Button>
          <p className="text-xs text-muted-foreground">
            {scanBusResult
              ? `${scanBusResult.provisioned} provisioned + ${scanBusResult.unprovisioned} unprovisioned = ${scanBusResult.provisioned + scanBusResult.unprovisioned} total boards found`
              : "Combines Ping (already-provisioned boards) with Discover (unprovisioned boards) for a device count that doesn't depend on any board's configured heartbeat period."}
          </p>
        </CardContent>
      </Card>

      {/* Steps 1-2-3 */}
      <Card>
        <CardContent className="p-0">
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-border">
            {/* Step 1 — Scan */}
            <div className="p-4 space-y-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Step 1</p>
                <h3 className="text-sm font-semibold">Scan for board</h3>
              </div>
              <Button size="sm" className={DARK_BTN} onClick={runDiscover} disabled={discovering || !isConnected}>
                {discovering ? "Scanning… (3 s)" : "Scan"}
              </Button>
              {discoveredUids.size === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {discovering ? "Listening for unprovisioned boards…" : "No unprovisioned board detected"}
                </p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {[...discoveredUids.keys()].map((uid) => {
                    const isSelected = uidInput === uid;
                    return (
                      <button
                        key={uid}
                        onClick={() => setUidInput(uid)}
                        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-mono transition-colors ${
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground shadow-sm"
                            : "border-border hover:bg-accent/40"
                        }`}
                      >
                        {isSelected && <CheckCircle2 className="h-3 w-3" />}
                        {uid}
                      </button>
                    );
                  })}
                </div>
              )}
              {effectiveUid && (
                <p className="text-[10px] text-success flex items-center gap-1">
                  <CheckCircle2 className="h-3 w-3" /> Selected for assignment: {effectiveUid}
                </p>
              )}
            </div>

            {/* Step 2 — Assign */}
            <div className="p-4 space-y-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Step 2</p>
                <h3 className="text-sm font-semibold">Assign Node</h3>
              </div>
              <div className="space-y-2">
                <div>
                  <Label className="text-[10px] text-muted-foreground mb-1 block">Available NodeID</Label>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    value={newNodeId}
                    onChange={(e) => setNewNodeId(Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                    className="h-8 text-xs font-mono"
                  />
                </div>
                <div>
                  <Label className="text-[10px] text-muted-foreground mb-1 block">Label</Label>
                  <Input
                    value={labelInput}
                    onChange={(e) => setLabelInput(e.target.value)}
                    placeholder={`Loom-${newNodeId}`}
                    className="h-8 text-xs"
                  />
                </div>
              </div>
              <Button size="sm" className={DARK_BTN} onClick={runAssign} disabled={!effectiveUid || assignState === "sending"}>
                {assignState === "sending" ? "Assigning…" : "Assign NodeID"}
              </Button>
              {assignState === "nak" && (
                <div className="flex items-center gap-1.5 text-[10px] text-destructive">
                  <AlertTriangle className="h-3 w-3" /> Rejected — {ASSIGN_NAK_REASONS[assignNakReason ?? -1] ?? "unknown reason"}
                </div>
              )}
              {assignState === "timeout" && (
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-amber-600">No response within 2000 ms.</span>
                  <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={runAssign}>Retry</Button>
                </div>
              )}
            </div>

            {/* Step 3 — Verify */}
            <div className="p-4 space-y-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Step 3</p>
                <h3 className="text-sm font-semibold">Verify</h3>
              </div>
              {!verify ? (
                <p className="text-xs text-muted-foreground">Runs automatically after a successful assign.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="flex items-center gap-2">
                    {verify.ackReceived ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" />}
                    ACK received
                  </div>
                  <div className="flex items-center gap-2">
                    {verify.rebooted ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <Circle className="h-3.5 w-3.5 text-muted-foreground" />}
                    Board rebooted
                  </div>
                  <div className="flex items-center gap-2">
                    {verify.onlineConfirmed === true && <CheckCircle2 className="h-3.5 w-3.5 text-success" />}
                    {verify.onlineConfirmed === false && <AlertTriangle className="h-3.5 w-3.5 text-destructive" />}
                    {verify.onlineConfirmed === null && <Circle className="h-3.5 w-3.5 text-muted-foreground animate-pulse" />}
                    Board online
                  </div>
                </div>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Bulk Provision (CSV) */}
      <div className="flex items-center gap-3">
        <input ref={bulkFileInputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={onBulkFileChosen} />
        <Button
          size="sm"
          variant="outline"
          onClick={() => bulkFileInputRef.current?.click()}
          disabled={bulkRunning || !isConnected}
        >
          <Upload className="mr-1.5 h-3.5 w-3.5" />
          {bulkRunning ? "Bulk provisioning…" : "Bulk Provision (CSV)"}
        </Button>
        <span className="text-[11px] text-muted-foreground">CSV columns: NodeID, Label — one unprovisioned board per row, scanned sequentially</span>
      </div>
      {bulkResults.length > 0 && (
        <Card>
          <CardContent className="p-3 space-y-1">
            {bulkResults.map((r, i) => (
              <div key={i} className="flex items-center gap-2 text-[11px] font-mono">
                {r.status === "assigned" ? (
                  <CheckCircle2 className="h-3 w-3 text-success shrink-0" />
                ) : (
                  <AlertTriangle className="h-3 w-3 text-destructive shrink-0" />
                )}
                <span>NodeID {r.nodeId}{r.label ? ` (${r.label})` : ""} — {r.status}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Factory Reset */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Factory Reset</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-[11px] text-muted-foreground">
            Works even on an already-provisioned board (UI-F-33a). Erases its flash-stored NodeID and
            timing calibration back to firmware defaults — it must be re-discovered and re-assigned afterward.
          </p>
          <div className="flex items-end gap-3">
            <div>
              <Label className="text-[10px] text-muted-foreground mb-1 block">Target NodeID</Label>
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
          {resetState === "nak" && <p className="text-[10px] text-destructive">Rejected — board NAK'd the reset.</p>}
          {resetState === "timeout" && <p className="text-[10px] text-amber-600">No response within 2000 ms.</p>}
        </CardContent>
      </Card>

      {/* Operations Log */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Operations Log</CardTitle>
        </CardHeader>
        <CardContent>
          {provLog.length === 0 ? (
            <p className="text-xs text-muted-foreground">System ready.</p>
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
