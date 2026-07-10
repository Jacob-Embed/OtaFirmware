import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Activity,
  CheckCircle2,
  Cpu,
  FileUp,
  Loader2,
  Network,
  Pencil,
  Play,
  Plug,
  RefreshCw,
  ServerCog,
  ShieldCheck,
  Square,
  Trash2,
  Usb,
  Waves,
  Bluetooth,
  UploadCloud,
  Wifi,
  WifiOff,
  XCircle,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { useHermes, Board, FirmwareInfo, OtaSession } from "@/contexts/HermesContext";
import logo from "@/assets/hermes-logo.svg";

const SESSION_COLORS: Record<string, string> = {
  INIT:        "border-sky-500/40 text-sky-300",
  READY:       "border-sky-500/40 text-sky-300",
  DOWNLOADING: "border-amber-500/40 text-amber-300",
  VERIFY:      "border-amber-500/40 text-amber-300",
  COMMIT:      "border-violet-500/40 text-violet-300",
  COMMITTED:   "border-emerald-500/40 text-emerald-300",
  FAILED:      "border-red-500/40 text-red-300",
  ABORTED:     "border-red-500/40 text-red-300",
};

const fmtBytes = (n: number) => {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
};

const fmtTime = (ts: number) => {
  if (!ts) return "—";
  const d = new Date(ts * (ts < 1e12 ? 1000 : 1));
  return d.toLocaleTimeString();
};

const ageMs = (ts: number) => {
  const ms = ts < 1e12 ? ts * 1000 : ts;
  return Date.now() - ms;
};

// Mirrors ota/main.py's _semver_tuple/_semver_lt — used here only to warn the
// operator proactively (UI-F-34a). The server remains the actual enforcement
// point (anti-rollback still hard-blocks strictly-older pushes).
const semverTuple = (v: string): [number, number, number] => {
  const parts = (v || "0.0.0").split(".");
  const nums = parts.slice(0, 3).map((p) => parseInt(p, 10) || 0);
  while (nums.length < 3) nums.push(0);
  return [nums[0], nums[1], nums[2]];
};
const semverLte = (a: string, b: string) => {
  const [a0, a1, a2] = semverTuple(a);
  const [b0, b1, b2] = semverTuple(b);
  return a0 !== b0 ? a0 < b0 : a1 !== b1 ? a1 < b1 : a2 <= b2;
};

/** Minimal CAN bus bridge status — reuses the backend's existing /ws/bus
 * endpoint (the same one BoardControl/SequenceControl used to talk through)
 * without needing the old TcpContext machinery. Requires a token since
 * /ws/bus is behind auth, same as /ws/events. */
function useCanBridge(apiBase: string, token: string | null) {
  const [status, setStatus] = useState<"disconnected" | "connecting" | "connected" | "error">("disconnected");
  const [frames, setFrames] = useState(0);
  const wsRef = useRef<WebSocket | null>(null);

  const connect = useCallback(() => {
    if (wsRef.current || !token) return;
    setStatus("connecting");
    const wsUrl = `${apiBase.replace(/^http/, "ws")}/ws/bus?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => ws.send(JSON.stringify({ interface: "mqtt" }));
    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data.status) setStatus("connected");
        if (data.message) setFrames((c) => c + 1);
      } catch { /* ignore malformed frame */ }
    };
    ws.onerror = () => setStatus("error");
    ws.onclose = () => { setStatus("disconnected"); wsRef.current = null; };
    wsRef.current = ws;
  }, [apiBase, token]);

  const disconnect = useCallback(() => {
    wsRef.current?.close();
    wsRef.current = null;
    setStatus("disconnected");
    setFrames(0);
  }, []);

  useEffect(() => () => wsRef.current?.close(), []);

  return { status, frames, connect, disconnect };
}

type LinkTab = "ethernet" | "can" | "serial";

export default function HermesOta() {
  const {
    connected, brokerState, boards, sessions, events, config, token,
    firmwareLibrary, activeFirmwareName, activeFirmware,
    uploadFirmware, activateFirmware, overrideFirmwareVersion, deleteFirmware,
    bulkTransport, setBulkTransport, tcpPushState, startTcpPush, stopTcpPush,
    serialPorts, refreshSerialPorts, serialLinkState, connectSerial, disconnectSerial,
    startOta, abortOta, startBroker, stopBroker, refreshBoards, removeBoard,
  } = useHermes();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [linkTab, setLinkTab] = useState<LinkTab>("ethernet");
  const [serialPort, setSerialPort] = useState<string>("");
  const [serialBaud, setSerialBaud] = useState<number>(115200);
  const canBridge = useCanBridge(config.apiBase, token);

  const onlineBoards = useMemo(() => boards.filter((b) => b.online), [boards]);
  const activeSessions = useMemo(
    () => sessions.filter((s) => !["COMMITTED", "FAILED", "ABORTED"].includes(s.state)),
    [sessions],
  );

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelected(new Set(onlineBoards.map((b) => b.board_id)));
  }, [onlineBoards]);
  const selectNone = useCallback(() => setSelected(new Set()), []);

  const onPickFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    try {
      const info = await uploadFirmware(file);
      toast.success("Firmware loaded", {
        description: `v${info.fw_version} · ${fmtBytes(info.image_size)} · sha256=${info.image_sha256.slice(0, 12)}…`,
      });
    } catch (err) {
      toast.error("Upload failed", { description: String(err) });
    } finally {
      setUploading(false);
    }
  }, [uploadFirmware]);

  const onStart = useCallback(async () => {
    if (!activeFirmwareName) return toast.error("Load or activate a firmware image first");
    const ids = [...selected];
    if (ids.length === 0) return toast.error("Select at least one board");
    try {
      const res = await startOta(ids, activeFirmwareName);
      toast.success(`OTA started on ${res.sessions.length} board(s)`);
    } catch (err) {
      toast.error("Start failed", { description: String(err) });
    }
  }, [activeFirmwareName, selected, startOta]);

  const onOverrideVersion = useCallback(async (filename: string, fwVersion: string) => {
    try {
      await overrideFirmwareVersion(filename, fwVersion);
      toast.success(`${filename} version set to v${fwVersion}`);
    } catch (err) {
      toast.error("Version override failed", { description: String(err) });
    }
  }, [overrideFirmwareVersion]);

  // UI-F-34a — proactive, non-blocking warning: which selected+online boards
  // are already on a version that's the same as or newer than the active
  // image. The server still hard-blocks strictly-older pushes independently.
  const rollbackWarnings = useMemo(() => {
    if (!activeFirmware) return [];
    return boards
      .filter((b) => selected.has(b.board_id) && semverLte(activeFirmware.fw_version, b.fw_version))
      .map((b) => `${b.board_id}: already running v${b.fw_version} — v${activeFirmware.fw_version} is not newer`);
  }, [boards, selected, activeFirmware]);

  const onAbort = useCallback(async (s: OtaSession) => {
    try {
      await abortOta(s.session_id);
      toast.success(`Aborted ${s.board_id}`);
    } catch (err) {
      toast.error("Abort failed", { description: String(err) });
    }
  }, [abortOta]);

  const onToggleBulkTransport = useCallback(async (mode: "http" | "tcp") => {
    try {
      await setBulkTransport(mode);
    } catch (err) {
      toast.error("Transport switch failed", { description: String(err) });
    }
  }, [setBulkTransport]);

  const onSerialConnect = useCallback(async () => {
    if (!serialPort) return toast.error("Pick a serial port first");
    try {
      await connectSerial(serialPort, serialBaud);
      toast.success(`Connected ${serialPort} @ ${serialBaud} baud`);
    } catch (err) {
      toast.error("Serial connect failed", { description: String(err) });
    }
  }, [serialPort, serialBaud, connectSerial]);

  // ── render
  return (
    <div className="space-y-4 max-w-[1500px] mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <img src={logo} alt="Hermes" className="h-8 w-8" />
          <div>
            <h1 className="text-xl font-bold tracking-tight">Hermes OTA</h1>
            <p className="text-xs text-muted-foreground">
              MQTT control · HTTP/TCP bulk transfer · CAN/USB/UART board link · ECDSA signature · dual-bank rollback
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className={connected ? "border-emerald-500/40 text-emerald-400" : "border-red-500/40 text-red-400"}>
            {connected ? <Wifi className="h-3 w-3 mr-1" /> : <WifiOff className="h-3 w-3 mr-1" />}
            {connected ? "Backend connected" : "Backend offline"}
          </Badge>
          <Badge variant="outline" className={
            brokerState === "running" ? "border-emerald-500/40 text-emerald-400" :
            brokerState === "starting" ? "border-amber-500/40 text-amber-400" :
            brokerState === "error" ? "border-red-500/40 text-red-400" :
            "border-muted-foreground/40 text-muted-foreground"
          }>
            <ServerCog className="h-3 w-3 mr-1" />
            Broker {brokerState}
          </Badge>
        </div>
      </div>

      {/* Broker controls */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <ServerCog className="h-4 w-4" /> MQTT Broker <span className="text-[10px] text-muted-foreground font-normal">(control plane)</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex items-center gap-2 text-xs">
          <Button onClick={() => startBroker()} disabled={brokerState === "running" || brokerState === "starting"} size="sm" variant="outline">
            Start broker
          </Button>
          <Button onClick={() => stopBroker()} disabled={brokerState === "stopped"} size="sm" variant="ghost">
            Stop broker
          </Button>
          <Button onClick={() => refreshBoards()} size="sm" variant="ghost">
            Refresh fleet
          </Button>
          <span className="text-muted-foreground ml-auto">
            tcp://0.0.0.0:1883 (in-process amqtt) · file server: http://localhost:8101
          </span>
        </CardContent>
      </Card>

      {/* Bulk transport */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <UploadCloud className="h-4 w-4" /> Bulk Transport <span className="text-[10px] text-muted-foreground font-normal">(firmware bytes)</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-xs">
          <Button size="sm" variant={bulkTransport === "http" ? "default" : "outline"} onClick={() => onToggleBulkTransport("http")}>
            HTTP
          </Button>
          <Button size="sm" variant={bulkTransport === "tcp" ? "default" : "outline"} onClick={() => onToggleBulkTransport("tcp")}>
            Raw TCP
          </Button>
          {bulkTransport === "tcp" && (
            <>
              <Button onClick={() => startTcpPush()} disabled={tcpPushState.state === "running" || tcpPushState.state === "starting"} size="sm" variant="outline">
                Start TCP server
              </Button>
              <Button onClick={() => stopTcpPush()} disabled={tcpPushState.state === "stopped"} size="sm" variant="ghost">
                Stop TCP server
              </Button>
              <Badge variant="outline" className={
                tcpPushState.state === "running" ? "border-emerald-500/40 text-emerald-400" :
                tcpPushState.state === "error" ? "border-red-500/40 text-red-400" :
                "border-muted-foreground/40 text-muted-foreground"
              }>
                {tcpPushState.state}{tcpPushState.port ? ` · port ${tcpPushState.port}` : ""}
              </Badge>
            </>
          )}
          <span className="text-muted-foreground ml-auto">control plane stays MQTT-only — this only changes how the .bin itself is fetched</span>
        </CardContent>
      </Card>

      {/* Board Link */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <Network className="h-4 w-4" /> Board Link <span className="text-[10px] text-muted-foreground font-normal">(how a board reaches this host)</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant={linkTab === "ethernet" ? "default" : "outline"} className="h-7 text-[11px] gap-1" onClick={() => setLinkTab("ethernet")}>
              <Wifi className="h-3 w-3" /> Ethernet / MQTT
            </Button>
            <Button size="sm" variant={linkTab === "can" ? "default" : "outline"} className="h-7 text-[11px] gap-1" onClick={() => setLinkTab("can")}>
              <Activity className="h-3 w-3" /> CAN bus
            </Button>
            <Button size="sm" variant={linkTab === "serial" ? "default" : "outline"} className="h-7 text-[11px] gap-1" onClick={() => setLinkTab("serial")}>
              <Usb className="h-3 w-3" /> USB / UART
            </Button>
            <Button size="sm" variant="outline" disabled className="h-7 text-[11px] gap-1 opacity-50" title="Planned — needs OS BLE pairing support">
              <Bluetooth className="h-3 w-3" /> BLE (planned)
            </Button>
            <Button size="sm" variant="outline" disabled className="h-7 text-[11px] gap-1 opacity-50" title="Planned — needs Modbus register mapping">
              <Waves className="h-3 w-3" /> RS-485 (planned)
            </Button>
          </div>

          {linkTab === "ethernet" && (
            <div className="text-xs text-muted-foreground p-3 border border-dashed rounded">
              Default link for every board — boards announce and receive OTA commands directly over
              MQTT/IP. No setup needed; this is what the Fleet list below already shows.
            </div>
          )}

          {linkTab === "can" && (
            <div className="flex items-center gap-2 text-xs">
              <span className={`h-2 w-2 rounded-full ${canBridge.status === "connected" ? "bg-emerald-400 animate-pulse" : "bg-muted-foreground/40"}`} />
              <span className="font-mono">{canBridge.status}</span>
              <span className="text-muted-foreground font-mono">{canBridge.frames} frames</span>
              {canBridge.status === "connected" ? (
                <Button onClick={canBridge.disconnect} size="sm" variant="ghost" className="h-7 text-[11px]">Disconnect</Button>
              ) : (
                <Button onClick={canBridge.connect} size="sm" variant="outline" className="h-7 text-[11px]" disabled={canBridge.status === "connecting"}>
                  {canBridge.status === "connecting" ? <Loader2 className="h-3 w-3 mr-1 animate-spin" /> : null}
                  Connect bridge
                </Button>
              )}
              <span className="text-muted-foreground">— telemetry bridge only (DI/DO); OTA control still goes over MQTT for these boards</span>
            </div>
          )}

          {linkTab === "serial" && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Select value={serialPort} onValueChange={setSerialPort} disabled={serialLinkState.state === "connected"}>
                  <SelectTrigger className="h-8 w-56"><SelectValue placeholder="Select a COM port" /></SelectTrigger>
                  <SelectContent>
                    {serialPorts.map((p) => (
                      <SelectItem key={p.port} value={p.port}>
                        {p.port} {p.description ? `— ${p.description}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={String(serialBaud)} onValueChange={(v) => setSerialBaud(Number(v))} disabled={serialLinkState.state === "connected"}>
                  <SelectTrigger className="h-8 w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="9600">9600</SelectItem>
                    <SelectItem value="115200">115200</SelectItem>
                    <SelectItem value="230400">230400</SelectItem>
                    <SelectItem value="460800">460800</SelectItem>
                    <SelectItem value="921600">921600</SelectItem>
                  </SelectContent>
                </Select>
                <Button onClick={() => refreshSerialPorts()} size="sm" variant="ghost" className="h-8 gap-1 text-[11px]">
                  <RefreshCw className="h-3 w-3" /> Refresh
                </Button>
                {serialLinkState.state === "connected" ? (
                  <Button onClick={() => disconnectSerial()} size="sm" variant="ghost" className="h-8 text-[11px] gap-1">
                    <Plug className="h-3 w-3" /> Disconnect
                  </Button>
                ) : (
                  <Button onClick={onSerialConnect} size="sm" className="h-8 text-[11px] gap-1">
                    <Plug className="h-3 w-3" /> Connect
                  </Button>
                )}
                <Badge variant="outline" className={serialLinkState.state === "connected" ? "border-emerald-500/40 text-emerald-400" : "border-muted-foreground/40 text-muted-foreground"}>
                  {serialLinkState.state}{serialLinkState.board_id ? ` · ${serialLinkState.board_id}` : ""}
                </Badge>
              </div>
              {serialPorts.length === 0 && (
                <div className="text-[11px] text-muted-foreground">
                  No serial ports detected. Plug in a USB-serial adapter and click Refresh.
                  Requires <code className="font-mono">pyserial</code> on the backend.
                </div>
              )}
              <div className="text-[11px] text-muted-foreground">
                USB and UART are the same link — both are just COM ports. The board on the other end
                must speak the 2-byte length-prefixed protobuf framing documented in <code className="font-mono">ota/serial_link.py</code>.
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Firmware library */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <FileUp className="h-4 w-4" /> Firmware Library
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex items-center gap-2">
            <input ref={fileRef} type="file" accept=".bin,.elf" onChange={onPickFile} className="hidden" />
            <Button onClick={() => fileRef.current?.click()} disabled={uploading} size="sm" className="gap-1">
              {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileUp className="h-3 w-3" />}
              Load .bin / .elf
            </Button>
            <span className="text-xs text-muted-foreground">
              A pre-signed .bin uploads as-is. A raw .elf or flat .bin is auto-extracted and wrapped as an
              UNSIGNED image (refused if signed firmware is required by policy) — pick which one is active
              before starting OTA.
            </span>
          </div>

          {firmwareLibrary.length === 0 ? (
            <div className="text-xs text-muted-foreground p-3 border border-dashed rounded">
              No images loaded. Drop in a raw .elf/.bin (auto-wrapped unsigned) or a signed .bin from ota/sign_image.py.
            </div>
          ) : (
            <div className="space-y-1">
              {firmwareLibrary.map((f) => (
                <FirmwareRow
                  key={f.filename}
                  f={f}
                  isActive={f.filename === activeFirmwareName}
                  onActivate={() => activateFirmware(f.filename)}
                  onDelete={() => deleteFirmware(f.filename)}
                  onOverrideVersion={(v) => onOverrideVersion(f.filename, v)}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Fleet */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Cpu className="h-4 w-4" /> Fleet · {onlineBoards.length}/{boards.length} online ·
              {selected.size} selected
              {activeFirmware && (
                <span className="text-muted-foreground font-normal">— deploying v{activeFirmware.fw_version}</span>
              )}
            </span>
            <span className="flex gap-1">
              <Button onClick={selectAll} size="sm" variant="ghost" className="h-6 text-[10px]">
                All Online
              </Button>
              <Button onClick={selectNone} size="sm" variant="ghost" className="h-6 text-[10px]">
                Clear
              </Button>
              <Button onClick={onStart} disabled={!activeFirmware || selected.size === 0} size="sm" className="gap-1">
                <Play className="h-3 w-3" />
                Start OTA
              </Button>
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {rollbackWarnings.length > 0 && (
            <div className="text-[11px] text-amber-300 border border-amber-500/30 bg-amber-500/5 rounded p-2 space-y-0.5">
              <div className="flex items-center gap-1 font-semibold"><AlertTriangle className="h-3 w-3" /> Not an upgrade for:</div>
              {rollbackWarnings.map((w) => <div key={w} className="font-mono pl-4">{w}</div>)}
              <div className="text-muted-foreground pl-4">Server will still refuse strictly-older pushes; same-version pushes are allowed.</div>
            </div>
          )}
          {boards.length === 0 ? (
            <div className="text-xs text-muted-foreground p-3 border border-dashed rounded">
              No boards yet. Start the broker (above) and launch one or more board simulators
              with <code className="font-mono">python ota/simulator.py --id board-01</code>.
            </div>
          ) : (
            <div className="space-y-1">
              {boards.map((b) => (
                <BoardRow key={b.board_id} b={b} checked={selected.has(b.board_id)} onToggle={() => toggle(b.board_id)} onRemove={() => removeBoard(b.board_id)} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Sessions */}
      {sessions.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              OTA Sessions · {activeSessions.length} active · {sessions.length} total
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {sessions.slice(0, 20).map((s) => (
              <SessionRow key={s.session_id} s={s} onAbort={() => onAbort(s)} />
            ))}
          </CardContent>
        </Card>
      )}

      {/* Event feed */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Event Feed</CardTitle>
        </CardHeader>
        <CardContent>
          <ScrollArea className="h-48 rounded border border-border">
            <div className="p-2 space-y-1 font-mono text-[11px]">
              {events.length === 0 ? (
                <span className="text-muted-foreground">No events yet.</span>
              ) : (
                events.map((e, i) => (
                  <div key={i} className="flex gap-2">
                    <span className="text-muted-foreground w-20 shrink-0">{fmtTime(e.ts)}</span>
                    <span className="text-primary w-20 shrink-0">{e.type}</span>
                    {e.board_id && <span className="text-amber-400 w-24 shrink-0">{e.board_id}</span>}
                    <span className="text-foreground">{e.detail}</span>
                  </div>
                ))
              )}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>
    </div>
  );
}

function FirmwareRow({
  f, isActive, onActivate, onDelete, onOverrideVersion,
}: {
  f: FirmwareInfo; isActive: boolean; onActivate: () => void; onDelete: () => void;
  onOverrideVersion: (fwVersion: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(f.fw_version);

  const save = () => {
    setEditing(false);
    if (draft !== f.fw_version) onOverrideVersion(draft);
  };

  return (
    <div
      className={`flex items-center gap-3 px-3 py-2 rounded border text-[11px] font-mono ${
        isActive ? "border-primary bg-primary/10" : "border-border"
      }`}
    >
      <span className="w-40 truncate text-foreground font-semibold">{f.filename}</span>
      <span>hw=0x{f.hw_type.toString(16).padStart(4, "0")}</span>
      {editing ? (
        <span className="flex items-center gap-1">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
            className="h-6 w-20 text-[11px] font-mono px-1"
            autoFocus
          />
          <Button size="sm" variant="ghost" className="h-6 text-[10px] px-1" onClick={save}>Save</Button>
        </span>
      ) : (
        <span className="flex items-center gap-1">
          v{f.fw_version}
          {!f.signed && (
            <button
              onClick={() => { setDraft(f.fw_version); setEditing(true); }}
              className="text-muted-foreground hover:text-foreground"
              title="Override version (dev images only — a signed image's version can't be safely changed without re-signing)"
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}
        </span>
      )}
      <span>{fmtBytes(f.image_size)}</span>
      <span>sha256={f.image_sha256.slice(0, 12)}…</span>
      {f.signed ? (
        <span className="text-emerald-400 flex items-center gap-1"><ShieldCheck className="h-3 w-3" /> signed</span>
      ) : (
        <span className="text-amber-400 flex items-center gap-1"><AlertTriangle className="h-3 w-3" /> dev</span>
      )}
      <span className="ml-auto flex items-center gap-1">
        {isActive ? (
          <Badge variant="outline" className="border-primary/40 text-primary">active</Badge>
        ) : (
          <Button size="sm" variant="ghost" className="h-6 text-[10px]" onClick={onActivate}>
            Activate
          </Button>
        )}
        <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-red-400" onClick={onDelete}>
          <Trash2 className="h-3 w-3" />
        </Button>
      </span>
    </div>
  );
}

function BoardRow({ b, checked, onToggle, onRemove }: { b: Board; checked: boolean; onToggle: () => void; onRemove: () => void }) {
  const stale = !b.online ? Math.round(ageMs(b.last_seen) / 1000) : 0;
  return (
    <label
      className={`flex items-center gap-3 px-3 py-2 rounded border cursor-pointer text-xs font-mono ${
        checked ? "border-primary bg-primary/10" : "border-border hover:bg-accent/20"
      }`}
    >
      <Checkbox checked={checked} onCheckedChange={onToggle} />
      <span className={`h-2 w-2 rounded-full ${b.online ? "bg-emerald-400 animate-pulse" : "bg-muted-foreground/40"}`} />
      <span className="w-32 font-semibold text-foreground">{b.board_id}</span>
      <span className="text-muted-foreground">hw=0x{b.hw_type.toString(16).padStart(4, "0")}</span>
      <span className="text-muted-foreground">fw {b.fw_version}</span>
      <span className="text-muted-foreground">bl {b.bl_version}</span>
      <span className="text-muted-foreground">{b.ip || "—"}</span>
      {b.trial_mode && <Badge variant="outline" className="border-amber-500/40 text-amber-300 ml-auto">TRIAL</Badge>}
      {!b.online && <span className="text-muted-foreground/60 ml-auto">offline {stale}s</span>}
      <Button
        variant="ghost"
        size="icon"
        className="h-5 w-5 ml-2 text-muted-foreground hover:text-destructive shrink-0"
        title={`Remove ${b.board_id} from the fleet`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (window.confirm(`Remove ${b.board_id} from the fleet? It will reappear if it announces itself again.`)) onRemove();
        }}
      >
        <Trash2 className="h-3 w-3" />
      </Button>
    </label>
  );
}

function SessionRow({ s, onAbort }: { s: OtaSession; onAbort: () => void }) {
  const cls = SESSION_COLORS[s.state] ?? "border-muted-foreground/40 text-muted-foreground";
  const terminal = ["COMMITTED", "FAILED", "ABORTED"].includes(s.state);
  const icon = s.state === "COMMITTED" ? <CheckCircle2 className="h-3 w-3 text-emerald-400" />
    : s.state === "FAILED" ? <XCircle className="h-3 w-3 text-red-400" />
    : s.state === "ABORTED" ? <XCircle className="h-3 w-3 text-red-400" />
    : <Loader2 className="h-3 w-3 animate-spin text-amber-400" />;
  return (
    <div className="rounded border border-border p-2 space-y-1">
      <div className="flex items-center gap-2 text-xs">
        {icon}
        <span className="font-mono font-semibold w-32">{s.board_id}</span>
        <Badge variant="outline" className={`${cls} font-mono`}>{s.state}</Badge>
        <span className="text-muted-foreground font-mono">{s.session_id.slice(0, 8)}</span>
        <span className="ml-auto text-muted-foreground font-mono">
          {fmtBytes(s.bytes_done)} / {fmtBytes(s.bytes_total)}
        </span>
        {!terminal && (
          <Button onClick={onAbort} size="sm" variant="ghost" className="h-6 text-[10px] gap-1">
            <Square className="h-3 w-3" /> Abort
          </Button>
        )}
      </div>
      <Progress value={s.progress_pct} className="h-1.5" />
      {(s.message || s.error) && (
        <div className={`text-[10px] font-mono ${s.error ? "text-red-300" : "text-muted-foreground"}`}>
          {s.error || s.message}
        </div>
      )}
    </div>
  );
}
