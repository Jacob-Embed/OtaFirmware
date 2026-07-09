import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { useHermes } from "@/contexts/HermesContext";

export default function SettingsPage() {
  const { config, setConfig } = useHermes();
  const [apiBase, setApiBase] = useState(config.apiBase);
  const [wsUrl, setWsUrl] = useState(config.wsUrl);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));

  const toggleTheme = (val: boolean) => {
    setDark(val);
    document.documentElement.classList.toggle("dark", val);
  };

  const save = () => {
    setConfig({ apiBase: apiBase.trim(), wsUrl: wsUrl.trim() });
    toast.success("Backend settings saved", { description: "Reconnecting…" });
  };

  const dirty = apiBase !== config.apiBase || wsUrl !== config.wsUrl;

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Settings</h1>
        <p className="text-muted-foreground text-sm">Backend connection & preferences</p>
      </div>

      <Card className="glass-card">
        <CardHeader>
          <CardTitle className="text-base">Backend Connection</CardTitle>
          <CardDescription>Where the OTA backend (ota/main.py) is reachable</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>REST API base URL</Label>
            <Input value={apiBase} onChange={(e) => setApiBase(e.target.value)} placeholder="http://127.0.0.1:8100" />
          </div>
          <div className="space-y-2">
            <Label>Event WebSocket URL</Label>
            <Input value={wsUrl} onChange={(e) => setWsUrl(e.target.value)} placeholder="ws://127.0.0.1:8100/ws/events" />
          </div>
          <Button onClick={save} disabled={!dirty}>Save & Reconnect</Button>
        </CardContent>
      </Card>

      <Card className="glass-card">
        <CardHeader>
          <CardTitle className="text-base">Preferences</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <Label>Dark Mode</Label>
              <p className="text-xs text-muted-foreground">Toggle dark theme</p>
            </div>
            <Switch checked={dark} onCheckedChange={toggleTheme} />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
