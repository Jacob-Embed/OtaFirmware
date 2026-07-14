import { AlertTriangle, Bell, CheckCircle2, ShieldAlert } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useBoards } from "@/contexts/BoardContext";

/**
 * Alarms — real, derived conditions from BoardContext (board offline per the
 * SRS UI-F-09 online/offline window, or the CAN bus link itself dropped).
 * Nothing here is fabricated: it's the same `boards`/`connected` state
 * Dashboard and Board Control already render from, just surfaced as a
 * dedicated alert list with acknowledge/clear.
 */

function timeAgo(ms: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

export default function Alarms() {
  const { alarms, acknowledgedAlarmIds, acknowledgeAlarm } = useBoards();
  const ackSet = new Set(acknowledgedAlarmIds);
  const active = alarms.filter((a) => !ackSet.has(a.id));
  const acked = alarms.filter((a) => ackSet.has(a.id));

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center flex-wrap gap-2">
        <h1 className="text-2xl font-bold tracking-tight">Alarms</h1>
        <Badge
          variant="outline"
          className={`text-[10px] font-mono ${
            active.length > 0 ? "border-destructive/30 text-destructive bg-destructive/5" : "border-success/30 text-success bg-success/5"
          }`}
        >
          {active.length > 0 ? <AlertTriangle className="mr-1 h-3 w-3" /> : <CheckCircle2 className="mr-1 h-3 w-3" />}
          {active.length} active
        </Badge>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Bell className="h-4 w-4 text-destructive" /> Active Alarms
          </CardTitle>
        </CardHeader>
        <CardContent>
          {active.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active alarms — system nominal.</p>
          ) : (
            <div className="space-y-2">
              {active.map((a) => (
                <div
                  key={a.id}
                  className={`flex items-center justify-between gap-3 rounded-md border p-3 ${
                    a.severity === "critical" ? "border-destructive/30 bg-destructive/5" : "border-amber-600/30 bg-amber-500/5"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {a.severity === "critical" ? (
                      <ShieldAlert className="h-4 w-4 text-destructive shrink-0" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">{a.message}</p>
                      <p className="text-[10px] text-muted-foreground">{timeAgo(a.since)}</p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" className="h-7 text-xs shrink-0" onClick={() => acknowledgeAlarm(a.id)}>
                    Acknowledge
                  </Button>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Acknowledged</CardTitle>
        </CardHeader>
        <CardContent>
          {acked.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nothing acknowledged. Acknowledged alarms clear automatically once resolved.</p>
          ) : (
            <div className="space-y-1.5">
              {acked.map((a) => (
                <div key={a.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{a.message}</span>
                  <span className="ml-auto shrink-0">{timeAgo(a.since)}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
