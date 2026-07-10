import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, Radio, Wifi, WifiOff } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { useTcpStream } from "@/hooks/useTcpStream";
import { formatEndpoint } from "@/contexts/TcpContext";
import { useBoards } from "@/contexts/BoardContext";

/**
 * CAN-native OTA — pushes a raw (unwrapped) firmware image directly over the
 * CAN bus, per the Hercules bootloader protocol confirmed working in
 * can_gui.py (Tools/can_test_ota.py). This is a DIFFERENT system from the
 * Hermes/MQTT "Firmware Library" on the OTA page: no server upload, no HRMS
 * header — the .elf/.bin is read client-side and streamed as raw CAN
 * frames to the real Node fleet (Node 1/4/6 etc.) already on this bus.
 *
 * Wire protocol (all confirmed against can_gui.py, not just the SRS text):
 *   TX 0x600  OTA_CTRL   : [cmd][target(0xFF=broadcast, else NodeID)][...]
 *   TX 0x6FF  OTA_DATA   : [chunk_hi][chunk_lo][6 bytes payload]
 *   RX 0x580+N OTA_RESP  : [cmd][...] — response is per-node addressed by CAN ID,
 *                           even though the request always goes out on 0x600.
 *
 * OTA_CMD_INIT   0x10  ->  OTA_CMD_READY        0x11
 * OTA_CMD_START  0x12  (erase Slot B, ~3s; on a running app, also reboots
 *                        it into the bootloader — hence the two-round INIT)
 * OTA_CMD_END    0x15  ->  OTA_CMD_CHUNK_ACK    0x13
 * OTA_CMD_VERIFY 0x16  ->  OTA_CMD_VERIFY_RESP  0x17
 * OTA_CMD_APPLY  0x18  (board copies Slot B -> A and reboots; no response)
 * OTA_CMD_RETRANSMIT 0x14 (board-initiated, any time during chunk streaming)
 */

// ────────────────────────────────────────────────────────────────────────────
// Protocol constants — confirmed against can_gui.py
// ────────────────────────────────────────────────────────────────────────────

const CAN_ID_OTA_CTRL = 0x600;
const CAN_ID_OTA_DATA = 0x6ff;
const CAN_ID_OTA_RESP_BASE = 0x580;

const OTA_CMD_INIT = 0x10;
const OTA_CMD_READY = 0x11;
const OTA_CMD_START = 0x12;
const OTA_CMD_CHUNK_ACK = 0x13;
const OTA_CMD_RETRANSMIT = 0x14;
const OTA_CMD_END = 0x15;
const OTA_CMD_VERIFY = 0x16;
const OTA_CMD_VERIFY_RESP = 0x17;
const OTA_CMD_APPLY = 0x18;

const OTA_CHUNK_PAYLOAD = 6;
const OTA_BROADCAST_TARGET = 0xff;
const NODE_ID_MIN = 1;
const NODE_ID_MAX = 100;

const VERIFY_FAIL_REASONS: Record<number, string> = { 1: "CRC mismatch", 2: "chunk count mismatch" };

// ────────────────────────────────────────────────────────────────────────────
// ELF -> flat binary (PT_LOAD extraction), CRC16-CCITT, version banner scan
// ────────────────────────────────────────────────────────────────────────────

function isElf(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46;
}

function elfToFlatBinary(bytes: Uint8Array): Uint8Array {
  if (bytes[4] !== 1) throw new Error("64-bit ELF not supported (expected 32-bit Cortex-M firmware)");
  if (bytes[5] !== 1) throw new Error("big-endian ELF not supported");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const phoff = view.getUint32(28, true);
  const phentsize = view.getUint16(42, true);
  const phnum = view.getUint16(44, true);

  const segments: { paddr: number; data: Uint8Array }[] = [];
  for (let i = 0; i < phnum; i++) {
    const base = phoff + i * phentsize;
    const pType = view.getUint32(base, true);
    const pOffset = view.getUint32(base + 4, true);
    const pPaddr = view.getUint32(base + 12, true);
    const pFilesz = view.getUint32(base + 16, true);
    if (pType === 1 /* PT_LOAD */ && pFilesz > 0) {
      segments.push({ paddr: pPaddr, data: bytes.slice(pOffset, pOffset + pFilesz) });
    }
  }
  if (segments.length === 0) throw new Error("ELF has no loadable (PT_LOAD) segments");

  const base = Math.min(...segments.map((s) => s.paddr));
  const end = Math.max(...segments.map((s) => s.paddr + s.data.length));
  const flat = new Uint8Array(end - base);
  for (const seg of segments) flat.set(seg.data, seg.paddr - base);
  return flat;
}

function crc16Ccitt(bytes: Uint8Array): number {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function detectFwVersion(bytes: Uint8Array): { major: number; minor: number; patch: number } | null {
  const text = new TextDecoder("latin1").decode(bytes);
  const m = /Firmware:\s*v(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!m) return null;
  return { major: parseInt(m[1], 10), minor: parseInt(m[2], 10), patch: parseInt(m[3], 10) };
}

function loadFirmware(raw: Uint8Array): Uint8Array {
  const flat = isElf(raw) ? elfToFlatBinary(raw) : raw;
  if (flat.length % OTA_CHUNK_PAYLOAD === 0) return flat;
  const padded = new Uint8Array(flat.length + (OTA_CHUNK_PAYLOAD - (flat.length % OTA_CHUNK_PAYLOAD)));
  padded.set(flat);
  padded.fill(0xff, flat.length);
  return padded;
}

// ────────────────────────────────────────────────────────────────────────────
// Frame helpers
// ────────────────────────────────────────────────────────────────────────────

function buildFrame(canId: number, bytes: number[]): string {
  const id = canId.toString(16).toUpperCase().padStart(3, "0");
  const data = bytes.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

interface LogEntry {
  ts: string;
  message: string;
}

// ────────────────────────────────────────────────────────────────────────────
// Page
// ────────────────────────────────────────────────────────────────────────────

export default function CanOta() {
  const { feed, status: tcpStatus, activeEndpoint, sendMessage } = useTcpStream();
  const { boards } = useBoards();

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

  const knownNodeIds = useMemo(() => {
    const ids = boards
      .map((b) => /^Node (\d+)$/.exec(b.id))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => parseInt(m[1], 10));
    return [...new Set(ids)].sort((a, b) => a - b);
  }, [boards]);

  const [fileName, setFileName] = useState<string | null>(null);
  const [fileBytes, setFileBytes] = useState<Uint8Array | null>(null);
  const [fwMajor, setFwMajor] = useState(1);
  const [fwMinor, setFwMinor] = useState(0);
  const [broadcast, setBroadcast] = useState(false);
  const [nodeId, setNodeId] = useState(1);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [log, setLog] = useState<LogEntry[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const addLog = useCallback((message: string) => {
    setLog((prev) => [...prev, { ts: new Date().toLocaleTimeString([], { hour12: false }), message }].slice(-300));
  }, []);

  const onPickFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    setFileName(file.name);
    setFileBytes(buf);
    const ver = detectFwVersion(buf);
    if (ver) {
      setFwMajor(ver.major);
      setFwMinor(ver.minor);
      addLog(`Loaded ${file.name} — auto-detected v${ver.major}.${ver.minor}.${ver.patch} from the file's own banner string.`);
    } else {
      addLog(`Loaded ${file.name} — no "Firmware: vX.Y.Z" banner found; enter major/minor manually.`);
    }
  }, [addLog]);

  // ── RX dispatch: a single active "listener" slot. The OTA flow is
  // sequential (each step waits for its response before the next begins),
  // so one slot is enough — including during chunk streaming, where it's
  // reused every iteration to check for a RETRANSMIT.
  //
  // This MUST be a useEffect keyed on [feed], not a setInterval capturing a
  // manually-called closure — a setInterval started once (e.g. at the top of
  // doPush) locks onto whatever `feed` was at that exact instant; since React
  // state is immutable, that closure never sees any frame that arrives after
  // it was registered, so every wait times out even though the board is
  // replying correctly. A useEffect re-runs with a fresh `feed` closure on
  // every update, which is what actually keeps up with live incoming frames.
  //
  // NOTE: TcpContext caps `feed` at 100 entries via `[...prev.slice(-99), rx]`
  // — a FIFO shift, not append-only growth. Track by frame TIMESTAMP (not
  // array index) so this doesn't silently miss frames once the buffer fills
  // — see BoardContext.tsx / SequenceControl.tsx for the same fix.
  const listenerRef = useRef<{ matchNode: number | null; cmd: number; onFrame: (node: number, data: number[]) => void } | null>(null);
  const lastProcessedTsRef = useRef(0);

  useEffect(() => {
    for (const f of feed) {
      if (f.type !== "rx") continue;
      const frameTs = new Date(f.timestamp).getTime() || 0;
      if (frameTs <= lastProcessedTsRef.current) continue;
      lastProcessedTsRef.current = frameTs;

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
        const node = canId - CAN_ID_OTA_RESP_BASE;
        if (node < NODE_ID_MIN || node > NODE_ID_MAX) continue;
        const dataStr = line.slice(h + 1).trim();
        const dataBytes: number[] = [];
        for (let k = 0; k + 1 < dataStr.length && dataBytes.length < 8; k += 2) dataBytes.push(parseInt(dataStr.slice(k, k + 2), 16));
        if (dataBytes.length === 0) continue;

        const listener = listenerRef.current;
        if (listener && listener.cmd === dataBytes[0] && (listener.matchNode === null || listener.matchNode === node)) {
          listener.onFrame(node, dataBytes);
        }
      }
    }
  }, [feed]);

  function waitOne(matchNode: number, cmd: number, timeoutMs: number): Promise<number[] | null> {
    return new Promise((resolve) => {
      let done = false;
      listenerRef.current = {
        matchNode,
        cmd,
        onFrame: (_node, data) => {
          if (done) return;
          done = true;
          listenerRef.current = null;
          resolve(data);
        },
      };
      setTimeout(() => {
        if (done) return;
        done = true;
        listenerRef.current = null;
        resolve(null);
      }, timeoutMs);
    });
  }

  function collectAny(cmd: number, windowMs: number, onEach: (node: number, data: number[]) => void): Promise<void> {
    return new Promise((resolve) => {
      listenerRef.current = { matchNode: null, cmd, onFrame: onEach };
      setTimeout(() => {
        listenerRef.current = null;
        resolve();
      }, windowMs);
    });
  }

  const ctrl = useCallback((target: number, cmd: number, extra: number[] = []) => {
    sendMessage(buildFrame(CAN_ID_OTA_CTRL, [cmd, target, ...extra]));
  }, [sendMessage]);

  // ── INIT (round 1 or round 2) — returns true once the reply is from the
  // bootloader (fw_major === 0), matching can_gui.py's do_init().
  const doInit = useCallback(async (
    target: number, isBroadcast: boolean, node: number | null, fwMaj: number, fwMin: number,
    totalChunks: number, roundLabel: string, round1Hw: Map<number, number>,
  ): Promise<boolean | null> => {
    addLog(`-- INIT (${roundLabel}) -> target=${isBroadcast ? "broadcast" : node}`);
    ctrl(target, OTA_CMD_INIT, [0xff, fwMaj, fwMin, (totalChunks >> 8) & 0xff, totalChunks & 0xff]);

    if (isBroadcast) {
      await collectAny(OTA_CMD_READY, 1500, (n, data) => {
        if (data.length <= 6) return;
        const hwType = data[4], rMajor = data[5], rMinor = data[6];
        const isBl = rMajor === 0;
        addLog(`   READY from node ${n}: hw=0x${hwType.toString(16).padStart(2, "0")}, fw v${rMajor}.${rMinor}${isBl ? " — bootloader" : " — app"}`);
        if (!isBl && (fwMaj < rMajor || (fwMaj === rMajor && fwMin <= rMinor))) {
          addLog(`   WARNING: node ${n} already running v${rMajor}.${rMinor} — pushing v${fwMaj}.${fwMin} is not newer, proceeding anyway`);
        }
        const prevHw = round1Hw.get(n);
        if (prevHw !== undefined && prevHw !== hwType) {
          addLog(`   WARNING: node ${n} reported hw=0x${prevHw.toString(16)} as the app but hw=0x${hwType.toString(16)} as the bootloader — hw-type mismatch?`);
        }
        round1Hw.set(n, hwType);
      });
      return null;
    }

    const resp = await waitOne(node!, OTA_CMD_READY, 2000);
    if (!resp) throw new Error("No READY response — board offline, wrong node id, or wrong CAN channel?");
    const accepted = resp[2] === 0x01;
    const hwType = resp[4], rMajor = resp[5], rMinor = resp[6];
    addLog(`   READY: ${accepted ? "accepted" : `REJECTED (reason=${resp[3]})`}, hw=0x${hwType.toString(16).padStart(2, "0")}, reports fw v${rMajor}.${rMinor}`);
    if (!accepted) throw new Error("INIT rejected — board busy or hardware-type mismatch.");
    const isBl = rMajor === 0;
    const prevHw = round1Hw.get(node!);
    if (prevHw !== undefined && prevHw !== hwType) {
      addLog(`   WARNING: node ${node} reported hw=0x${prevHw.toString(16)} as the app but hw=0x${hwType.toString(16)} as the bootloader — hw-type mismatch?`);
    }
    round1Hw.set(node!, hwType);
    if (!isBl && (fwMaj < rMajor || (fwMaj === rMajor && fwMin <= rMinor))) {
      addLog(`   WARNING: node ${node} already running v${rMajor}.${rMinor} — pushing v${fwMaj}.${fwMin} is not newer, proceeding anyway`);
    }
    return isBl;
  }, [addLog, ctrl]);

  const doPush = useCallback(async () => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    if (!fileBytes) { toast.error("Load a firmware file first"); return; }
    const target = broadcast ? OTA_BROADCAST_TARGET : nodeId;
    setBusy(true);
    setProgress(0);
    let ok = false;
    try {
      const fw = loadFirmware(fileBytes);
      const totalChunks = fw.length / OTA_CHUNK_PAYLOAD;
      const fwCrc = crc16Ccitt(fw);
      addLog(`Firmware: ${fw.length} bytes (${totalChunks} chunks), CRC16=0x${fwCrc.toString(16).toUpperCase().padStart(4, "0")}`);

      const round1Hw = new Map<number, number>();
      if (broadcast) {
        await doInit(target, true, null, fwMajor, fwMinor, totalChunks, "round 1", round1Hw);
        addLog("   sending START so any running apps reboot into the bootloader");
        ctrl(target, OTA_CMD_START);
        await new Promise((r) => setTimeout(r, 1000));
        await doInit(target, true, null, fwMajor, fwMinor, totalChunks, "round 2, targeting bootloaders", round1Hw);
      } else {
        let isBootloader = await doInit(target, false, nodeId, fwMajor, fwMinor, totalChunks, "round 1", round1Hw);
        if (!isBootloader) {
          addLog("   (that was the running app — sending START to reboot it into the bootloader)");
          ctrl(target, OTA_CMD_START);
          await new Promise((r) => setTimeout(r, 1000));
          isBootloader = await doInit(target, false, nodeId, fwMajor, fwMinor, totalChunks, "round 2, targeting bootloader", round1Hw);
          if (!isBootloader) throw new Error("Still talking to the app after a reboot attempt.");
        }
      }

      addLog("-- START (erasing Slot B)");
      ctrl(target, OTA_CMD_START);
      await new Promise((r) => setTimeout(r, 3000));

      addLog(`-- sending ${totalChunks} chunks`);
      // Send in batches between paced yields, instead of either (a) an
      // `await`-with-timeout after every single chunk (way too slow — waits
      // even a few ms per chunk adds up to real minutes across a full
      // image), or (b) firing chunks with zero delay (too fast — the
      // browser/WebSocket can push frames far faster than a 500 kbps CAN
      // bus + adapter driver can actually drain them, silently dropping
      // chunks before they ever reach the wire — that's a genuinely
      // different failure mode from a protocol RETRANSMIT, since the board
      // never even saw the frame to know to ask for it back).
      //
      // Target the SRS's own documented rate instead of guessing: 3200 fps
      // (UI-F-37 default, UI-NF-10 "one frame every 312 µs, ≤80% bus load
      // at 500 kbps"). CHUNK_BATCH=16 chunks per 5 ms batch = exactly
      // 3200 fps sustained. A rewound duplicate chunk is harmless (the
      // board's chunk handler already ignores one whose index is behind
      // what it's already received), so checking for a RETRANSMIT once per
      // batch instead of once per chunk costs at most a few wasted re-sends.
      const CHUNK_BATCH = 16;
      const BATCH_DELAY_MS = 5; // 16 chunks / 5ms = 3200 fps
      let idx = 0;
      let lastPct = -1;
      let sinceYield = 0;
      const pending: { current: { node: number; idx: number } | null } = { current: null };
      listenerRef.current = {
        matchNode: broadcast ? null : nodeId,
        cmd: OTA_CMD_RETRANSMIT,
        onFrame: (node, data) => {
          if (data.length < 4) return;
          const reqIdx = (data[2] << 8) | data[3];
          if (!pending.current || reqIdx < pending.current.idx) pending.current = { node, idx: reqIdx };
        },
      };
      try {
        while (idx < totalChunks) {
          const chunk = fw.slice(idx * OTA_CHUNK_PAYLOAD, (idx + 1) * OTA_CHUNK_PAYLOAD);
          sendMessage(buildFrame(CAN_ID_OTA_DATA, [(idx >> 8) & 0xff, idx & 0xff, ...chunk]));
          idx += 1;
          sinceYield += 1;

          if (sinceYield >= CHUNK_BATCH || idx >= totalChunks) {
            sinceYield = 0;
            // Paced yield — see the note above CHUNK_BATCH. This both lets
            // the RX effect (a macrotask-driven WS message handler) run, and
            // caps the actual send rate at the bus's documented safe limit.
            await new Promise((r) => setTimeout(r, BATCH_DELAY_MS));
            if (pending.current) {
              const { node, idx: rewindIdx } = pending.current;
              pending.current = null;
              idx = rewindIdx;
              addLog(broadcast
                ? `   RETRANSMIT requested from node ${node}, chunk ${idx}`
                : `   RETRANSMIT requested from chunk ${idx}`);
            }
          }

          const pct = Math.floor((idx * 100) / totalChunks);
          if (pct !== lastPct) { setProgress(pct); lastPct = pct; }
        }
      } finally {
        listenerRef.current = null;
      }

      addLog("-- END");
      ctrl(target, OTA_CMD_END);
      if (!broadcast) {
        const resp = await waitOne(nodeId, OTA_CMD_CHUNK_ACK, 2000);
        if (resp && resp.length >= 5) addLog(`   last good chunk=${(resp[2] << 8) | resp[3]}, errors=${resp[4]}`);
      } else {
        addLog("   (broadcast: collecting CHUNK_ACK from any board that answers)");
        await collectAny(OTA_CMD_CHUNK_ACK, 2000, (n, data) => {
          if (data.length >= 5) addLog(`   node ${n}: last good chunk=${(data[2] << 8) | data[3]}, errors=${data[4]}`);
        });
      }

      addLog("-- VERIFY");
      ctrl(target, OTA_CMD_VERIFY, [(totalChunks >> 8) & 0xff, totalChunks & 0xff, (fwCrc >> 8) & 0xff, fwCrc & 0xff]);
      if (!broadcast) {
        const resp = await waitOne(nodeId, OTA_CMD_VERIFY_RESP, 2000);
        if (!resp) throw new Error("No VERIFY_RESP — retry from START, the download is idempotent.");
        if (resp[2] !== 0x01) throw new Error(`VERIFY FAILED: ${VERIFY_FAIL_REASONS[resp[3]] ?? `reason ${resp[3]}`}`);
        addLog(`   PASS (board CRC16=0x${((resp[4] << 8) | resp[5]).toString(16).toUpperCase().padStart(4, "0")})`);
      } else {
        addLog("   (broadcast: collecting VERIFY_RESP from any board that answers)");
        let seen = 0;
        await collectAny(OTA_CMD_VERIFY_RESP, 2000, (n, data) => {
          if (data.length < 6) return;
          seen += 1;
          if (data[2] === 0x01) addLog(`   node ${n}: PASS (CRC16=0x${((data[4] << 8) | data[5]).toString(16).toUpperCase().padStart(4, "0")})`);
          else addLog(`   node ${n}: FAIL (${VERIFY_FAIL_REASONS[data[3]] ?? `reason ${data[3]}`})`);
        });
        if (seen === 0) addLog("   no VERIFY_RESP heard from any board — check UART logs directly.");
      }

      addLog("-- APPLY — board(s) will copy Slot B -> A and reboot");
      ctrl(target, OTA_CMD_APPLY);
      addLog("Done. Watch the board's boot banner to confirm the new firmware version.");
      ok = true;
      toast.success("OTA push complete");
    } catch (e) {
      addLog(`OTA FAILED: ${e instanceof Error ? e.message : String(e)}`);
      toast.error("OTA push failed");
    } finally {
      setBusy(false);
    }
    return ok;
  }, [isConnected, fileBytes, broadcast, nodeId, fwMajor, fwMinor, addLog, ctrl, doInit, sendMessage]);

  const doCheckVersion = useCallback(async () => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    const target = broadcast ? OTA_BROADCAST_TARGET : nodeId;
    setBusy(true);
    try {
      addLog(`-- Check Version -> target=${broadcast ? "broadcast" : nodeId}`);
      ctrl(target, OTA_CMD_INIT, [0xff, 0, 0, 0, 0]);
      if (broadcast) {
        let seen = 0;
        await collectAny(OTA_CMD_READY, 2000, (n, data) => {
          if (data.length <= 6) return;
          seen += 1;
          const isBl = data[5] === 0;
          addLog(`   node ${n}: hw=0x${data[4].toString(16).padStart(2, "0")}, fw v${data[5]}.${data[6]} — currently running ${isBl ? "bootloader" : "app"}`);
        });
        if (seen === 0) addLog("   no READY heard from any board.");
      } else {
        const resp = await waitOne(nodeId, OTA_CMD_READY, 2000);
        if (!resp || resp.length <= 6) {
          addLog("   no READY response — board offline, wrong node id, or wrong CAN channel?");
        } else {
          const isBl = resp[5] === 0;
          addLog(`   node ${nodeId}: hw=0x${resp[4].toString(16).padStart(2, "0")}, fw v${resp[5]}.${resp[6]} — currently running ${isBl ? "bootloader" : "app"}`);
        }
      }
    } catch (e) {
      addLog(`Check Version FAILED: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }, [isConnected, broadcast, nodeId, addLog, ctrl]);

  // ────────────────────────────────────────────────────────────────────
  // Render
  // ────────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">CAN OTA</h1>
          <p className="text-muted-foreground text-sm">
            Raw firmware push directly over the CAN bus — INIT/READY handshake, chunk streaming, VERIFY, APPLY.
          </p>
        </div>
        <Badge
          variant="outline"
          className={`text-[10px] font-mono ${isConnected ? "border-success/30 text-success bg-success/5" : "border-destructive/30 text-destructive bg-destructive/5"}`}
        >
          {isConnected ? <Wifi className="mr-1 h-3 w-3" /> : <WifiOff className="mr-1 h-3 w-3" />}
          {isConnected ? endpointLabel || "CAN connected" : "Disconnected"}
        </Badge>
      </div>

      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <FileUp className="h-4 w-4 text-primary" /> Firmware
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <input ref={fileInputRef} type="file" accept=".elf,.bin" onChange={onPickFile} className="hidden" />
            <Button size="sm" onClick={() => fileInputRef.current?.click()}>Browse…</Button>
            <span className="text-xs font-mono text-muted-foreground">{fileName ?? "no file selected"}</span>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">FW major</Label>
              <Input type="number" min={0} value={fwMajor} onChange={(e) => setFwMajor(parseInt(e.target.value, 10) || 0)} className="h-8 text-xs font-mono w-20" />
            </div>
            <div>
              <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">FW minor</Label>
              <Input type="number" min={0} value={fwMinor} onChange={(e) => setFwMinor(parseInt(e.target.value, 10) || 0)} className="h-8 text-xs font-mono w-20" />
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Auto-filled from the file's own "Firmware: vX.Y.Z" banner string when present (re-read from disk at
            push time, not cached) — still editable. Works on both .elf and .bin.
          </p>
        </CardContent>
      </Card>

      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Radio className="h-4 w-4 text-primary" /> Target
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <Checkbox checked={broadcast} onCheckedChange={(c) => setBroadcast(c === true)} id="broadcast" />
            <Label htmlFor="broadcast" className="text-xs">Broadcast (all boards)</Label>
          </div>
          {!broadcast && (
            <div className="flex items-end gap-3">
              <div>
                <Label className="text-[9px] uppercase font-bold text-muted-foreground mb-1 block">Node ID (1–100)</Label>
                <Input type="number" min={1} max={100} value={nodeId} onChange={(e) => setNodeId(Math.min(100, Math.max(1, parseInt(e.target.value, 10) || 1)))} className="h-8 text-xs font-mono w-24" />
              </div>
              {knownNodeIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {knownNodeIds.map((n) => (
                    <button
                      key={n}
                      onClick={() => setNodeId(n)}
                      className={`px-2 py-1 rounded border text-[10px] font-mono ${nodeId === n ? "border-primary bg-primary/10 text-primary" : "border-border/30 hover:bg-accent/30"}`}
                    >
                      Node {n}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="flex gap-2">
            <Button onClick={doPush} disabled={busy || !fileBytes}>
              {busy ? "Working…" : "Push Firmware"}
            </Button>
            <Button variant="outline" onClick={doCheckVersion} disabled={busy}>Check Version</Button>
          </div>
          {busy && <Progress value={progress} className="h-2" />}
        </CardContent>
      </Card>

      <Card className="glass-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Log</CardTitle>
        </CardHeader>
        <CardContent>
          {log.length === 0 ? (
            <p className="text-xs text-muted-foreground">No activity yet.</p>
          ) : (
            <div className="space-y-1 max-h-96 overflow-y-auto">
              {log.map((entry, i) => {
                const isWarn = entry.message.includes("WARNING") || entry.message.includes("FAILED") || entry.message.includes("FAIL");
                const isOk = entry.message.includes("PASS") || entry.message.includes("Done.");
                return (
                  <div key={i} className="flex gap-2 text-[10px] font-mono items-start">
                    <span className="text-muted-foreground shrink-0">{entry.ts}</span>
                    {isWarn && <AlertTriangle className="h-3 w-3 text-amber-500 shrink-0 mt-0.5" />}
                    {isOk && <CheckCircle2 className="h-3 w-3 text-success shrink-0 mt-0.5" />}
                    <span className={isWarn ? "text-amber-500" : isOk ? "text-success" : ""}>{entry.message}</span>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
