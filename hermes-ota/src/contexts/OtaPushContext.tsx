import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from "react";
import { toast } from "sonner";
import { useTcpStream } from "@/hooks/useTcpStream";
import { useHermes } from "@/contexts/HermesContext";

/**
 * CAN-native OTA push — pushes a raw (unwrapped) firmware image directly
 * over the CAN bus, per the Hercules bootloader protocol confirmed working
 * in can_gui.py (Tools/can_test_ota.py). This is a DIFFERENT system from
 * the Hermes/MQTT "Firmware Library": no server upload, no HRMS header —
 * the .elf/.bin is read client-side and streamed as raw CAN frames.
 *
 * Lives in its own always-mounted provider (not local state on CanOta.tsx)
 * for the same reason otaFileName/otaFileBytes were lifted to HermesContext
 * — a route change unmounts the page component, which would otherwise both
 * wipe the progress/log display AND kill the RX-dispatch effect that
 * doInit/doPush's waitOne/collectAny rely on to ever see a CAN response,
 * silently breaking any push still in flight the moment you navigate away.
 *
 * Wire protocol (all confirmed against can_gui.py, not just the SRS text):
 *   TX 0x600  OTA_CTRL   : [cmd][target(0xFF=broadcast, else NodeID)][...]
 *   TX 0x6FF  OTA_DATA   : [chunk_hi][chunk_lo][6 bytes payload]
 *   RX 0x580+N OTA_RESP  : [cmd][...] — response is per-node addressed by CAN ID,
 *                           even though the request always goes out on 0x600.
 */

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

// ── ELF -> flat binary (PT_LOAD extraction), CRC16-CCITT ────────────────────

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

function loadFirmware(raw: Uint8Array): Uint8Array {
  const flat = isElf(raw) ? elfToFlatBinary(raw) : raw;
  if (flat.length % OTA_CHUNK_PAYLOAD === 0) return flat;
  const padded = new Uint8Array(flat.length + (OTA_CHUNK_PAYLOAD - (flat.length % OTA_CHUNK_PAYLOAD)));
  padded.set(flat);
  padded.fill(0xff, flat.length);
  return padded;
}

function buildFrame(canId: number, bytes: number[]): string {
  const id = canId.toString(16).toUpperCase().padStart(3, "0");
  const data = bytes.map((b) => (b & 0xff).toString(16).toUpperCase().padStart(2, "0")).join("");
  return `${id}#${data}\n`;
}

export interface OtaLogEntry {
  ts: string;
  message: string;
}

export type OtaPhase = "idle" | "handshake" | "sending" | "verifying" | "applying" | "success" | "failed";

export interface OtaVersionInfo {
  node: number | "broadcast";
  hw: number;
  major: number;
  minor: number;
  isBootloader: boolean;
}

interface OtaPushContextValue {
  busy: boolean;
  progress: number;
  etaText: string | null;
  phase: OtaPhase;
  installedVersion: OtaVersionInfo | null;
  log: OtaLogEntry[];
  doPush: (broadcast: boolean, nodeId: number) => Promise<boolean>;
  doCheckVersion: (broadcast: boolean, nodeId: number) => Promise<void>;
  addLog: (message: string) => void;
}

const OtaPushContext = createContext<OtaPushContextValue | null>(null);

export function OtaPushProvider({ children }: { children: ReactNode }) {
  const { feed, sendMessage } = useTcpStream();
  const { otaFileBytes: fileBytes, otaFwMajor: fwMajor, otaFwMinor: fwMinor } = useHermes();

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [etaText, setEtaText] = useState<string | null>(null);
  const [phase, setPhase] = useState<OtaPhase>("idle");
  const [installedVersion, setInstalledVersion] = useState<OtaVersionInfo | null>(null);
  const [log, setLog] = useState<OtaLogEntry[]>([]);
  const sendStartRef = useRef<number | null>(null);

  const addLog = useCallback((message: string) => {
    setLog((prev) => [...prev, { ts: new Date().toLocaleTimeString([], { hour12: false }), message }].slice(-300));
  }, []);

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
    const initPayload = [0xff, fwMaj, fwMin, (totalChunks >> 8) & 0xff, totalChunks & 0xff];

    if (isBroadcast) {
      addLog(`-- INIT (${roundLabel}) -> target=broadcast`);
      ctrl(target, OTA_CMD_INIT, initPayload);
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

    // A single dropped frame — the INIT request itself, or the READY reply
    // — is normal, transient noise on a physical CAN bus, not a real fault.
    // An explicit REJECT can also be transient (board momentarily busy with
    // something else, e.g. a sequencer command from another page) rather
    // than a permanent hardware-type mismatch. The VERIFY step already
    // retries the whole transfer for exactly this class of flakiness; INIT
    // is this session's very first frame exchange and just as exposed to
    // it, so both failure modes get retried here too instead of aborting
    // the whole push on one missed 2s window or one busy-board rejection.
    const MAX_INIT_ATTEMPTS = 3;
    let resp: number[] | null = null;
    let lastRejectReason: number | null = null;
    for (let attempt = 1; attempt <= MAX_INIT_ATTEMPTS; attempt++) {
      addLog(attempt === 1
        ? `-- INIT (${roundLabel}) -> target=${node}`
        : `-- INIT (${roundLabel}) retry ${attempt}/${MAX_INIT_ATTEMPTS} -> target=${node}`);
      ctrl(target, OTA_CMD_INIT, initPayload);
      const attemptResp = await waitOne(node!, OTA_CMD_READY, 2000);
      if (attemptResp && attemptResp[2] === 0x01) { resp = attemptResp; break; }
      if (attemptResp) {
        lastRejectReason = attemptResp[3];
        addLog(`   READY: REJECTED (reason=${attemptResp[3]}) — board busy? retrying...`);
      }
    }
    if (!resp) {
      throw new Error(lastRejectReason !== null
        ? `INIT rejected after ${MAX_INIT_ATTEMPTS} attempts (reason=${lastRejectReason}) — board busy or hardware-type mismatch.`
        : `No READY response after ${MAX_INIT_ATTEMPTS} attempts — board offline, wrong node id, or wrong CAN channel?`);
    }
    const hwType = resp[4], rMajor = resp[5], rMinor = resp[6];
    addLog(`   READY: accepted, hw=0x${hwType.toString(16).padStart(2, "0")}, reports fw v${rMajor}.${rMinor}`);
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

  const doPush = useCallback(async (broadcast: boolean, nodeId: number): Promise<boolean> => {
    if (!fileBytes) { toast.error("Load a firmware file first"); return false; }
    const target = broadcast ? OTA_BROADCAST_TARGET : nodeId;
    setBusy(true);
    setProgress(0);
    setEtaText(null);
    setPhase("handshake");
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

      // Chunk loss over the physical bus (a sustained drop the board never
      // even saw, so it has nothing to RETRANSMIT-request) only surfaces at
      // the very end, as a VERIFY timeout/failure — after the whole image
      // was already sent once. The transfer is idempotent (START re-erases
      // Slot B), so instead of making the operator notice and manually
      // re-click, retry the whole START->chunks->END->VERIFY cycle a few
      // times automatically before giving up.
      const MAX_VERIFY_ATTEMPTS = 3;
      let verified = false;
      let lastAttemptErr: unknown = null;
      for (let attempt = 1; attempt <= MAX_VERIFY_ATTEMPTS && !verified; attempt++) {
        if (attempt > 1) addLog(`-- retry ${attempt}/${MAX_VERIFY_ATTEMPTS} (re-erasing Slot B, resending all chunks)`);
        try {
          addLog("-- START (erasing Slot B)");
          ctrl(target, OTA_CMD_START);
          await new Promise((r) => setTimeout(r, 3000));

          setPhase("sending");
          addLog(`-- sending ${totalChunks} chunks`);
          // Pace one chunk at a time with a wait+RETRANSMIT-check after each,
          // matching can_gui.py's do_ota_push (the validated reference tool —
          // see its per-chunk _ota_wait_for(..., 0.002) call). That works out
          // to ~500 fps sustained, not the ~3200 fps this used to burst at
          // (16 chunks fired back-to-back, checked only once per batch). The
          // higher rate matched the SRS's documented *bus* capacity, but the
          // real bottleneck turned out to be the board's own flash-write
          // throughput while receiving — confirmed by a real push that sent
          // 100% of the chunks yet the board's own CHUNK_ACK reported it only
          // ever got to chunk 2751/7382 (errors=0 — falling behind, not
          // corruption), on every one of 3 retries. RETRANSMIT alone can't
          // fix a sustained rate mismatch, only isolated frame loss, so this
          // slows the whole transfer down to what the board can actually keep
          // up with instead of outrunning it and never catching back up.
          const CHUNK_DELAY_MS = 2;
          let idx = 0;
          let lastPct = -1;
          sendStartRef.current = Date.now();
          setEtaText(`~${Math.ceil((totalChunks * CHUNK_DELAY_MS) / 1000)}s`);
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

              await new Promise((r) => setTimeout(r, CHUNK_DELAY_MS));
              if (pending.current) {
                const { node, idx: rewindIdx } = pending.current;
                pending.current = null;
                idx = rewindIdx;
                addLog(broadcast
                  ? `   RETRANSMIT requested from node ${node}, chunk ${idx}`
                  : `   RETRANSMIT requested from chunk ${idx}`);
              }

              const pct = Math.floor((idx * 100) / totalChunks);
              if (pct !== lastPct) {
                setProgress(pct);
                lastPct = pct;
                // Re-estimate from the actual elapsed rate (not just the
                // fixed per-chunk delay) so RETRANSMIT rewinds are reflected
                // in the countdown instead of it silently running fast.
                if (sendStartRef.current !== null && idx > 0) {
                  const elapsedMs = Date.now() - sendStartRef.current;
                  const remainingMs = (elapsedMs / idx) * (totalChunks - idx);
                  const remainingS = Math.ceil(remainingMs / 1000);
                  setEtaText(remainingS <= 0 ? "almost done" : `~${remainingS}s remaining`);
                }
              }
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

          setPhase("verifying");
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
            let anyFail = false;
            await collectAny(OTA_CMD_VERIFY_RESP, 2000, (n, data) => {
              if (data.length < 6) return;
              seen += 1;
              if (data[2] === 0x01) addLog(`   node ${n}: PASS (CRC16=0x${((data[4] << 8) | data[5]).toString(16).toUpperCase().padStart(4, "0")})`);
              else { anyFail = true; addLog(`   node ${n}: FAIL (${VERIFY_FAIL_REASONS[data[3]] ?? `reason ${data[3]}`})`); }
            });
            if (seen === 0) throw new Error("No VERIFY_RESP heard from any board — retry from START, the download is idempotent.");
            if (anyFail) throw new Error("VERIFY FAILED on at least one board — see log above.");
          }
          verified = true;
        } catch (e) {
          lastAttemptErr = e;
        }
      }
      if (!verified) throw (lastAttemptErr instanceof Error ? lastAttemptErr : new Error(String(lastAttemptErr ?? "OTA failed after retries")));

      setPhase("applying");
      addLog("-- APPLY — board(s) will copy Slot B -> A and reboot");
      ctrl(target, OTA_CMD_APPLY);
      addLog("Waiting 3 s for reboot before confirming the installed version...");
      await new Promise((r) => setTimeout(r, 3000));

      // Confirm what's actually running post-reboot, same INIT-based check
      // as the standalone "Check Version" button — this is real, re-queried
      // state, not just an assumption that APPLY worked. Retry a few rounds:
      // copying Slot B -> Slot A and rebooting can take longer than one 2s
      // window on real hardware, and a single missed attempt used to leave
      // installedVersion silently unset with no feedback at all.
      const MAX_POST_APPLY_ATTEMPTS = 5;
      let confirmed = false;
      for (let attempt = 1; attempt <= MAX_POST_APPLY_ATTEMPTS && !confirmed; attempt++) {
        ctrl(target, OTA_CMD_INIT, [0xff, 0, 0, 0, 0]);
        if (broadcast) {
          let last: OtaVersionInfo | null = null;
          await collectAny(OTA_CMD_READY, 2000, (n, data) => {
            if (data.length <= 6) return;
            const isBl = data[5] === 0;
            addLog(`   node ${n}: post-update fw v${data[5]}.${data[6]} — running ${isBl ? "bootloader" : "app"}`);
            last = { node: n, hw: data[4], major: data[5], minor: data[6], isBootloader: isBl };
          });
          if (last) { setInstalledVersion(last); confirmed = true; }
        } else {
          const resp = await waitOne(nodeId, OTA_CMD_READY, 2000);
          if (resp && resp.length > 6) {
            const isBl = resp[5] === 0;
            addLog(`   node ${nodeId}: post-update fw v${resp[5]}.${resp[6]} — running ${isBl ? "bootloader" : "app"}`);
            setInstalledVersion({ node: nodeId, hw: resp[4], major: resp[5], minor: resp[6], isBootloader: isBl });
            confirmed = true;
          }
        }
        if (!confirmed && attempt < MAX_POST_APPLY_ATTEMPTS) {
          addLog(`   no response yet (attempt ${attempt}/${MAX_POST_APPLY_ATTEMPTS}) — board may still be rebooting, retrying...`);
        }
      }
      if (!confirmed) {
        addLog("   board didn't respond after reboot — it may still be booting; click \"Check Version\" once it's back online.");
      }

      addLog("Done. Watch the board's boot banner to confirm the new firmware version.");
      setPhase("success");
      ok = true;
      toast.success("OTA push complete");
    } catch (e) {
      setPhase("failed");
      addLog(`OTA FAILED: ${e instanceof Error ? e.message : String(e)}`);
      toast.error("OTA push failed");
    } finally {
      setEtaText(null);
      setBusy(false);
    }
    return ok;
  }, [fileBytes, fwMajor, fwMinor, addLog, ctrl, doInit, sendMessage]);

  const doCheckVersion = useCallback(async (broadcast: boolean, nodeId: number) => {
    const target = broadcast ? OTA_BROADCAST_TARGET : nodeId;
    setBusy(true);
    try {
      addLog(`-- Check Version -> target=${broadcast ? "broadcast" : nodeId}`);
      ctrl(target, OTA_CMD_INIT, [0xff, 0, 0, 0, 0]);
      if (broadcast) {
        let seen = 0;
        let last: OtaVersionInfo | null = null;
        await collectAny(OTA_CMD_READY, 2000, (n, data) => {
          if (data.length <= 6) return;
          seen += 1;
          const isBl = data[5] === 0;
          addLog(`   node ${n}: hw=0x${data[4].toString(16).padStart(2, "0")}, fw v${data[5]}.${data[6]} — currently running ${isBl ? "bootloader" : "app"}`);
          last = { node: n, hw: data[4], major: data[5], minor: data[6], isBootloader: isBl };
        });
        if (seen === 0) addLog("   no READY heard from any board.");
        setInstalledVersion(last);
      } else {
        const resp = await waitOne(nodeId, OTA_CMD_READY, 2000);
        if (!resp || resp.length <= 6) {
          addLog("   no READY response — board offline, wrong node id, or wrong CAN channel?");
        } else {
          const isBl = resp[5] === 0;
          addLog(`   node ${nodeId}: hw=0x${resp[4].toString(16).padStart(2, "0")}, fw v${resp[5]}.${resp[6]} — currently running ${isBl ? "bootloader" : "app"}`);
          setInstalledVersion({ node: nodeId, hw: resp[4], major: resp[5], minor: resp[6], isBootloader: isBl });
        }
      }
    } catch (e) {
      addLog(`Check Version FAILED: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }, [addLog, ctrl]);

  const value = useMemo<OtaPushContextValue>(
    () => ({ busy, progress, etaText, phase, installedVersion, log, doPush, doCheckVersion, addLog }),
    [busy, progress, etaText, phase, installedVersion, log, doPush, doCheckVersion, addLog],
  );

  return <OtaPushContext.Provider value={value}>{children}</OtaPushContext.Provider>;
}

export function useOtaPush() {
  const ctx = useContext(OtaPushContext);
  if (!ctx) throw new Error("useOtaPush must be used inside OtaPushProvider");
  return ctx;
}
