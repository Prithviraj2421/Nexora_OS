import { sanitizePayload, type RunStatus, type StepStatus } from '@nexora/contracts';

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

/** Short, sanitised, bounded JSON preview for event payloads. */
export function preview(v: unknown, n = 500): string {
  let s: string;
  try { s = JSON.stringify(sanitizePayload(v)) ?? 'null'; } catch { s = '"[unserializable]"'; }
  return clip(s, n);
}

export const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const RUN_ACTIVE: readonly RunStatus[] = ['created', 'running', 'paused_approval', 'paused_budget'];
export const STEP_TERMINAL: readonly StepStatus[] = ['completed', 'failed', 'skipped', 'cancelled'];
export const STEP_LIVE: readonly StepStatus[] = ['ready', 'running', 'awaiting_approval', 'budget_blocked'];

export const isRunActive = (s: string) => (RUN_ACTIVE as readonly string[]).includes(s);

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Strip NUL characters from every string (keys and values) of untrusted model output. PostgreSQL cannot store U+0000 in text/jsonb:
 * an unsanitised NUL makes the persisting transaction throw, which would leave the run stuck instead of failing/continuing cleanly.
 */
export function stripNul<T>(v: T, depth = 0): T {
  if (typeof v === 'string') return (v.includes('\u0000') ? v.split('\u0000').join('') : v) as T;
  if (depth > 40 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => stripNul(x, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k.split('\u0000').join('')] = stripNul(x, depth + 1);
  return out as T;
}

/** Bound the size of anything stored in a checkpoint / step output (JSON round-trip, truncated when huge). */
export function boundJson(v: unknown, maxChars = 12_000): unknown {
  let s: string;
  try { s = JSON.stringify(v) ?? 'null'; } catch { return { truncated: true, preview: '[unserializable]' }; }
  if (s.length <= maxChars) return JSON.parse(s);
  return { truncated: true, preview: s.slice(0, maxChars) };
}

/** Model name to price/send for a run: simulation runs use the agent's model only if the agent itself is a simulation agent. */
export function modelFor(providerName: string, agent: { provider: string; model: string }): string {
  if (providerName === 'simulation') return agent.provider === 'simulation' ? agent.model : 'sim-1';
  return agent.model;
}

/** drizzle's raw `execute()` returns timestamps as strings (only typed selects parse them): normalise to Date. */
export function toDate(v: unknown): Date;
export function toDate(v: unknown, nullable: true): Date | null;
export function toDate(v: unknown, nullable?: boolean): Date | null {
  if (v === null || v === undefined) { if (nullable) return null; throw new Error('expected a timestamp, got null'); }
  return v instanceof Date ? v : new Date(String(v));
}
