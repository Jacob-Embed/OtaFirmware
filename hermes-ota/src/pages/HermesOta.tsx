import { useCallback, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileUp,
  Loader2,
  Play,
  ServerCog,
  ShieldCheck,
  Square,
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
import { toast } from "sonner";
import { useHermes, Board, OtaSession } from "@/contexts/HermesContext";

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

export default function HermesOta() {
  const {
    connected, brokerState, boards, firmware, sessions, events,
    uploadFirmware, startOta, abortOta, startBroker, stopBroker, refreshBoards,
  } = useHermes();

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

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
    if (!firmware) return toast.error("Load a firmware file first");
    const ids = [...selected];
    if (ids.length === 0) return toast.error("Select at least one board");
    try {
      const res = await startOta(ids);
      toast.success(`OTA started on ${res.sessions.length} board(s)`);
    } catch (err) {
      toast.error("Start failed", { description: String(err) });
    }
  }, [firmware, selected, startOta]);

  const onAbort = useCallback(async (s: OtaSession) => {
    try {
      await abortOta(s.session_id);
      toast.success(`Aborted ${s.board_id}`);
    } catch (err) {
      toast.error("Abort failed", { description: String(err) });
    }
  }, [abortOta]);

  // ── render
  return (
    <div className="space-y-4 max-w-[1500px] mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <UploadCloud className="h-6 w-6 text-primary" />
          <div>
            <h1 className="text-xl font-bold tracking-tight">Hermes OTA</h1>
            <p className="text-xs text-muted-foreground">
              MQTT control · HTTPS bulk · ECDSA signature · dual-bank rollback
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
            <ServerCog className="h-4 w-4" /> MQTT Broker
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

      {/* Firmware */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            <FileUp className="h-4 w-4" /> Firmware image
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <input ref={fileRef} type="file" accept=".bin" onChange={onPickFile} className="hidden" />
            <Button onClick={() => fileRef.current?.click()} disabled={uploading} size="sm" className="gap-1">
              {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <FileUp className="h-3 w-3" />}
              Load .bin
            </Button>
            {firmware ? (
              <div className="text-[11px] font-mono text-muted-foreground flex flex-wrap gap-3">
                <span><b className="text-foreground">{firmware.filename}</b></span>
                <span>hw=0x{firmware.hw_type.toString(16).padStart(4, "0")}</span>
                <span>v{firmware.fw_version}</span>
                <span>{fmtBytes(firmware.image_size)}</span>
                <span>crc32={firmware.image_crc32}</span>
                <span>sha256={firmware.image_sha256.slice(0, 16)}…</span>
                {firmware.signed ? (
                  <span className="text-emerald-400 flex items-center gap-1">
                    <ShieldCheck className="h-3 w-3" /> signed
                  </span>
                ) : (
                  <span className="text-amber-400 flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3" /> dev (unsigned)
                  </span>
                )}
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">No image loaded. Use a `.bin` produced by ota/sign_image.py.</span>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Fleet */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Cpu className="h-4 w-4" /> Fleet · {onlineBoards.length}/{boards.length} online ·
              {selected.size} selected
            </span>
            <span className="flex gap-1">
              <Button onClick={selectAll} size="sm" variant="ghost" className="h-6 text-[10px]">
                All Online
              </Button>
              <Button onClick={selectNone} size="sm" variant="ghost" className="h-6 text-[10px]">
                Clear
              </Button>
              <Button onClick={onStart} disabled={!firmware || selected.size === 0} size="sm" className="gap-1">
                <Play className="h-3 w-3" />
                Start OTA
              </Button>
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {boards.length === 0 ? (
            <div className="text-xs text-muted-foreground p-3 border border-dashed rounded">
              No boards yet. Start the broker (above) and launch one or more board simulators
              with <code className="font-mono">python ota/simulator.py --id board-01</code>.
            </div>
          ) : (
            <div className="space-y-1">
              {boards.map((b) => (
                <BoardRow key={b.board_id} b={b} checked={selected.has(b.board_id)} onToggle={() => toggle(b.board_id)} />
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

function BoardRow({ b, checked, onToggle }: { b: Board; checked: boolean; onToggle: () => void }) {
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
