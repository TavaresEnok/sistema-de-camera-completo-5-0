const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_INACTIVITY_DAYS = 30;

export function sessionInactivityMs(): number {
  const value = process.env.AUTH_REFRESH_INACTIVITY_DAYS?.trim();
  const configured = value ? Number(value) : DEFAULT_INACTIVITY_DAYS;
  const days = Number.isFinite(configured) ? Math.max(1, Math.min(30, configured)) : DEFAULT_INACTIVITY_DAYS;
  return days * DAY_MS;
}
