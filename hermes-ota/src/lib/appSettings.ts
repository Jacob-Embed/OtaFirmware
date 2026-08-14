// Small persisted app-level settings that aren't tied to any one board/page —
// e.g. how often noisy per-bit log entries get coalesced. Backed by
// localStorage (same pattern as BoardContext's loadJSON/saveJSON) so every
// page reads the live value with no extra plumbing between them.

const LOGS_INTERVAL_KEY = "settings.logsIntervalMs";
export const DEFAULT_LOGS_INTERVAL_MS = 30_000;
export const MIN_LOGS_INTERVAL_MS = 1_000;

export function getLogsIntervalMs(): number {
  try {
    const raw = localStorage.getItem(LOGS_INTERVAL_KEY);
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) && n >= MIN_LOGS_INTERVAL_MS ? n : DEFAULT_LOGS_INTERVAL_MS;
  } catch {
    return DEFAULT_LOGS_INTERVAL_MS;
  }
}

export function setLogsIntervalMs(ms: number): void {
  try {
    localStorage.setItem(LOGS_INTERVAL_KEY, String(Math.max(MIN_LOGS_INTERVAL_MS, Math.round(ms))));
  } catch {
    /* ignore — e.g. storage disabled */
  }
}
