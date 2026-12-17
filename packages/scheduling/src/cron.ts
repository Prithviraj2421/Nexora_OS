import { CronExpressionParser } from 'cron-parser';
import type { MissedRunPolicy } from '@nexora/contracts';

const ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *',
  '@weekdays': '0 0 * * 1-5', '@weekends': '0 0 * * 0,6',
};

/** Hard cap for catch_up fires per claim. */
export const CATCH_UP_CAP = 50;
/** Upper bound on occurrences enumerated for a single plan (protects against years-long gaps on per-minute crons). */
export const MAX_SCAN = 1000;
/** An occurrence this much older than `now` (or less) is on time (scheduler tick latency), otherwise it is "missed". */
export const DEFAULT_GRACE_MS = 60_000;

export class CronError extends Error { constructor(msg: string) { super(msg); this.name = 'CronError'; } }

export function normalizeCron(cron: string): string {
  const t = cron.trim().replace(/\s+/g, ' ');
  if (t.startsWith('@')) {
    const a = ALIASES[t.toLowerCase()];
    if (!a) throw new CronError(`unknown cron alias "${t}" (supported: ${Object.keys(ALIASES).join(', ')})`);
    return a;
  }
  const n = t.split(' ').length;
  if (n !== 5) throw new CronError(`cron must have exactly 5 fields (minute hour day-of-month month day-of-week), got ${n}`);
  return t;
}

export function isValidTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

export type CronValidation = { ok: true; normalized: string } | { ok: false; error: string };

export function validateCron(cron: string, tz = 'UTC'): CronValidation {
  try {
    if (!isValidTimezone(tz)) return { ok: false, error: `unknown timezone "${tz}"` };
    const normalized = normalizeCron(cron);
    CronExpressionParser.parse(normalized, { tz, currentDate: new Date(0) }).next();
    return { ok: true, normalized };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function parse(cron: string, tz: string, from: Date) {
  const v = normalizeCron(cron);
  if (!isValidTimezone(tz)) throw new CronError(`unknown timezone "${tz}"`);
  return CronExpressionParser.parse(v, { tz, currentDate: from });
}

/** First occurrence strictly after `after` (minute resolution, wall-clock in `tz`, DST-aware). */
export function nextOccurrence(cron: string, tz: string, after: Date): Date {
  try { return parse(cron, tz, after).next().toDate(); }
  catch (e) { if (e instanceof CronError) throw e; throw new CronError(`cannot compute next occurrence of "${cron}" in ${tz}: ${(e as Error).message}`); }
}

/** Latest occurrence at or before `at`, or null. */
export function previousOccurrence(cron: string, tz: string, at: Date): Date | null {
  try { return parse(cron, tz, new Date(at.getTime() + 1)).prev().toDate(); } catch { return null; }
}

/** Next `n` occurrences strictly after `from`. */
export function occurrencesAfter(cron: string, tz: string, from: Date, n: number): Date[] {
  const out: Date[] = [];
  const it = parse(cron, tz, from);
  for (let i = 0; i < n; i++) { try { out.push(it.next().toDate()); } catch { break; } }
  return out;
}

export interface PlanSchedule { cron: string; timezone: string; missedRunPolicy: string; nextRunAt: Date | null }
export interface FirePlan { fires: Date[]; missed: Date[]; nextRunAt: Date; /** number of late occurrences incl. those not enumerated (lower bound if truncated) */ missedTotal: number; truncated: boolean }

/**
 * Apply the missed-run policy. `schedule.nextRunAt` is the occurrence that was due next. Occurrences <= now are "due";
 * a due occurrence older than `graceMs` is "missed" (late). Policies:
 *  - skip:     fire only on-time occurrences; late ones are dropped; jump to the next future occurrence.
 *  - run_once: fire exactly once (the latest due occurrence); the rest are reported missed.
 *  - catch_up: fire every due occurrence oldest-first, at most CATCH_UP_CAP per call; if more remain, nextRunAt points at the
 *              first unfired one so subsequent claims keep draining.
 * `missed` lists late occurrences regardless of whether the policy then fires them (informational / for SCHEDULE_MISSED).
 */
export function planFires(schedule: PlanSchedule, now: Date, opts: { graceMs?: number } = {}): FirePlan {
  const grace = opts.graceMs ?? DEFAULT_GRACE_MS;
  const policy = schedule.missedRunPolicy as MissedRunPolicy;
  if (policy !== 'skip' && policy !== 'run_once' && policy !== 'catch_up') throw new CronError(`unknown missed-run policy "${schedule.missedRunPolicy}"`);
  const { cron, timezone: tz } = schedule;
  if (!schedule.nextRunAt) return { fires: [], missed: [], nextRunAt: nextOccurrence(cron, tz, now), missedTotal: 0, truncated: false };
  if (schedule.nextRunAt.getTime() > now.getTime()) return { fires: [], missed: [], nextRunAt: schedule.nextRunAt, missedTotal: 0, truncated: false };

  // enumerate due occurrences starting at nextRunAt (inclusive)
  const due: Date[] = [schedule.nextRunAt];
  let beyond: Date | null = null; let truncated = false;
  const it = parse(cron, tz, schedule.nextRunAt);
  const limit = MAX_SCAN;
  for (;;) {
    const n = it.next().toDate();
    if (n.getTime() > now.getTime()) { beyond = n; break; }
    if (due.length >= limit) { truncated = true; break; }
    due.push(n);
  }
  const late = (d: Date) => now.getTime() - d.getTime() > grace;
  const missed = due.filter(late);
  const afterNow = () => beyond ?? nextOccurrence(cron, tz, now);
  const latest = () => (truncated ? previousOccurrence(cron, tz, now) ?? due[due.length - 1]! : due[due.length - 1]!);

  if (policy === 'skip') {
    return { fires: due.filter((d) => !late(d)), missed, nextRunAt: afterNow(), missedTotal: missed.length, truncated };
  }
  if (policy === 'run_once') {
    const lt = latest();
    const rest = missed.filter((d) => d.getTime() !== lt.getTime());
    return { fires: [lt], missed: rest, nextRunAt: afterNow(), missedTotal: rest.length, truncated };
  }
  const fires = due.slice(0, CATCH_UP_CAP);
  if (due.length > CATCH_UP_CAP) {
    return { fires, missed, nextRunAt: due[CATCH_UP_CAP]!, missedTotal: missed.length, truncated };
  }
  return { fires, missed, nextRunAt: afterNow(), missedTotal: missed.length, truncated };
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad = (n: string | number) => String(n).padStart(2, '0');
const isNum = (s: string) => /^\d+$/.test(s);

/** Human readable description; falls back to a generic description for exotic expressions. */
export function describeCron(cron: string): string {
  let c: string;
  try { c = normalizeCron(cron); } catch { return `Invalid cron "${cron}"`; }
  const [mi, h, dom, mon, dow] = c.split(' ') as [string, string, string, string, string];
  const at = isNum(h) && isNum(mi) ? `${pad(h)}:${pad(mi)}` : null;
  if (c === '* * * * *') return 'Every minute';
  let m = /^\*\/(\d+)$/.exec(mi);
  if (m && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Every ${m[1]} minutes`;
  if (isNum(mi) && h === '*' && dom === '*' && mon === '*' && dow === '*') return `Hourly at minute ${mi}`;
  m = /^\*\/(\d+)$/.exec(h);
  if (m && isNum(mi) && dom === '*' && mon === '*' && dow === '*') return `Every ${m[1]} hours at minute ${mi}`;
  if (at && dom === '*' && mon === '*') {
    if (dow === '*') return `Daily at ${at}`;
    if (dow === '1-5') return `Weekdays at ${at}`;
    if (dow === '0,6' || dow === '6,0') return `Weekends at ${at}`;
    if (/^[0-7]$/.test(dow)) return `Every ${DAYS[Number(dow) % 7]} at ${at}`;
    if (/^[0-7](,[0-7])+$/.test(dow)) return `Every ${dow.split(',').map((d) => DAYS[Number(d) % 7]).join(', ')} at ${at}`;
  }
  if (at && isNum(dom) && mon === '*' && dow === '*') return `Monthly on day ${dom} at ${at}`;
  if (at && isNum(dom) && isNum(mon) && dow === '*') return `Yearly on ${pad(mon)}-${pad(dom)} at ${at}`;
  return `Custom schedule (cron "${c}")`;
}
