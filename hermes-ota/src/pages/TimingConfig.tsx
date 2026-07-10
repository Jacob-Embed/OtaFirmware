import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  CircleDot,
  Cpu,
  Download,
  HelpCircle,
  Loader2,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Upload,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { useTcpStream } from "@/hooks/useTcpStream";
import { formatEndpoint } from "@/contexts/TcpContext";

/**
 * Timing Configuration Screen
 *
 * Implements SRS ESS-ENG-SRS-003 §6.5 / §7.4 — read/write of registers 3–8
 * (cutter_delay, tailend_delay, threading_on, suction_off, yb_delay, ack_delay)
 * per board and channel.
 *
 *   Per-Board panel : NodeID + channel select, 6 register editors with
 *                     ✓ Saved / ● Modified / ? Unknown badges, Read All / Write All.
 *   Bulk panel      : multi-select boards, channel select, per-register
 *                     checkboxes + values, Write Bulk with sequence-active gate.
 *
 * Wire protocol (SRS §9.2):
 *   TX 0x200+N : [ch][reg][cmd][val_hi][val_lo][0][0][0]
 *   RX 0x180+N : [ch][reg][cmd][val_hi][val_lo][0][0][0]  cmd=0x03 READ_RESPONSE
 */

// ────────────────────────────────────────────────────────────────────────────
// Protocol constants
// ────────────────────────────────────────────────────────────────────────────

const CAN_TX_BASE     = 0x200;
const CAN_RX_BASE     = 0x180;
const CAN_RX_MAX      = 0x1E4;
const INPUT_RX_BASE   = 0x280;
const INPUT_RX_MAX    = 0x2E4;

const ONLINE_WINDOW_MS = 800;

const CMD_WRITE         = 0x01;
const CMD_READ_REQUEST  = 0x02;
const CMD_READ_RESPONSE = 0x03;
const CMD_EVENT         = 0x04;

const REG_SEQ_CMD = 0x01;
const REG_FLAG    = 0x02;

const REG_DEFS = [
  { id: 3, name: "cutter_delay",  label: "Cutter Delay"  },
  { id: 4, name: "tailend_delay", label: "Tailend Delay" },
  { id: 5, name: "threading_on",  label: "Threading ON"  },
  { id: 6, name: "suction_off",   label: "Suction OFF"   },
  { id: 7, name: "yb_delay",      label: "YB Delay"      },
  { id: 8, name: "ack_delay",     label: "ACK Delay"     },
] as const;

const REG_IDS = REG_DEFS.map((r) => r.id);
const REG_MIN = 0;
const REG_MAX = 600;          // SRS UI-F-23: ×10 ms units, range 0–600
const READ_GAP_MS  = 5;       // UI-F-21
const WRITE_GAP_MS = 2;       // UI-F-22
const VERIFY_TIMEOUT_MS = 600;

const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J5"  },
  { id: 3, label: "J7"  },
];

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

type RegStatus = "unknown" | "saved" | "modified";

interface RegState {
  value: number;        // current spinner value (what would be written)
  savedValue: number;   // value last confirmed by READ_RESPONSE
  status: RegStatus;
  invalid: boolean;     // out-of-range flag for UI-F-23 red border
}

type RegKey = string; // `${nid}/${ch}/${reg}`

const keyOf = (nid: number, ch: number, reg: number): RegKey =>
  `${nid}/${ch}/${reg}`;

const blankReg = (): RegState => ({
  value: 0,
  savedValue: 0,
  status: "unknown",
  invalid: false,
});

interface BulkResult {
  nodeId: number;
  ok: boolean;
  detail: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Frame helpers
// ────────────────────────────────────────────────────────────────────────────

function buildFrame(
  nodeId: number,
  channel: number,
  reg: number,
  cmd: number,
  value: number,
): string {
  const id = (CAN_TX_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const hi = (value >> 8) & 0xFF;
  const lo = value & 0xFF;
  const bytes = [channel & 0xFF, reg & 0xFF, cmd & 0xFF, hi, lo, 0x00, 0x00, 0x00];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

const buildReadFrame  = (nid: number, ch: number, reg: number) =>
  buildFrame(nid, ch, reg, CMD_READ_REQUEST, 0);
const buildWriteFrame = (nid: number, ch: number, reg: number, value: number) =>
  buildFrame(nid, ch, reg, CMD_WRITE, value);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const channelLabel = (ch: number) =>
  CHANNELS.find((c) => c.id === ch)?.label ?? `ch${ch}`;
const regLabel = (reg: number) =>
  REG_DEFS.find((r) => r.id === reg)?.label ?? `reg${reg}`;

// ────────────────────────────────────────────────────────────────────────────
// Page
// ────────────────────────────────────────────────────────────────────────────

export default function TimingConfig() {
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

  // ── Register state, keyed by `${nid}/${ch}/${reg}` ──────────────────
  const [regs, setRegs] = useState<Map<RegKey, RegState>>(new Map());

  // ── Auto-discovery + online tracking (same approach as SequenceControl) ──
  const [discoveredIds, setDiscoveredIds] = useState<Set<number>>(new Set());
  const [lastSeenByNode, setLastSeenByNode] = useState<Map<number, number>>(new Map());
  // Any-channel "sequence active" per board for UI-F-26 bulk gate.
  const [activeNodes, setActiveNodes] = useState<Map<number, Set<number>>>(new Map());

  // Manual NodeID fallback for boards not yet on the wire.
  const [fleetText, setFleetText] = useState("");
  const manualIds = useMemo(() => {
    const set = new Set<number>();
    for (const raw of fleetText.split(/[\s,]+/)) {
      const n = parseInt(raw, 10);
      if (!Number.isNaN(n) && n >= 1 && n <= 100) set.add(n);
    }
    return set;
  }, [fleetText]);

  const fleetIds = useMemo(() => {
    const set = new Set<number>(discoveredIds);
    for (const n of manualIds) set.add(n);
    return [...set].sort((a, b) => a - b);
  }, [discoveredIds, manualIds]);

  // 2 Hz heartbeat so online window slides.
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
  }, [lastSeenByNode]);

  // ── Per-Board selection ────────────────────────────────────────────
  const [selectedNode, setSelectedNode] = useState<number>(1);
  const [selectedCh,   setSelectedCh]   = useState<number>(0);

  useEffect(() => {
    if (fleetIds.length === 0) return;
    if (!fleetIds.includes(selectedNode)) setSelectedNode(fleetIds[0]);
  }, [fleetIds, selectedNode]);

  // ── Bulk panel state ───────────────────────────────────────────────
  const [bulkSelected, setBulkSelected]   = useState<Set<number>>(new Set());
  const [bulkChannel,  setBulkChannel]    = useState<number>(0);
  const [bulkRegs,     setBulkRegs]       = useState<Record<number, boolean>>(
    () => Object.fromEntries(REG_IDS.map((r) => [r, true])),
  );
  const [bulkValues,   setBulkValues]     = useState<Record<number, string>>(
    () => Object.fromEntries(REG_IDS.map((r) => [r, ""])),
  );
  const [bulkRunning,  setBulkRunning]    = useState(false);
  const [bulkProgress, setBulkProgress]   = useState({ done: 0, total: 0 });
  const [bulkResults,  setBulkResults]    = useState<BulkResult[]>([]);

  // ── RX frame parser ────────────────────────────────────────────────
  //
  // NOTE: TcpContext caps `feed` at 100 entries via `[...prev.slice(-99), rx]`
  // — a FIFO shift, not append-only growth. Tracking "already processed" by
  // array INDEX breaks the instant the buffer fills: index 99 stays "already
  // seen" forever even though the array keeps shifting new frames into that
  // slot, silently freezing discovery/liveness. Track by frame TIMESTAMP
  // instead — a property of the frame's content, unaffected by the array
  // reshuffling underneath it.
  const lastProcessedTsRef = useRef(0);
  useEffect(() => {
    if (feed.length === 0) return;

    const seenNodes = new Map<number, number>();
    const regUpdates: { nid: number; ch: number; reg: number; value: number }[] = [];
    const seqStateUpdates: { nid: number; ch: number; reg: number; value: number }[] = [];
    let maxTs = lastProcessedTsRef.current;

    for (const f of feed) {
      if (f.type !== "rx") continue;
      const frameTs = new Date(f.timestamp).getTime() || 0;
      if (frameTs <= lastProcessedTsRef.current) continue;
      if (frameTs > maxTs) maxTs = frameTs;

      let text = f.message;
      if (f.raw) {
        const bytes: number[] = [];
        for (let k = 0; k < f.raw.length; k += 2) {
          bytes.push(parseInt(f.raw.slice(k, k + 2), 16));
        }
        text = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
      }

      for (const line of text.split(/[\r\n]+/).filter((l) => l.trim())) {
        const h = line.indexOf("#");
        if (h === -1) continue;
        const canId = parseInt(line.slice(0, h).trim(), 16);
        if (Number.isNaN(canId)) continue;

        // Discovery — any frame on 0x180+N or 0x280+N.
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

        // Only sequencer band carries the register frame layout.
        if (canId < CAN_RX_BASE + 1 || canId > CAN_RX_MAX) continue;
        const nodeId = canId - CAN_RX_BASE;

        const dataStr = line.slice(h + 1).trim();
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) {
          dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        }
        if (dataBytes.length < 5) continue;

        const ch  = dataBytes[0];
        const reg = dataBytes[1];
        const cmd = dataBytes[2];
        const val = (dataBytes[3] << 8) | dataBytes[4];

        if (cmd === CMD_READ_RESPONSE && (REG_IDS as readonly number[]).includes(reg)) {
          regUpdates.push({ nid: nodeId, ch, reg, value: val });
        } else if (cmd === CMD_EVENT) {
          seqStateUpdates.push({ nid: nodeId, ch, reg, value: val });
        }
      }
    }
    lastProcessedTsRef.current = maxTs;

    if (seenNodes.size > 0) {
      setDiscoveredIds((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const nid of seenNodes.keys()) {
          if (!next.has(nid)) { next.add(nid); changed = true; }
        }
        return changed ? next : prev;
      });
      setLastSeenByNode((prev) => {
        const next = new Map(prev);
        for (const [nid, ts] of seenNodes) next.set(nid, ts);
        return next;
      });
    }

    if (regUpdates.length > 0) {
      setRegs((prev) => {
        const next = new Map(prev);
        for (const u of regUpdates) {
          const k = keyOf(u.nid, u.ch, u.reg);
          const cur = next.get(k) ?? blankReg();
          // Always update savedValue from board response. If the operator hasn't
          // touched the field yet (unknown OR equal to old saved value), pull
          // the new value into the spinner too. Otherwise preserve their edit
          // and reflect modified state.
          const operatorEdit = cur.status === "modified" && cur.value !== cur.savedValue;
          const newValue = operatorEdit ? cur.value : u.value;
          const status: RegStatus = operatorEdit && newValue !== u.value ? "modified" : "saved";
          next.set(k, {
            value: newValue,
            savedValue: u.value,
            status,
            invalid: newValue < REG_MIN || newValue > REG_MAX,
          });
        }
        return next;
      });
    }

    if (seqStateUpdates.length > 0) {
      setActiveNodes((prev) => {
        const next = new Map(prev);
        for (const u of seqStateUpdates) {
          const set = new Set(next.get(u.nid) ?? []);
          // seq_cmd EVENT: 1=start, 0=complete
          if (u.reg === REG_SEQ_CMD) {
            if (u.value === 1) set.add(u.ch);
            else set.delete(u.ch);
          }
          // flag EVENT: 2=mid-abort → also clears running
          if (u.reg === REG_FLAG && u.value === 2) set.delete(u.ch);
          if (set.size === 0) next.delete(u.nid);
          else next.set(u.nid, set);
        }
        return next;
      });
    }
  }, [feed]);

  // ── Per-board register accessors ────────────────────────────────────
  const getReg = useCallback(
    (nid: number, ch: number, reg: number): RegState =>
      regs.get(keyOf(nid, ch, reg)) ?? blankReg(),
    [regs],
  );

  const updateRegLocal = useCallback(
    (nid: number, ch: number, reg: number, raw: string) => {
      const trimmed = raw.trim();
      const parsed = trimmed === "" ? NaN : Number(trimmed);
      setRegs((prev) => {
        const next = new Map(prev);
        const k = keyOf(nid, ch, reg);
        const cur = next.get(k) ?? blankReg();
        const value = Number.isFinite(parsed) ? Math.trunc(parsed) : cur.value;
        const invalid =
          !Number.isFinite(parsed) ||
          parsed < REG_MIN || parsed > REG_MAX ||
          !Number.isInteger(parsed);
        const status: RegStatus =
          cur.status === "unknown" && cur.savedValue === 0 && value === cur.savedValue
            ? "unknown"
            : value === cur.savedValue
              ? "saved"
              : "modified";
        next.set(k, { value, savedValue: cur.savedValue, status, invalid });
        return next;
      });
    },
    [],
  );

  // ── Send helpers ────────────────────────────────────────────────────
  const sendOne = useCallback(
    async (frame: string): Promise<boolean> => {
      try {
        await sendMessage(frame);
        return true;
      } catch {
        return false;
      }
    },
    [sendMessage],
  );

  const readOne = useCallback(
    (nid: number, ch: number, reg: number) => sendOne(buildReadFrame(nid, ch, reg)),
    [sendOne],
  );
  const writeOne = useCallback(
    (nid: number, ch: number, reg: number, value: number) =>
      sendOne(buildWriteFrame(nid, ch, reg, value)),
    [sendOne],
  );

  // ── Per-Board actions (UI-F-21, UI-F-22) ────────────────────────────
  const onReadAll = useCallback(async () => {
    if (!isConnected) return toast.error("CAN not connected");
    let ok = 0;
    for (const reg of REG_IDS) {
      if (await readOne(selectedNode, selectedCh, reg)) ok++;
      await sleep(READ_GAP_MS);
    }
    toast.success(`Read All — ${ok}/${REG_IDS.length} requests sent`, {
      description: `Node ${selectedNode} · ${channelLabel(selectedCh)}`,
    });
  }, [isConnected, readOne, selectedNode, selectedCh]);

  const onWriteAll = useCallback(async () => {
    if (!isConnected) return toast.error("CAN not connected");
    // UI-F-23: never transmit out-of-range values.
    const invalidRegs = REG_IDS.filter((reg) => {
      const r = getReg(selectedNode, selectedCh, reg);
      return r.invalid || r.value < REG_MIN || r.value > REG_MAX;
    });
    if (invalidRegs.length > 0) {
      return toast.error("Cannot write — invalid register value", {
        description: `Out of range (${REG_MIN}–${REG_MAX}): ${invalidRegs.map(regLabel).join(", ")}`,
      });
    }
    let sent = 0;
    for (const reg of REG_IDS) {
      const r = getReg(selectedNode, selectedCh, reg);
      if (await writeOne(selectedNode, selectedCh, reg, r.value)) sent++;
      await sleep(WRITE_GAP_MS);
    }
    // Verification reads (UI-F-22)
    await sleep(VERIFY_TIMEOUT_MS);
    for (const reg of REG_IDS) {
      await readOne(selectedNode, selectedCh, reg);
      await sleep(READ_GAP_MS);
    }
    toast.success(`Write All — ${sent}/${REG_IDS.length} sent`, {
      description: `Node ${selectedNode} · ${channelLabel(selectedCh)} · verify reads queued`,
    });
  }, [isConnected, getReg, writeOne, readOne, selectedNode, selectedCh]);

  // ── Bulk actions (UI-F-25, UI-F-26) ────────────────────────────────
  const toggleBulkBoard = useCallback((nid: number) => {
    setBulkSelected((prev) => {
      const next = new Set(prev);
      if (next.has(nid)) next.delete(nid);
      else next.add(nid);
      return next;
    });
  }, []);

  const bulkSelectAllOnline = useCallback(() => {
    setBulkSelected(new Set(onlineIds));
  }, [onlineIds]);
  const bulkClear = useCallback(() => setBulkSelected(new Set()), []);

  const onBulkWrite = useCallback(async () => {
    if (!isConnected) return toast.error("CAN not connected");
    const boards = [...bulkSelected].sort((a, b) => a - b);
    if (boards.length === 0) return toast.error("Select at least one board");

    const regsToWrite = REG_IDS.filter((r) => bulkRegs[r]);
    if (regsToWrite.length === 0) return toast.error("Select at least one register");

    // Validate all values (UI-F-23)
    const invalid = regsToWrite.filter((r) => {
      const v = Number((bulkValues[r] ?? "").trim());
      return !Number.isFinite(v) || !Number.isInteger(v) || v < REG_MIN || v > REG_MAX;
    });
    if (invalid.length > 0) {
      return toast.error("Invalid bulk values", {
        description: `Out of range (${REG_MIN}–${REG_MAX}): ${invalid.map(regLabel).join(", ")}`,
      });
    }

    // UI-F-26: block if any target board has an active sequence
    const conflicts = boards.filter((n) => (activeNodes.get(n)?.size ?? 0) > 0);
    if (conflicts.length > 0) {
      return toast.error("Bulk write blocked — active sequences", {
        description: `Stop sequences on: ${conflicts.join(", ")}`,
      });
    }

    const valuesByReg: Record<number, number> = {};
    for (const r of regsToWrite) valuesByReg[r] = Number(bulkValues[r]);

    setBulkRunning(true);
    setBulkResults([]);
    setBulkProgress({ done: 0, total: boards.length });

    const results: BulkResult[] = [];
    for (let i = 0; i < boards.length; i++) {
      const nid = boards[i];
      let allOk = true;
      const failed: number[] = [];
      for (const reg of regsToWrite) {
        const ok = await writeOne(nid, bulkChannel, reg, valuesByReg[reg]);
        if (!ok) { allOk = false; failed.push(reg); }
        await sleep(WRITE_GAP_MS);
      }
      // Trigger read-back so the per-Board panel reflects the new state next
      // time the operator inspects this node.
      for (const reg of regsToWrite) {
        await readOne(nid, bulkChannel, reg);
        await sleep(READ_GAP_MS);
      }
      results.push({
        nodeId: nid,
        ok: allOk,
        detail: allOk
          ? `Wrote ${regsToWrite.length} regs · ${channelLabel(bulkChannel)}`
          : `Failed: ${failed.map(regLabel).join(", ")}`,
      });
      setBulkResults([...results]);
      setBulkProgress({ done: i + 1, total: boards.length });
    }
    setBulkRunning(false);
    const okCount = results.filter((r) => r.ok).length;
    toast.success(`Bulk write complete — ${okCount}/${boards.length} OK`);
  }, [
    isConnected, bulkSelected, bulkRegs, bulkValues, bulkChannel,
    activeNodes, writeOne, readOne,
  ]);

  // ── CSV Import (UI-F-27) ───────────────────────────────────────────
  // Expected columns: NodeID,Channel,cutter_delay,tailend_delay,threading_on,suction_off,yb_delay,ack_delay
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onImportClick = useCallback(() => fileInputRef.current?.click(), []);

  const onImportCsv = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-import of same file
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      return toast.error("CSV is empty or has no data rows");
    }
    const header = lines[0].split(",").map((c) => c.trim().toLowerCase());
    const colIdx = (name: string) => header.indexOf(name);
    const iNode = colIdx("nodeid");
    const iCh   = colIdx("channel");
    if (iNode < 0 || iCh < 0) {
      return toast.error("CSV header must include NodeID,Channel,...");
    }
    const regCol: Record<number, number> = {};
    for (const def of REG_DEFS) regCol[def.id] = colIdx(def.name);

    // Use the FIRST data row to pre-populate bulk values; collect distinct NodeIDs
    const boards = new Set<number>();
    let channel: number | null = null;
    const valsByReg: Record<number, string> = {};
    for (let r = 1; r < lines.length; r++) {
      const cells = lines[r].split(",").map((c) => c.trim());
      const nid = parseInt(cells[iNode], 10);
      if (Number.isNaN(nid) || nid < 1 || nid > 100) continue;
      boards.add(nid);
      if (channel === null) {
        const c = parseInt(cells[iCh], 10);
        if (!Number.isNaN(c) && c >= 0 && c <= 3) channel = c;
        for (const def of REG_DEFS) {
          if (regCol[def.id] >= 0) valsByReg[def.id] = cells[regCol[def.id]] ?? "";
        }
      }
    }
    if (boards.size === 0) return toast.error("No valid NodeIDs in CSV");
    setBulkSelected(new Set(boards));
    if (channel !== null) setBulkChannel(channel);
    setBulkValues((prev) => ({ ...prev, ...valsByReg }));
    setBulkRegs((prev) => {
      const next = { ...prev };
      for (const def of REG_DEFS) next[def.id] = regCol[def.id] >= 0;
      return next;
    });
    toast.success("CSV imported", {
      description: `${boards.size} boards · ${channel !== null ? channelLabel(channel) : "channel ?"}`,
    });
  }, []);

  // ── Render helpers ────────────────────────────────────────────────
  const statusBadge = (s: RegStatus, invalid: boolean) => {
    if (invalid) {
      return (
        <Badge variant="outline" className="gap-1 border-red-500/40 text-red-400 bg-red-500/5">
          <AlertTriangle className="h-3 w-3" /> Invalid
        </Badge>
      );
    }
    if (s === "saved") {
      return (
        <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-400 bg-emerald-500/5">
          <CheckCircle2 className="h-3 w-3" /> Saved
        </Badge>
      );
    }
    if (s === "modified") {
      return (
        <Badge variant="outline" className="gap-1 border-amber-500/40 text-amber-400 bg-amber-500/5">
          <CircleDot className="h-3 w-3" /> Modified
        </Badge>
      );
    }
    return (
      <Badge variant="outline" className="gap-1 border-muted-foreground/40 text-muted-foreground">
        <HelpCircle className="h-3 w-3" /> Unknown
      </Badge>
    );
  };

  const nodeBadge = (nid: number) => {
    const online = onlineIds.has(nid);
    const active = (activeNodes.get(nid)?.size ?? 0) > 0;
    return (
      <span className="inline-flex items-center gap-1 text-[10px] font-mono">
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            online ? "bg-emerald-400" : "bg-muted-foreground/40"
          }`}
        />
        {nid}
        {active && <span className="text-amber-400">●</span>}
      </span>
    );
  };

  // ────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4 p-4 max-w-[1400px] mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <SlidersHorizontal className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-xl font-bold tracking-tight">Timing Configuration</h1>
            <p className="text-xs text-muted-foreground">
              SRS §6.5 / §7.4 — Reg 3–8 per board &amp; channel · units ×10 ms · range 0–600
            </p>
          </div>
        </div>
        <Badge
          variant="outline"
          className={
            isConnected
              ? "gap-1 border-emerald-500/40 text-emerald-400"
              : "gap-1 border-red-500/40 text-red-400"
          }
        >
          {isConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
          {isConnected ? endpointLabel || "CAN" : "Disconnected"}
        </Badge>
      </div>

      {/* NodeID list */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Cpu className="h-4 w-4" /> Fleet · Discovered {discoveredIds.size} ·
            Online {onlineIds.size}/{fleetIds.length}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex flex-wrap gap-1">
            {fleetIds.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                Waiting for board traffic on 0x180+N or 0x280+N…
              </span>
            ) : (
              fleetIds.map((nid) => (
                <button
                  key={nid}
                  onClick={() => setSelectedNode(nid)}
                  className={`px-2 py-1 rounded text-xs font-mono border transition-colors ${
                    selectedNode === nid
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border hover:bg-accent/40"
                  }`}
                >
                  {nodeBadge(nid)}
                </button>
              ))
            )}
          </div>
          <div className="flex items-center gap-2">
            <Label className="text-[10px] uppercase tracking-widest text-muted-foreground shrink-0">
              Manual IDs
            </Label>
            <Input
              value={fleetText}
              onChange={(e) => setFleetText(e.target.value)}
              placeholder="e.g. 1,2,5  (fallback when board hasn't transmitted yet)"
              className="h-8 text-xs font-mono"
            />
          </div>
        </CardContent>
      </Card>

      {/* Per-Board Editor */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Per-Board Register Editor</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div>
              <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">
                NodeID
              </Label>
              <Select
                value={String(selectedNode)}
                onValueChange={(v) => setSelectedNode(Number(v))}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {fleetIds.length === 0 ? (
                    <SelectItem value="1">1</SelectItem>
                  ) : (
                    fleetIds.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        Node {n} {onlineIds.has(n) ? "●" : ""}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">
                Channel
              </Label>
              <Select
                value={String(selectedCh)}
                onValueChange={(v) => setSelectedCh(Number(v))}
              >
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.label} (ch{c.id})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="md:col-span-2 flex gap-2 justify-end">
              <Button
                onClick={onReadAll}
                disabled={!isConnected}
                variant="outline"
                size="sm"
                className="gap-1"
              >
                <RefreshCw className="h-3 w-3" /> Read All
              </Button>
              <Button
                onClick={onWriteAll}
                disabled={!isConnected}
                size="sm"
                className="gap-1"
              >
                <Save className="h-3 w-3" /> Write All to Board
              </Button>
            </div>
          </div>

          {(activeNodes.get(selectedNode)?.size ?? 0) > 0 && (
            <div className="rounded border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-300 flex items-center gap-2">
              <AlertTriangle className="h-3 w-3" />
              Node {selectedNode} has an active sequence on channel(s){" "}
              {[...(activeNodes.get(selectedNode) ?? [])].map(channelLabel).join(", ")}.
              Board defers timing writes until idle (SRS C-06).
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {REG_DEFS.map((def) => {
              const r = getReg(selectedNode, selectedCh, def.id);
              return (
                <div key={def.id} className="rounded border border-border bg-card p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-medium">{def.label}</div>
                      <div className="text-[10px] font-mono text-muted-foreground">
                        Reg {def.id} · {def.name}
                      </div>
                    </div>
                    {statusBadge(r.status, r.invalid)}
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      min={REG_MIN}
                      max={REG_MAX}
                      step={1}
                      value={r.value}
                      onChange={(e) =>
                        updateRegLocal(selectedNode, selectedCh, def.id, e.target.value)
                      }
                      className={`h-8 text-xs font-mono ${
                        r.invalid ? "border-red-500 focus-visible:ring-red-500" : ""
                      }`}
                      title={r.invalid ? `Value must be ${REG_MIN}–${REG_MAX}` : undefined}
                    />
                    <span className="text-[10px] font-mono text-muted-foreground whitespace-nowrap">
                      = {r.value * 10} ms
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Bulk Configuration */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between gap-2">
            <span>Bulk Configuration</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={onImportCsv}
              className="hidden"
            />
            <Button
              onClick={onImportClick}
              variant="outline"
              size="sm"
              className="gap-1"
            >
              <Upload className="h-3 w-3" /> Import CSV
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {/* Board multi-select */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">
                  Target Boards ({bulkSelected.size})
                </Label>
                <div className="flex gap-1">
                  <Button onClick={bulkSelectAllOnline} size="sm" variant="ghost" className="h-6 text-[10px]">
                    All Online
                  </Button>
                  <Button onClick={bulkClear} size="sm" variant="ghost" className="h-6 text-[10px]">
                    Clear
                  </Button>
                </div>
              </div>
              <ScrollArea className="h-40 rounded border border-border">
                <div className="p-2 grid grid-cols-3 gap-1">
                  {fleetIds.length === 0 ? (
                    <span className="col-span-3 text-xs text-muted-foreground p-2">
                      No boards yet.
                    </span>
                  ) : (
                    fleetIds.map((nid) => {
                      const checked = bulkSelected.has(nid);
                      const online = onlineIds.has(nid);
                      const active = (activeNodes.get(nid)?.size ?? 0) > 0;
                      return (
                        <label
                          key={nid}
                          className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-mono cursor-pointer border ${
                            checked
                              ? "border-primary bg-primary/10"
                              : "border-transparent hover:bg-accent/30"
                          }`}
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleBulkBoard(nid)}
                            className="h-3 w-3"
                          />
                          <span className="flex items-center gap-1">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                online ? "bg-emerald-400" : "bg-muted-foreground/40"
                              }`}
                            />
                            {nid}
                            {active && <span className="text-amber-400">●</span>}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </ScrollArea>
            </div>

            {/* Channel + Registers */}
            <div className="space-y-2 lg:col-span-2">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-[10px] uppercase tracking-widest text-muted-foreground">
                    Channel
                  </Label>
                  <Select
                    value={String(bulkChannel)}
                    onValueChange={(v) => setBulkChannel(Number(v))}
                  >
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CHANNELS.map((c) => (
                        <SelectItem key={c.id} value={String(c.id)}>
                          {c.label} (ch{c.id})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-end justify-end">
                  <Button
                    onClick={onBulkWrite}
                    disabled={!isConnected || bulkRunning}
                    size="sm"
                    className="gap-1"
                  >
                    {bulkRunning ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Save className="h-3 w-3" />
                    )}
                    Write Bulk
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {REG_DEFS.map((def) => {
                  const raw = bulkValues[def.id] ?? "";
                  const n = Number(raw);
                  const invalid =
                    raw !== "" &&
                    (!Number.isFinite(n) || !Number.isInteger(n) || n < REG_MIN || n > REG_MAX);
                  return (
                    <div key={def.id} className="rounded border border-border p-2 space-y-1">
                      <label className="flex items-center gap-2 text-[11px]">
                        <Checkbox
                          checked={!!bulkRegs[def.id]}
                          onCheckedChange={(v) =>
                            setBulkRegs((p) => ({ ...p, [def.id]: !!v }))
                          }
                        />
                        <span className="font-medium">{def.label}</span>
                        <span className="font-mono text-muted-foreground">r{def.id}</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number"
                          min={REG_MIN}
                          max={REG_MAX}
                          step={1}
                          value={raw}
                          onChange={(e) =>
                            setBulkValues((p) => ({ ...p, [def.id]: e.target.value }))
                          }
                          disabled={!bulkRegs[def.id]}
                          placeholder="0–600"
                          className={`h-7 text-xs font-mono ${
                            invalid ? "border-red-500 focus-visible:ring-red-500" : ""
                          }`}
                          title={invalid ? `Value must be ${REG_MIN}–${REG_MAX}` : undefined}
                        />
                        <span className="text-[10px] font-mono text-muted-foreground whitespace-nowrap">
                          {Number.isFinite(n) && !invalid && raw !== "" ? `${n * 10} ms` : ""}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Progress + results */}
          {(bulkRunning || bulkResults.length > 0) && (
            <div className="space-y-2 pt-2 border-t border-border">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">
                  Progress · {bulkProgress.done}/{bulkProgress.total}
                </span>
                <span className="text-muted-foreground">
                  {bulkResults.filter((r) => r.ok).length} OK ·{" "}
                  {bulkResults.filter((r) => !r.ok).length} Failed
                </span>
              </div>
              <Progress
                value={bulkProgress.total === 0 ? 0 : (bulkProgress.done / bulkProgress.total) * 100}
                className="h-2"
              />
              {bulkResults.length > 0 && (
                <ScrollArea className="h-28 rounded border border-border">
                  <div className="p-2 space-y-1">
                    {bulkResults.map((r) => (
                      <div
                        key={r.nodeId}
                        className="flex items-center gap-2 text-[11px] font-mono"
                      >
                        {r.ok ? (
                          <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Circle className="h-3 w-3 text-red-400 fill-red-400" />
                        )}
                        <span className="w-12">Node {r.nodeId}</span>
                        <span className={r.ok ? "text-muted-foreground" : "text-red-300"}>
                          {r.detail}
                        </span>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Wire reference */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs text-muted-foreground">
            Wire reference (SRS §9.2 / §9.3)
          </CardTitle>
        </CardHeader>
        <CardContent className="text-[11px] font-mono text-muted-foreground space-y-1">
          <div>
            WRITE  ID=0x200+N  data=[ch][reg][0x01][val_hi][val_lo][0][0][0]
          </div>
          <div>
            READ   ID=0x200+N  data=[ch][reg][0x02][0][0][0][0][0]
          </div>
          <div>
            RESP   ID=0x180+N  data=[ch][reg][0x03][val_hi][val_lo][0][0][0]
          </div>
          <div className="pt-1 text-muted-foreground/70">
            Registers: 3 cutter_delay · 4 tailend_delay · 5 threading_on ·
            6 suction_off · 7 yb_delay · 8 ack_delay (default 600) · units ×10 ms
          </div>
        </CardContent>
      </Card>

      <div className="text-[10px] text-muted-foreground text-right">
        Inter-frame gap: {READ_GAP_MS} ms read · {WRITE_GAP_MS} ms write · UI-F-21/22
      </div>
    </div>
  );
}
