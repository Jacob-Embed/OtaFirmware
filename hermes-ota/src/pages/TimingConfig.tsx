import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  CircleDot,
  HelpCircle,
  Loader2,
  Save,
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
import { useBoards } from "@/contexts/BoardContext";

/**
 * Timing Configuration Screen
 *
 * Implements SRS ESS-ENG-SRS-003 §6.5 / §7.4 — read/write of registers 3–8
 * (cutter_delay, tailend_delay, threading_on, suction_off, yb_delay, ack_delay)
 * per board and channel.
 *
 * Single Board Registers table shows/edits the currently selected board's
 * six registers. Bulk Configuration replicates whichever of those SAME
 * values are checked out to any number of other boards on the same channel
 * — one shared source of truth for "what to write", not a separate set of
 * bulk-only values to keep in sync.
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

// SRS Rev 3.0 UI-F-69/70/71 — bit-packed Write All / Read All. One frame
// carries all 6 timing registers for a channel instead of 6 (or 24, for
// all-channel writes) individual register frames.
//   TX 0x300+N, DLC=8 : bit-packed Write All (see packTimingBits)
//   TX 0x300+N, DLC=1 : [channel] — Read All request
//   RX 0x380+N, DLC=8 : bit-packed Read All response (same layout)
const CAN_WRITE_ALL_BASE = 0x300;
const CAN_READ_ALL_RESP_BASE = 0x380;
const CAN_READ_ALL_RESP_MAX = 0x3E4;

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
const READ_GAP_MS  = 10;
const WRITE_GAP_MS = 10;
const VERIFY_TIMEOUT_MS = 600;
const READ_RETRY_ATTEMPTS = 3;     // CAN reads have no ack — a single pass
const READ_CONFIRM_WAIT_MS = 400;  // silently drops some responses often
                                    // enough that Read All needed 2-3 manual
                                    // clicks before; retry only what's missing.

const CHANNELS: { id: number; label: string }[] = [
  { id: 0, label: "J11" },
  { id: 1, label: "J12" },
  { id: 2, label: "J9"  },
  { id: 3, label: "J10" },
];

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

type RegStatus = "unknown" | "saved" | "modified";

interface RegState {
  text: string;          // exactly what's shown in the input, incl. mid-edit
                          // states (empty while backspacing, "-" while typing
                          // a negative number, etc.) — never snapped back to
                          // `value` while the field is being edited, or every
                          // clear-to-retype attempt would immediately revert
                          // to the old number and the field would look stuck.
  value: number;          // last successfully parsed value (what would be written)
  savedValue: number;    // value last confirmed by READ_RESPONSE
  status: RegStatus;
  invalid: boolean;       // out-of-range flag for UI-F-23 red border
}

type RegKey = string; // `${nid}/${ch}/${reg}`

const keyOf = (nid: number, ch: number, reg: number): RegKey =>
  `${nid}/${ch}/${reg}`;

const blankReg = (): RegState => ({
  text: "0",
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

// ── Bit-packed Write All / Read All (SRS §9.4, UI-F-69/70/71) ──────────────
// One 64-bit value spanning all 8 bytes, MSB-first:
//   bits 63-62 channel (2b) | 61-52 cutter_delay | 51-42 tailend_delay |
//   41-32 threading_on | 31-22 suction_off | 21-12 yb_delay | 11-2 ack_delay
//   (10 bits each) | bit 1 broadcast-to-all-4-channels flag | bit 0 reserved
//
// Built as two plain 32-bit words instead of a single 64-bit value — JS
// bitwise ops are 32-bit only, and the field boundaries happen to split
// exactly at bit 32: channel+cutter+tailend+threading = 2+10+10+10 = 32
// bits (the high word), suction+yb+ack+flag+reserved = 10+10+10+1+1 = 32
// bits (the low word). `>>> 0` forces each word to unsigned 32-bit so the
// byte extraction below never sees a negative JS number.
function packTimingWords(channel: number, values: number[], broadcast: boolean): [number, number] {
  const [cutter, tailend, threading, suction, yb, ack] = values;
  const hi = (((channel & 0x3) << 30) | ((cutter & 0x3FF) << 20) | ((tailend & 0x3FF) << 10) | (threading & 0x3FF)) >>> 0;
  const lo = (((suction & 0x3FF) << 22) | ((yb & 0x3FF) << 12) | ((ack & 0x3FF) << 2) | (broadcast ? 0x2 : 0)) >>> 0;
  return [hi, lo];
}

function unpackTimingBits(dataBytes: number[]): { channel: number; values: number[] } | null {
  if (dataBytes.length < 8) return null;
  const hi = (((dataBytes[0] << 24) | (dataBytes[1] << 16) | (dataBytes[2] << 8) | dataBytes[3]) >>> 0);
  const lo = (((dataBytes[4] << 24) | (dataBytes[5] << 16) | (dataBytes[6] << 8) | dataBytes[7]) >>> 0);
  const channel = (hi >>> 30) & 0x3;
  const cutter = (hi >>> 20) & 0x3FF;
  const tailend = (hi >>> 10) & 0x3FF;
  const threading = hi & 0x3FF;
  const suction = (lo >>> 22) & 0x3FF;
  const yb = (lo >>> 12) & 0x3FF;
  const ack = (lo >>> 2) & 0x3FF;
  return { channel, values: [cutter, tailend, threading, suction, yb, ack] };
}

function buildWriteAllFrame(nodeId: number, channel: number, values: number[], broadcast: boolean): string {
  const id = (CAN_WRITE_ALL_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const [hi, lo] = packTimingWords(channel, values, broadcast);
  const bytes = [
    (hi >>> 24) & 0xFF, (hi >>> 16) & 0xFF, (hi >>> 8) & 0xFF, hi & 0xFF,
    (lo >>> 24) & 0xFF, (lo >>> 16) & 0xFF, (lo >>> 8) & 0xFF, lo & 0xFF,
  ];
  const data = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

// DLC=1 request — distinguished from the DLC=8 write by length, not a
// command byte (there's no spare bit left in the packed layout for one).
function buildReadAllRequest(nodeId: number, channel: number): string {
  const id = (CAN_WRITE_ALL_BASE + nodeId).toString(16).toUpperCase().padStart(3, "0");
  const data = (channel & 0xFF).toString(16).toUpperCase().padStart(2, "0");
  return `${id}#${data}\n`;
}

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

  // ── Register state, keyed by `${nid}/${ch}/${reg}` ──────────────────
  const [regs, setRegs] = useState<Map<RegKey, RegState>>(new Map());

  // ── Auto-discovery + online tracking (same approach as SequenceControl) ──
  const [discoveredIds, setDiscoveredIds] = useState<Set<number>>(new Set());
  const [lastSeenByNode, setLastSeenByNode] = useState<Map<number, number>>(new Map());
  // Any-channel "sequence active" per board for UI-F-26 bulk gate.
  const [activeNodes, setActiveNodes] = useState<Map<number, Set<number>>>(new Map());

  const fleetIds = useMemo(() => [...discoveredIds].sort((a, b) => a - b), [discoveredIds]);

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

  // ── Per-Board selection — also the source board/channel for bulk writes ──
  const [selectedNode, setSelectedNode] = useState<number>(1);
  const [selectedCh,   setSelectedCh]   = useState<number>(0);

  useEffect(() => {
    if (fleetIds.length === 0) return;
    if (!fleetIds.includes(selectedNode)) setSelectedNode(fleetIds[0]);
  }, [fleetIds, selectedNode]);

  // SRS Rev 3.0 UI-F-71 — "All Channels" mode for Read/Write All. Write
  // broadcasts the currently-shown channel's 6 values to all 4 channels in
  // one frame; Read has no broadcast equivalent (channels can legitimately
  // hold different values), so it reads each of the 4 channels individually.
  const [allChannels, setAllChannels] = useState(false);

  // ── Global Write panel state ────────────────────────────────────────
  const [bulkSelected, setBulkSelected]   = useState<Set<number>>(new Set());
  const [bulkRegs,     setBulkRegs]       = useState<Record<number, boolean>>(
    () => Object.fromEntries(REG_IDS.map((r) => [r, true])),
  );
  const [bulkRunning,  setBulkRunning]    = useState(false);
  const [bulkProgress, setBulkProgress]   = useState({ done: 0, total: 0 });
  const [bulkResults,  setBulkResults]    = useState<BulkResult[]>([]);

  // Guards Single Read/Write (both the all-registers and per-register
  // actions below) against overlapping runs. Each one already takes several
  // seconds (retries with waits between them), and none of them previously
  // checked whether a prior call was still in flight — clicking Single Read
  // again before the first pass finished fired a second full round of
  // READ_REQUEST frames on top of the first, with both sets of toasts and
  // retries landing in whatever order they happened to resolve. That's what
  // was showing up as "glitching." Tracks WHICH op is running, not just a
  // plain boolean — a shared boolean made the Write button spin too while
  // only Read was actually in flight, which read as "why is Write loading."
  const [activeSingleOp, setActiveSingleOp] = useState<"readAll" | "writeAll" | "readOne" | "writeOne" | null>(null);
  const singleOpBusy = activeSingleOp !== null;
  // How many of the target registers have actually been sent so far, shown
  // as a running "X/Y" counter below the table while a Single Read/Write is
  // in progress — each register now has its own 10ms gap (see READ_GAP_MS/
  // WRITE_GAP_MS), so a full 6-register pass is no longer instantaneous
  // enough to skip visible progress.
  const [singleOpProgress, setSingleOpProgress] = useState({ done: 0, total: 0 });

  // Defaults to every online board pre-selected (all registers are already
  // checked by default above) so Global Write is genuinely a one-click, all-
  // boards operation out of the box — not something that needs manual setup
  // first. Only runs once: after that, "Clear" means clear, and shouldn't
  // silently refill the moment a board comes back online.
  const hasAutoFilledBulkRef = useRef(false);
  useEffect(() => {
    if (hasAutoFilledBulkRef.current || onlineIds.size === 0) return;
    hasAutoFilledBulkRef.current = true;
    setBulkSelected(new Set(onlineIds));
  }, [onlineIds]);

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
  // Stamped whenever a READ_RESPONSE for a given reg key is actually
  // processed — lets readRegsWithRetry tell "no response yet" apart from
  // "response arrived before this attempt even started".
  const lastRegResponseTsRef = useRef<Map<RegKey, number>>(new Map());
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

        // Discovery — any frame on 0x180+N, 0x280+N, or 0x380+N.
        let discoveredNode: number | null = null;
        if (canId >= CAN_RX_BASE + 1 && canId <= CAN_RX_MAX) {
          discoveredNode = canId - CAN_RX_BASE;
        } else if (canId >= INPUT_RX_BASE + 1 && canId <= INPUT_RX_MAX) {
          discoveredNode = canId - INPUT_RX_BASE;
        } else if (canId >= CAN_READ_ALL_RESP_BASE + 1 && canId <= CAN_READ_ALL_RESP_MAX) {
          discoveredNode = canId - CAN_READ_ALL_RESP_BASE;
        }
        if (discoveredNode !== null) {
          const tsMs = new Date(f.timestamp).getTime() || Date.now();
          const prev = seenNodes.get(discoveredNode);
          if (prev === undefined || tsMs > prev) seenNodes.set(discoveredNode, tsMs);
        }

        // Bit-packed Read All response (UI-F-70) — one frame carries all 6
        // registers for one channel; fan it out into the same regUpdates
        // list individual READ_RESPONSE frames use, so every other consumer
        // (savedValue/status logic, retry bookkeeping) needs no changes.
        if (canId >= CAN_READ_ALL_RESP_BASE + 1 && canId <= CAN_READ_ALL_RESP_MAX) {
          const nodeId = canId - CAN_READ_ALL_RESP_BASE;
          const dataStr = line.slice(h + 1).trim();
          const dataBytes: number[] = [];
          for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) {
            dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
          }
          const unpacked = unpackTimingBits(dataBytes);
          if (unpacked) {
            REG_IDS.forEach((reg, i) => {
              regUpdates.push({ nid: nodeId, ch: unpacked.channel, reg, value: unpacked.values[i] });
            });
          }
          continue;
        }

        // Only sequencer band carries the per-register frame layout.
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
      const now = Date.now();
      for (const u of regUpdates) {
        lastRegResponseTsRef.current.set(keyOf(u.nid, u.ch, u.reg), now);
      }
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
            text: String(newValue),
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

  // Mark a register "Saved" the instant a write is sent, instead of leaving
  // it on "Modified" until the verify-read round trip completes a moment
  // later. The verify read (UI-F-22) still runs the same as before and will
  // correct this immediately if the board's actual value ever disagrees —
  // this is only optimistic for the common case where the write just works.
  const markOptimisticallySaved = useCallback((nid: number, ch: number, reg: number, value: number) => {
    setRegs((prev) => {
      const next = new Map(prev);
      const k = keyOf(nid, ch, reg);
      const cur = next.get(k) ?? blankReg();
      next.set(k, { ...cur, savedValue: value, status: "saved" });
      return next;
    });
  }, []);

  const updateRegLocal = useCallback(
    (nid: number, ch: number, reg: number, raw: string) => {
      const trimmed = raw.trim();
      const parsed = trimmed === "" ? NaN : Number(trimmed);
      setRegs((prev) => {
        const next = new Map(prev);
        const k = keyOf(nid, ch, reg);
        const cur = next.get(k) ?? blankReg();
        // `text` always reflects exactly what was typed — including a blank
        // or partial string mid-edit — so the field never snaps back to the
        // old value before the user finishes typing a new one. `value` only
        // updates when the text parses to a real number, and otherwise keeps
        // the last valid one (that's what Write actually sends).
        const invalid =
          !Number.isFinite(parsed) ||
          parsed < REG_MIN || parsed > REG_MAX ||
          !Number.isInteger(parsed);
        const value = Number.isFinite(parsed) ? Math.trunc(parsed) : cur.value;
        const status: RegStatus =
          cur.status === "unknown" && cur.savedValue === 0 && value === cur.savedValue
            ? "unknown"
            : value === cur.savedValue && !invalid
              ? "saved"
              : "modified";
        next.set(k, { text: raw, value, savedValue: cur.savedValue, status, invalid });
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

  // Sends READ_REQUEST for the given registers and waits for an RX-confirmed
  // response, retrying only whichever registers stayed silent — a single
  // pass drops responses often enough (no ack in this protocol) that Read
  // All used to need 2-3 manual clicks before every register came back.
  const readRegsWithRetry = useCallback(
    async (
      nid: number, ch: number, regsToRead: number[],
      onProgress?: (done: number, total: number) => void,
    ): Promise<{ confirmed: number[]; missing: number[] }> => {
      const pending = new Set(regsToRead);
      onProgress?.(0, regsToRead.length);
      for (let attempt = 1; attempt <= READ_RETRY_ATTEMPTS && pending.size > 0; attempt++) {
        const startTs = Date.now();
        for (const reg of pending) {
          await readOne(nid, ch, reg);
          await sleep(READ_GAP_MS);
        }
        await sleep(READ_CONFIRM_WAIT_MS);
        for (const reg of [...pending]) {
          const ts = lastRegResponseTsRef.current.get(keyOf(nid, ch, reg));
          if (ts && ts >= startTs) pending.delete(reg);
        }
        onProgress?.(regsToRead.length - pending.size, regsToRead.length);
      }
      return {
        confirmed: regsToRead.filter((r) => !pending.has(r)),
        missing: [...pending],
      };
    },
    [readOne],
  );

  // Sends the Read All request (UI-F-70, DLC=1 [channel] on 0x300+N) and
  // waits for the bit-packed 0x380+N response, retrying on silence the same
  // way readRegsWithRetry does — CAN reads still have no ack in this
  // protocol, single frame or not.
  const readAllWithRetry = useCallback(
    async (nid: number, ch: number): Promise<boolean> => {
      for (let attempt = 1; attempt <= READ_RETRY_ATTEMPTS; attempt++) {
        const startTs = Date.now();
        await sendOne(buildReadAllRequest(nid, ch));
        await sleep(READ_CONFIRM_WAIT_MS);
        const got = REG_IDS.some((reg) => {
          const ts = lastRegResponseTsRef.current.get(keyOf(nid, ch, reg));
          return ts !== undefined && ts >= startTs;
        });
        if (got) return true;
      }
      return false;
    },
    [sendOne],
  );

  // ── Per-Board actions (UI-F-69, UI-F-70, UI-F-71) ────────────────────
  // Read All / Write All now use the bit-packed single-frame protocol
  // (replacing the 6 sequential per-register frames UI-F-21/22 used) —
  // per-register Read/Write below are unaffected, since those still touch
  // just one register at a time.
  const onReadAll = useCallback(async () => {
    if (!isConnected) return toast.error("CAN not connected");
    if (singleOpBusy) return;
    setActiveSingleOp("readAll");
    const channelsToRead = allChannels ? CHANNELS.map((c) => c.id) : [selectedCh];
    setSingleOpProgress({ done: 0, total: channelsToRead.length });
    try {
      let confirmedCount = 0;
      for (let i = 0; i < channelsToRead.length; i++) {
        if (await readAllWithRetry(selectedNode, channelsToRead[i])) confirmedCount++;
        setSingleOpProgress({ done: i + 1, total: channelsToRead.length });
      }
      const label = allChannels ? "all 4 channels" : channelLabel(selectedCh);
      if (confirmedCount === channelsToRead.length) {
        toast.success(`Read All — ${channelsToRead.length}/${channelsToRead.length} channel(s) confirmed`, {
          description: `Node ${selectedNode} · ${label} · 1 frame per channel`,
        });
      } else {
        toast.warning(`Read All — ${confirmedCount}/${channelsToRead.length} channel(s) confirmed`, {
          description: `Node ${selectedNode} · ${label}`,
        });
      }
    } finally {
      setActiveSingleOp(null);
    }
  }, [isConnected, singleOpBusy, allChannels, readAllWithRetry, selectedNode, selectedCh]);

  const onWriteAll = useCallback(async () => {
    if (!isConnected) return toast.error("CAN not connected");
    if (singleOpBusy) return;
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
    setActiveSingleOp("writeAll");
    setSingleOpProgress({ done: 0, total: 1 });
    try {
      const values = REG_IDS.map((reg) => getReg(selectedNode, selectedCh, reg).value);
      await sendOne(buildWriteAllFrame(selectedNode, selectedCh, values, allChannels));
      // UI-F-71: broadcast applies these values to all 4 channels at once —
      // mark all 4 optimistically saved; a plain single-channel write only
      // touches the one channel actually addressed.
      const targetChannels = allChannels ? CHANNELS.map((c) => c.id) : [selectedCh];
      for (const ch of targetChannels) {
        REG_IDS.forEach((reg, i) => markOptimisticallySaved(selectedNode, ch, reg, values[i]));
      }
      setSingleOpProgress({ done: 1, total: 1 });

      // Verification (UI-F-22's intent, adapted to 1 frame): re-read to
      // correct the optimistic "Saved" above if the board disagrees. Reading
      // stays inherently per-channel even in broadcast mode (UI-F-71).
      await sleep(VERIFY_TIMEOUT_MS);
      let confirmedCount = 0;
      for (let i = 0; i < targetChannels.length; i++) {
        if (await readAllWithRetry(selectedNode, targetChannels[i])) confirmedCount++;
        setSingleOpProgress({ done: i + 1, total: targetChannels.length });
      }
      const label = allChannels ? "broadcast to all 4 channels" : channelLabel(selectedCh);
      toast.success(`Write All sent — 1 frame (${label})`, {
        description: `Node ${selectedNode} · ${confirmedCount}/${targetChannels.length} channel(s) confirmed`,
      });
    } finally {
      setActiveSingleOp(null);
    }
  }, [isConnected, singleOpBusy, getReg, selectedNode, selectedCh, allChannels, sendOne, markOptimisticallySaved, readAllWithRetry]);

  // ── Individual (single-register) read/write — the mass Read All/Write
  // All above always touch every register; these let the operator target
  // just one, e.g. to check/update a single value without re-sending the
  // other five (and re-triggering their own verify-read round trips).
  const onReadOne = useCallback(async (reg: number) => {
    if (!isConnected) return toast.error("CAN not connected");
    if (singleOpBusy) return;
    setActiveSingleOp("readOne");
    setSingleOpProgress({ done: 0, total: 1 });
    try {
      const { confirmed } = await readRegsWithRetry(
        selectedNode, selectedCh, [reg],
        (done, total) => setSingleOpProgress({ done, total }),
      );
      if (confirmed.length > 0) {
        toast.success(`Read ${regLabel(reg)} confirmed`, { description: `Node ${selectedNode} · ${channelLabel(selectedCh)}` });
      } else {
        toast.error(`Read ${regLabel(reg)} — no response after ${READ_RETRY_ATTEMPTS} attempts`);
      }
    } finally {
      setActiveSingleOp(null);
    }
  }, [isConnected, singleOpBusy, readRegsWithRetry, selectedNode, selectedCh]);

  const onWriteOne = useCallback(async (reg: number) => {
    if (!isConnected) return toast.error("CAN not connected");
    if (singleOpBusy) return;
    const r = getReg(selectedNode, selectedCh, reg);
    if (r.invalid || r.value < REG_MIN || r.value > REG_MAX) {
      return toast.error("Cannot write — invalid register value", {
        description: `${regLabel(reg)} out of range (${REG_MIN}–${REG_MAX})`,
      });
    }
    setActiveSingleOp("writeOne");
    setSingleOpProgress({ done: 0, total: 1 });
    try {
      const ok = await writeOne(selectedNode, selectedCh, reg, r.value);
      setSingleOpProgress({ done: 1, total: 1 });
      if (!ok) { toast.error(`Write ${regLabel(reg)} failed to send`); return; }
      markOptimisticallySaved(selectedNode, selectedCh, reg, r.value);
      await sleep(VERIFY_TIMEOUT_MS);
      const { confirmed } = await readRegsWithRetry(selectedNode, selectedCh, [reg]);
      toast.success(`Wrote ${regLabel(reg)} = ${r.value}${confirmed.length ? "" : " (unconfirmed)"}`, {
        description: `Node ${selectedNode} · ${channelLabel(selectedCh)}`,
      });
    } finally {
      setActiveSingleOp(null);
    }
  }, [isConnected, singleOpBusy, getReg, writeOne, readRegsWithRetry, selectedNode, selectedCh, markOptimisticallySaved]);

  // ── Bulk actions (UI-F-25, UI-F-26) ────────────────────────────────
  // Replicates the currently-displayed Single Board Register VALUES (for
  // whichever registers are checked) out to every selected board, on the
  // same channel — one shared source of truth, not a separate value set.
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

    // UI-F-23: never transmit an out-of-range value, sourced from the
    // Single Board table for the currently selected node/channel.
    const invalid = regsToWrite.filter((r) => getReg(selectedNode, selectedCh, r).invalid);
    if (invalid.length > 0) {
      return toast.error("Cannot bulk-write — invalid register value", {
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
    for (const r of regsToWrite) valuesByReg[r] = getReg(selectedNode, selectedCh, r).value;
    // UI-F-69: when every register is being written, one bit-packed frame
    // replaces the 6 individual ones — a partial selection still needs the
    // per-register frames since Write All has no way to leave a register
    // untouched.
    const useSingleFrame = regsToWrite.length === REG_IDS.length;

    setBulkRunning(true);
    setBulkResults([]);
    setBulkProgress({ done: 0, total: boards.length });

    const results: BulkResult[] = [];
    for (let i = 0; i < boards.length; i++) {
      const nid = boards[i];
      let allOk = true;
      const failed: number[] = [];
      if (useSingleFrame) {
        const values = REG_IDS.map((r) => valuesByReg[r]);
        const ok = await sendOne(buildWriteAllFrame(nid, selectedCh, values, false));
        if (ok) REG_IDS.forEach((reg, idx) => markOptimisticallySaved(nid, selectedCh, reg, values[idx]));
        else { allOk = false; failed.push(...REG_IDS); }
      } else {
        for (const reg of regsToWrite) {
          const ok = await writeOne(nid, selectedCh, reg, valuesByReg[reg]);
          if (ok) markOptimisticallySaved(nid, selectedCh, reg, valuesByReg[reg]);
          else { allOk = false; failed.push(reg); }
          await sleep(WRITE_GAP_MS);
        }
      }
      // Trigger a retried read-back so the per-Board panel reflects the new
      // state next time the operator inspects this node, even if a response
      // or two got dropped on the first pass.
      if (useSingleFrame) await readAllWithRetry(nid, selectedCh);
      else await readRegsWithRetry(nid, selectedCh, regsToWrite);
      results.push({
        nodeId: nid,
        ok: allOk,
        detail: allOk
          ? `Wrote ${regsToWrite.length} regs · ${channelLabel(selectedCh)}${useSingleFrame ? " (1 frame)" : ""}`
          : `Failed: ${failed.map(regLabel).join(", ")}`,
      });
      setBulkResults([...results]);
      setBulkProgress({ done: i + 1, total: boards.length });
    }
    setBulkRunning(false);
    const okCount = results.filter((r) => r.ok).length;
    toast.success(`Global Write complete — ${okCount}/${boards.length} OK`);
  }, [
    isConnected, bulkSelected, bulkRegs, selectedNode, selectedCh,
    activeNodes, writeOne, readRegsWithRetry, readAllWithRetry, sendOne, getReg, markOptimisticallySaved,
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

    // Use the FIRST data row's values to populate the Single Board table;
    // collect distinct NodeIDs from every row as the bulk target list.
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
    const importChannel = channel ?? selectedCh;
    if (channel !== null) setSelectedCh(channel);
    for (const def of REG_DEFS) {
      if (valsByReg[def.id] !== undefined) updateRegLocal(selectedNode, importChannel, def.id, valsByReg[def.id]);
    }
    setBulkRegs((prev) => {
      const next = { ...prev };
      for (const def of REG_DEFS) next[def.id] = regCol[def.id] >= 0;
      return next;
    });
    toast.success("CSV imported", {
      description: `${boards.size} boards · ${channelLabel(importChannel)}`,
    });
  }, [selectedNode, selectedCh, updateRegLocal]);

  // ── Render helpers ────────────────────────────────────────────────
  const statusBadge = (s: RegStatus, invalid: boolean) => {
    if (invalid) {
      return (
        <Badge variant="outline" className="gap-1 border-destructive/40 text-destructive bg-destructive/5">
          <AlertTriangle className="h-3 w-3" /> Invalid
        </Badge>
      );
    }
    if (s === "saved") {
      return (
        <Badge variant="outline" className="gap-1 border-success/40 text-success bg-success/5">
          <CheckCircle2 className="h-3 w-3" /> Saved
        </Badge>
      );
    }
    if (s === "modified") {
      return (
        <Badge variant="outline" className="gap-1 border-amber-600/40 text-amber-600 bg-amber-500/5">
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

  // ────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Timing Configuration</h1>
        <Badge
          variant="outline"
          className={isConnected ? "gap-1 border-success/40 text-success" : "gap-1 border-destructive/40 text-destructive"}
        >
          {isConnected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
          {isConnected ? endpointLabel || "CAN" : "Disconnected"}
        </Badge>
      </div>

      {/* Single Board Registers */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <CardTitle className="text-base">Single Board Registers</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={String(selectedNode)} onValueChange={(v) => setSelectedNode(Number(v))}>
                <SelectTrigger className="h-8 w-28 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {fleetIds.length === 0 ? (
                    <SelectItem value="1">#1</SelectItem>
                  ) : (
                    fleetIds.map((n) => (
                      <SelectItem key={n} value={String(n)}>{boardLabelOf(n)} {onlineIds.has(n) ? "●" : ""}</SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <Select value={String(selectedCh)} onValueChange={(v) => setSelectedCh(Number(v))}>
                <SelectTrigger className="h-8 w-24 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHANNELS.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>{c.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <label
                className="flex items-center gap-1.5 px-2 h-8 rounded border border-border text-[11px] cursor-pointer"
                title="Write: broadcasts these 6 values to all 4 channels in one frame (UI-F-71). Read: reads each of the 4 channels individually and displays each one's values in turn."
              >
                <Checkbox checked={allChannels} onCheckedChange={(v) => setAllChannels(!!v)} />
                All Channels
              </label>
              <Button
                onClick={onReadAll}
                disabled={!isConnected || singleOpBusy}
                variant="outline"
                size="sm"
                title="Reads all 6 registers for this board in one bit-packed frame per channel (UI-F-70)."
              >
                {activeSingleOp === "readAll" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Read"}
              </Button>
              <Button
                onClick={onWriteAll}
                disabled={!isConnected || singleOpBusy}
                size="sm"
                className="bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900"
                title="Writes all 6 registers for this board in a single bit-packed frame (UI-F-69), optionally broadcast to all 4 channels (UI-F-71)."
              >
                {activeSingleOp === "writeAll" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Write"}
              </Button>
              <input ref={fileInputRef} type="file" accept=".csv,text/csv" onChange={onImportCsv} className="hidden" />
              <Button onClick={onImportClick} variant="outline" size="sm">
                <Upload className="mr-1 h-3 w-3" /> Import CSV
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {(activeNodes.get(selectedNode)?.size ?? 0) > 0 && (
            <div className="rounded border border-amber-600/40 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-700 flex items-center gap-2 mb-3">
              <AlertTriangle className="h-3 w-3" />
              Node {selectedNode} has an active sequence on channel(s){" "}
              {[...(activeNodes.get(selectedNode) ?? [])].map(channelLabel).join(", ")}.
              Board defers timing writes until idle (SRS C-06).
            </div>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reg</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>ms</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {REG_DEFS.map((def) => {
                const r = getReg(selectedNode, selectedCh, def.id);
                return (
                  <TableRow key={def.id}>
                    <TableCell className="font-mono font-semibold">R{def.id}</TableCell>
                    <TableCell className="font-mono">{def.name}</TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={REG_MIN}
                        max={REG_MAX}
                        step={1}
                        value={r.text}
                        onChange={(e) => updateRegLocal(selectedNode, selectedCh, def.id, e.target.value)}
                        className={`h-8 w-24 text-xs font-mono ${r.invalid ? "border-destructive focus-visible:ring-destructive" : ""}`}
                        title={r.invalid ? `Value must be ${REG_MIN}–${REG_MAX}` : undefined}
                      />
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{r.value * 10} ms</TableCell>
                    <TableCell>{statusBadge(r.status, r.invalid)}</TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button
                          onClick={() => onReadOne(def.id)}
                          disabled={!isConnected || singleOpBusy}
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-[10px]"
                          title={`Read just ${def.name} from the board`}
                        >
                          Read
                        </Button>
                        <Button
                          onClick={() => onWriteOne(def.id)}
                          disabled={!isConnected || r.invalid || singleOpBusy}
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-[10px]"
                          title={`Write just ${def.name} to the board`}
                        >
                          Write
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {singleOpBusy && (
            <div className="flex items-center gap-2 pt-3 mt-3 border-t border-border text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>
                {activeSingleOp === "readAll" && "Reading"}
                {activeSingleOp === "writeAll" && "Writing"}
                {activeSingleOp === "readOne" && "Reading"}
                {activeSingleOp === "writeOne" && "Writing"}
                {" "}{singleOpProgress.done}/{singleOpProgress.total} registers…
              </span>
              <Progress
                value={singleOpProgress.total === 0 ? 0 : (singleOpProgress.done / singleOpProgress.total) * 100}
                className="h-1.5 flex-1 max-w-[160px]"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {/* Global Write */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Global Write</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Board multi-select */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Boards ({bulkSelected.size})</Label>
                <div className="flex gap-1">
                  <Button onClick={bulkSelectAllOnline} size="sm" variant="ghost" className="h-6 text-[10px]">All Online</Button>
                  <Button onClick={bulkClear} size="sm" variant="ghost" className="h-6 text-[10px]">Clear</Button>
                </div>
              </div>
              <ScrollArea className="h-52 rounded border border-border">
                <div className="p-2 grid grid-cols-4 gap-1">
                  {fleetIds.length === 0 ? (
                    <span className="col-span-4 text-xs text-muted-foreground p-2">No boards yet.</span>
                  ) : (
                    fleetIds.map((nid) => {
                      const checked = bulkSelected.has(nid);
                      const online = onlineIds.has(nid);
                      return (
                        <label
                          key={nid}
                          className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs font-mono cursor-pointer border ${
                            checked ? "border-primary bg-primary/10" : "border-transparent hover:bg-accent/30"
                          }`}
                        >
                          <Checkbox checked={checked} onCheckedChange={() => toggleBulkBoard(nid)} />
                          <span className={`truncate ${online ? "text-success" : "text-muted-foreground"}`} title={boardLabelOf(nid)}>
                            {boardLabelOf(nid)}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </ScrollArea>
            </div>

            {/* Registers */}
            <div className="space-y-2">
              <Label className="text-xs font-semibold block">Registers</Label>
              <div className="space-y-1.5">
                {REG_DEFS.map((def) => (
                  <label key={def.id} className="flex items-center gap-2 text-xs cursor-pointer">
                    <Checkbox
                      checked={!!bulkRegs[def.id]}
                      onCheckedChange={(v) => setBulkRegs((p) => ({ ...p, [def.id]: !!v }))}
                    />
                    <span>R{def.id} — {def.name}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Action */}
            <div className="flex flex-col justify-end items-start lg:items-end gap-2">
              <p className="text-[10px] text-muted-foreground lg:text-right">
                Writes the values shown above (Node {selectedNode}, {channelLabel(selectedCh)}) to every checked board
                — defaults to all online boards and all registers, ready in one click.
              </p>
              <Button
                onClick={onBulkWrite}
                disabled={!isConnected || bulkRunning}
                className="bg-slate-900 hover:bg-slate-800 text-white dark:bg-slate-100 dark:hover:bg-slate-200 dark:text-slate-900"
              >
                {bulkRunning ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
                Global Write
              </Button>
            </div>
          </div>

          {/* Progress + results */}
          {(bulkRunning || bulkResults.length > 0) && (
            <div className="space-y-2 pt-3 border-t border-border">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">Progress · {bulkProgress.done}/{bulkProgress.total}</span>
                <span className="text-muted-foreground">
                  {bulkResults.filter((r) => r.ok).length} OK · {bulkResults.filter((r) => !r.ok).length} Failed
                </span>
              </div>
              <Progress value={bulkProgress.total === 0 ? 0 : (bulkProgress.done / bulkProgress.total) * 100} className="h-2" />
              {bulkResults.length > 0 && (
                <ScrollArea className="h-28 rounded border border-border">
                  <div className="p-2 space-y-1">
                    {bulkResults.map((r) => (
                      <div key={r.nodeId} className="flex items-center gap-2 text-[11px] font-mono">
                        {r.ok ? (
                          <CheckCircle2 className="h-3 w-3 text-success" />
                        ) : (
                          <Circle className="h-3 w-3 text-destructive fill-destructive" />
                        )}
                        <span className="w-14">Node {r.nodeId}</span>
                        <span className={r.ok ? "text-muted-foreground" : "text-destructive"}>{r.detail}</span>
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
