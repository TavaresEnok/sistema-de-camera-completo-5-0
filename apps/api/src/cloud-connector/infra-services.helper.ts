/** Estado de um container lido do watchdog; campos fixos, sem env/logs. */
export type InfraServiceState = {
  name: string;
  state: string;
  health: string;
  startedAt: string | null;
  restartCount: number | null;
};

const INFRA_SERVICE_STATES = new Set(['created', 'running', 'restarting', 'removing', 'paused', 'exited', 'dead', 'missing', 'unknown']);
const INFRA_SERVICE_HEALTH = new Set(['healthy', 'unhealthy', 'starting', 'none']);

/** Aceita só serviços `vms-*` e valores conhecidos; o resto é descartado. */
export function sanitizeInfraServices(raw: unknown): InfraServiceState[] {
  if (!Array.isArray(raw)) return [];
  const out: InfraServiceState[] = [];
  for (const entry of raw.slice(0, 32)) {
    if (!entry || typeof entry !== 'object') continue;
    const value = entry as Record<string, unknown>;
    const name = String(value.name ?? '');
    if (!/^vms-[a-z0-9-]{1,40}$/.test(name)) continue;
    const state = INFRA_SERVICE_STATES.has(String(value.state)) ? String(value.state) : 'unknown';
    const health = INFRA_SERVICE_HEALTH.has(String(value.health)) ? String(value.health) : 'none';
    const startedAtRaw = typeof value.startedAt === 'string' ? value.startedAt : null;
    const startedMs = startedAtRaw ? Date.parse(startedAtRaw) : NaN;
    const startedAt = Number.isFinite(startedMs) && startedMs > Date.UTC(2000, 0, 1) ? new Date(startedMs).toISOString() : null;
    const restarts = typeof value.restartCount === 'number' ? value.restartCount : NaN;
    out.push({ name, state, health, startedAt, restartCount: Number.isInteger(restarts) && restarts >= 0 ? restarts : null });
  }
  return out;
}
