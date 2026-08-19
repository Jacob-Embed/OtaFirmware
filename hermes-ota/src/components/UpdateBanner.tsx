import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { API_BASE } from "@/lib/backend";

// Phase 1 update notification (see INSTALLER_ARCHITECTURE.md §4) — polls the
// backend, which in turn checks a manifest published wherever new builds get
// dropped (LAN share, static HTTP folder, or FTP server). Purely informational:
// this never downloads or installs anything by itself, it only surfaces a
// banner with a link, and the actual install still runs by hand.
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours — matches the backend's own cache window

interface UpdateInfo {
  enabled: boolean;
  update_available?: boolean;
  current_version?: string;
  latest_version?: string;
  windows_installer_url?: string | null;
  linux_installer_url?: string | null;
  notes_url?: string | null;
}

export function UpdateBanner() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(
    () => localStorage.getItem("hermes.dismissedUpdateVersion"),
  );

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      fetch(`${API_BASE}/app/update-check`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: UpdateInfo | null) => {
          if (!cancelled && data) setInfo(data);
        })
        .catch(() => {
          // Update checking is best-effort — a manifest that's unreachable
          // (e.g. the LAN share is offline) should never surface as an error
          // to the operator, it just means no banner shows this time.
        });
    };
    check();
    const id = setInterval(check, CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (!info?.enabled || !info.update_available || !info.latest_version) return null;
  if (dismissedVersion === info.latest_version) return null;

  const downloadUrl =
    navigator.platform.toLowerCase().includes("linux")
      ? info.linux_installer_url
      : info.windows_installer_url;

  const dismiss = () => {
    localStorage.setItem("hermes.dismissedUpdateVersion", info.latest_version!);
    setDismissedVersion(info.latest_version!);
  };

  return (
    <Alert className="mb-4 flex items-start justify-between gap-4">
      <div>
        <AlertTitle>Update available — v{info.latest_version}</AlertTitle>
        <AlertDescription>
          You're running v{info.current_version}. A newer version is available.
          {info.notes_url && (
            <>
              {" "}
              <a href={info.notes_url} target="_blank" rel="noreferrer" className="underline">
                See what's new
              </a>
              .
            </>
          )}
        </AlertDescription>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {downloadUrl && (
          <Button asChild size="sm">
            <a href={downloadUrl} target="_blank" rel="noreferrer">
              <Download className="mr-1.5 h-4 w-4" />
              Download
            </a>
          </Button>
        )}
        <Button variant="ghost" size="icon" className="h-8 w-8" onClick={dismiss} aria-label="Dismiss">
          <X className="h-4 w-4" />
        </Button>
      </div>
    </Alert>
  );
}
