import { useCallback, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, FileUp, Loader2, Radio, Wifi, WifiOff } from "lucide-react";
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
import { useHermes } from "@/contexts/HermesContext";
import { useOtaPush } from "@/contexts/OtaPushContext";

/**
 * CAN-native OTA page — the actual push/check logic and its progress/log
 * state live in OtaPushContext (always-mounted), not here: this page only
 * holds page-local UI selections (which node to target, the file picker)
 * and renders whatever the context reports. See OtaPushContext.tsx's module
 * docstring for why — a route change unmounts this component, which used
 * to silently kill an in-flight push along with its own display state.
 */

const PHASE_META: Record<string, { label: string; dot: string }> = {
  idle: { label: "Idle", dot: "bg-muted-foreground/40" },
  handshake: { label: "Handshake", dot: "bg-blue-500 animate-pulse" },
  sending: { label: "Sending", dot: "bg-blue-500 animate-pulse" },
  verifying: { label: "Verifying", dot: "bg-amber-500 animate-pulse" },
  applying: { label: "Applying", dot: "bg-amber-500 animate-pulse" },
  success: { label: "Installed", dot: "bg-success" },
  failed: { label: "Failed", dot: "bg-destructive" },
};

function detectFwVersion(bytes: Uint8Array): { major: number; minor: number; patch: number } | null {
  const text = new TextDecoder("latin1").decode(bytes);
  const m = /Firmware:\s*v(\d+)\.(\d+)\.(\d+)/.exec(text);
  if (!m) return null;
  return { major: parseInt(m[1], 10), minor: parseInt(m[2], 10), patch: parseInt(m[3], 10) };
}

export default function CanOta() {
  const { status: tcpStatus, activeEndpoint } = useTcpStream();
  const { boards, getConfig } = useBoards();
  // Shows the operator-assigned Board Configuration name instead of the raw
  // NodeID, falling back to "Node N" for boards that haven't been named.
  const boardLabelOf = useCallback(
    (nid: number) => {
      const name = getConfig(`Node ${nid}`).boardName;
      return name || `Node ${nid}`;
    },
    [getConfig],
  );
  const {
    otaFileName: fileName, otaFileBytes: fileBytes, otaFwMajor: fwMajor, otaFwMinor: fwMinor,
    setOtaFile, setOtaFwMajor: setFwMajor, setOtaFwMinor: setFwMinor,
  } = useHermes();
  const { busy, progress, etaText, phase, installedVersion, log, doPush, doCheckVersion, addLog } = useOtaPush();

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

  const [broadcast, setBroadcast] = useState(false);
  const [nodeId, setNodeId] = useState(1);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const onPickFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    setOtaFile(file.name, buf);
    const ver = detectFwVersion(buf);
    if (ver) {
      setFwMajor(ver.major);
      setFwMinor(ver.minor);
      addLog(`Loaded ${file.name} — auto-detected v${ver.major}.${ver.minor}.${ver.patch} from the file's own banner string.`);
    } else {
      addLog(`Loaded ${file.name} — no "Firmware: vX.Y.Z" banner found; enter major/minor manually.`);
    }
  }, [setOtaFile, setFwMajor, setFwMinor, addLog]);

  const handlePush = useCallback(() => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    doPush(broadcast, nodeId);
  }, [isConnected, doPush, broadcast, nodeId]);

  const handleCheckVersion = useCallback(() => {
    if (!isConnected) { toast.error("Connect to the CAN bus first (Connect page)"); return; }
    doCheckVersion(broadcast, nodeId);
  }, [isConnected, doCheckVersion, broadcast, nodeId]);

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
                      {boardLabelOf(n)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {installedVersion && (
            <div className="flex items-center gap-2 text-xs rounded-md border border-border/30 px-3 py-2 bg-muted/20">
              {installedVersion.isBootloader
                ? <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                : <CheckCircle2 className="h-3.5 w-3.5 text-success shrink-0" />}
              <span>
                {installedVersion.node === "broadcast" ? "Last seen" : boardLabelOf(Number(installedVersion.node))} — running{" "}
                <span className="font-mono font-semibold">v{installedVersion.major}.{installedVersion.minor}</span>{" "}
                ({installedVersion.isBootloader ? "bootloader — no app installed" : "app"}), hw=0x{installedVersion.hw.toString(16).padStart(2, "0")}
              </span>
            </div>
          )}
          <div className="flex gap-2">
            <Button onClick={handlePush} disabled={busy || !fileBytes}>
              {busy ? "Working…" : "Push Firmware"}
            </Button>
            <Button variant="outline" onClick={handleCheckVersion} disabled={busy}>Check Version</Button>
          </div>
          {(busy || phase === "success" || phase === "failed") && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-1.5">
                  {busy
                    ? <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                    : <span className={`inline-block h-2 w-2 rounded-full ${PHASE_META[phase].dot}`} />}
                  <span className="font-medium">{PHASE_META[phase].label}</span>
                  {busy && etaText && <span className="text-muted-foreground">({etaText})</span>}
                </div>
                <span className="font-mono text-muted-foreground">{progress}%</span>
              </div>
              <Progress value={progress} className="h-2" />
            </div>
          )}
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
