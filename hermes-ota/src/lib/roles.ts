// Role-based page access — one source of truth shared by AppSidebar (which
// items to show) and App.tsx (which routes to actually allow, so hiding a
// nav item isn't the only thing stopping a lower role from typing the URL).
//
// Tiers (Engineer = full access, Technician = day-to-day operation,
// Operator = view-only monitoring):
//   Engineer:   everything
//   Technician: Dashboard, Connect, Sequence, Timing, Board Control,
//               Board Configuration, Send Data, Logs, Alarms
//               (no Provisioning, OTA, or Settings)
//   Operator:   Dashboard, Logs, Alarms only

const ALL: string[] = ["engineer", "technician", "operator"];
const ENGINEER_TECHNICIAN: string[] = ["engineer", "technician"];
const ENGINEER_ONLY: string[] = ["engineer"];

export const PAGE_ACCESS: Record<string, string[]> = {
  "/": ALL,
  "/connect": ENGINEER_TECHNICIAN,
  "/sequence": ENGINEER_TECHNICIAN,
  "/timing": ENGINEER_TECHNICIAN,
  "/board-control": ENGINEER_TECHNICIAN,
  "/board-config": ENGINEER_TECHNICIAN,
  "/send-data": ENGINEER_TECHNICIAN,
  "/provisioning": ENGINEER_ONLY,
  "/ota": ENGINEER_ONLY,
  "/settings": ENGINEER_ONLY,
  "/logs": ALL,
  "/board-logs": ALL,
  "/alarms": ALL,
};

export function canAccessPath(role: string | undefined | null, path: string): boolean {
  const allowed = PAGE_ACCESS[path];
  if (!allowed) return true; // unlisted paths (e.g. /login, /signup, 404) are never role-gated
  // No role claim (e.g. a session logged in before roles existed) — treat as
  // the least-privileged tier rather than locking the account out entirely.
  const effectiveRole = role ? role.toLowerCase() : "operator";
  return allowed.includes(effectiveRole);
}
