import { and, eq, lt, schema, sql, type DbOrTx } from '@nexora/database';
import { HttpError } from './errors';

/**
 * DB-backed fixed-window counter (table rate_limit_hits, PK (key, window_start)). One atomic UPSERT per hit, so it is correct
 * across several web processes sharing the database. Scope: per API process group + client key; it is a brake against brute force
 * and runaway scripts, NOT a DDoS defence (see docs/SECURITY.md).
 */
export interface RateResult { count: number; limit: number; remaining: number; resetSec: number; allowed: boolean }

const windowStart = (now: number, windowSec: number) => new Date(Math.floor(now / (windowSec * 1000)) * windowSec * 1000);

export async function hit(db: DbOrTx, key: string, limit: number, windowSec: number, now = Date.now()): Promise<RateResult> {
  const ws = windowStart(now, windowSec);
  const [row] = await db.insert(schema.rateLimitHits).values({ key, windowStart: ws, count: 1 })
    .onConflictDoUpdate({ target: [schema.rateLimitHits.key, schema.rateLimitHits.windowStart], set: { count: sql`${schema.rateLimitHits.count} + 1` } })
    .returning({ count: schema.rateLimitHits.count });
  const count = row?.count ?? 1;
  if (Math.random() < 0.01) void prune(db, now);
  return { count, limit, remaining: Math.max(0, limit - count), resetSec: Math.max(1, Math.ceil((ws.getTime() + windowSec * 1000 - now) / 1000)), allowed: count <= limit };
}

/** Current count without counting this call (used to refuse guesses while a client is locked out). */
export async function peek(db: DbOrTx, key: string, limit: number, windowSec: number, now = Date.now()): Promise<RateResult> {
  const ws = windowStart(now, windowSec);
  const [row] = await db.select({ count: schema.rateLimitHits.count }).from(schema.rateLimitHits)
    .where(and(eq(schema.rateLimitHits.key, key), eq(schema.rateLimitHits.windowStart, ws)));
  const count = row?.count ?? 0;
  return { count, limit, remaining: Math.max(0, limit - count), resetSec: Math.max(1, Math.ceil((ws.getTime() + windowSec * 1000 - now) / 1000)), allowed: count < limit };
}

async function prune(db: DbOrTx, now: number): Promise<void> {
  try { await db.delete(schema.rateLimitHits).where(lt(schema.rateLimitHits.windowStart, new Date(now - 2 * 3600_000))); } catch { /* housekeeping only */ }
}

export const tooMany = (r: RateResult, what = 'requests') =>
  new HttpError(429, 'RATE_LIMITED', `too many ${what}; retry in ${r.resetSec}s`, { limit: r.limit, resetSec: r.resetSec },
    { 'retry-after': String(r.resetSec), 'x-ratelimit-limit': String(r.limit), 'x-ratelimit-remaining': '0' });
