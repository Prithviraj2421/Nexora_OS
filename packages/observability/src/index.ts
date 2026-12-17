import { sanitizePayload } from '@nexora/contracts';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Correlation fields recognised across the system; any logger can carry them via child(). */
export interface CorrelationFields { runId?: string; stepId?: string; workerId?: string; workspaceId?: string; jobId?: string; traceId?: string }
export type LogFields = CorrelationFields & Record<string, unknown>;

export interface LogRecord { ts: string; level: LogLevel; msg: string; name?: string; [k: string]: unknown }

export interface LoggerOptions {
  level?: LogLevel; name?: string; fields?: LogFields;
  /** receives one serialised JSON line (no trailing newline); default writes to stdout (stderr for error/warn) */
  sink?: (line: string, level: LogLevel) => void;
  /** injectable clock for tests */
  now?: () => Date;
}

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  child(fields: LogFields): Logger;
  /** true when `level` would be emitted */
  isEnabled(level: LogLevel): boolean;
  /** run `fn`, log its duration (info on success, error on failure + rethrow) */
  time<T>(msg: string, fn: () => Promise<T> | T, fields?: LogFields): Promise<T>;
}

export function serializeError(e: unknown): Record<string, unknown> {
  if (e instanceof Error) {
    const out: Record<string, unknown> = { name: e.name, message: e.message, stack: e.stack };
    for (const k of ['code', 'retryable']) if ((e as unknown as Record<string, unknown>)[k] !== undefined) out[k] = (e as unknown as Record<string, unknown>)[k];
    if (e.cause !== undefined) out.cause = serializeError(e.cause);
    return out;
  }
  return { message: String(e) };
}

const defaultSink = (line: string, level: LogLevel) => { (RANK[level] >= RANK.warn ? process.stderr : process.stdout).write(line + '\n'); };

function normalizeFields(f: LogFields | undefined): Record<string, unknown> {
  if (!f) return {};
  const out: Record<string, unknown> = { ...f };
  for (const k of ['err', 'error']) if (out[k] instanceof Error) out[k] = serializeError(out[k]);
  return out;
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const min = RANK[opts.level ?? 'info'];
  const sink = opts.sink ?? defaultSink;
  const now = opts.now ?? (() => new Date());
  const make = (bound: Record<string, unknown>): Logger => {
    const emit = (level: LogLevel, msg: string, fields?: LogFields) => {
      if (RANK[level] < min) return;
      // redaction applies to every field AND the message; reserved keys (ts/level/msg/name) can not be overridden by fields
      const merged = sanitizePayload({ ...bound, ...normalizeFields(fields) }) as Record<string, unknown>;
      const rec: LogRecord = { ...merged, ts: now().toISOString(), level, msg: sanitizePayload(msg), ...(opts.name ? { name: opts.name } : {}) };
      let line: string;
      try { line = JSON.stringify(rec); } catch { line = JSON.stringify({ ts: rec.ts, level, msg: rec.msg, logError: 'unserializable fields' }); }
      try { sink(line, level); } catch { /* logging must never throw into callers */ }
    };
    return {
      debug: (m, f) => emit('debug', m, f), info: (m, f) => emit('info', m, f), warn: (m, f) => emit('warn', m, f), error: (m, f) => emit('error', m, f),
      child: (f) => make({ ...bound, ...normalizeFields(f) }),
      isEnabled: (l) => RANK[l] >= min,
      async time(msg, fn, f) {
        const t = startTimer();
        try { const r = await fn(); emit('info', msg, { ...f, durationMs: t.elapsedMs() }); return r; }
        catch (e) { emit('error', msg, { ...f, durationMs: t.elapsedMs(), err: e }); throw e; }
      },
    };
  };
  return make(normalizeFields(opts.fields));
}

/** Monotonic stopwatch (performance.now), for durations only. */
export function startTimer() {
  const t0 = performance.now();
  return { elapsedMs: () => Math.round((performance.now() - t0) * 1000) / 1000 };
}

/** Time an async function; returns the result and duration (does not log). */
export async function timed<T>(fn: () => Promise<T> | T): Promise<{ result: T; durationMs: number }> {
  const t = startTimer(); const result = await fn(); return { result, durationMs: t.elapsedMs() };
}

/** Parse LOG_LEVEL-style strings; falls back to `fallback` on garbage. */
export function parseLogLevel(v: string | undefined, fallback: LogLevel = 'info'): LogLevel {
  const l = (v ?? '').toLowerCase(); return (LOG_LEVELS as readonly string[]).includes(l) ? (l as LogLevel) : fallback;
}
