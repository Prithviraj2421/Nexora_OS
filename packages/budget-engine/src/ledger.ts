import { and, eq, gte, lte, lt, sql, desc, schema, type DbOrTx } from '@nexora/database';
import type { Page } from '@nexora/contracts';
import { BudgetError } from './errors';

export type LedgerEntry = typeof schema.budgetLedgerEntries.$inferSelect;
export interface LedgerFilters {
  budgetId?: string; runId?: string; agentId?: string; reservationId?: string; kind?: string; simulated?: boolean;
  since?: Date; until?: Date; limit?: number; cursor?: string | null;
}

const tsMs = sql`date_trunc('milliseconds', ${schema.budgetLedgerEntries.createdAt})`;

const encode = (e: LedgerEntry) => Buffer.from(`${e.createdAt.toISOString()}|${e.id}`).toString('base64url');
function decode(c: string): { ts: string; id: string } {
  const [ts, id] = Buffer.from(c, 'base64url').toString().split('|');
  if (!ts || !id || Number.isNaN(Date.parse(ts))) throw new BudgetError('INVALID_INPUT', 'invalid cursor');
  return { ts, id };
}

/** Newest first, stable keyset pagination on (created_at ms, id). `total` counts all rows matching the filters. */
export async function listLedger(db: DbOrTx, workspaceId: string, f: LedgerFilters = {}): Promise<Page<LedgerEntry>> {
  const L = schema.budgetLedgerEntries;
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  const base = [eq(L.workspaceId, workspaceId),
    f.budgetId ? eq(L.budgetId, f.budgetId) : undefined, f.runId ? eq(L.runId, f.runId) : undefined,
    f.agentId ? eq(L.agentId, f.agentId) : undefined, f.reservationId ? eq(L.reservationId, f.reservationId) : undefined,
    f.kind ? eq(L.kind, f.kind) : undefined, f.simulated !== undefined ? eq(L.simulated, f.simulated) : undefined,
    f.since ? gte(L.createdAt, f.since) : undefined, f.until ? lte(L.createdAt, f.until) : undefined].filter((x) => x !== undefined);
  const where = [...base];
  if (f.cursor) { const c = decode(f.cursor); where.push(sql`(${tsMs}, ${L.id}) < (${c.ts}::timestamptz, ${c.id}::uuid)`); }
  const rows = await db.select().from(L).where(and(...where)).orderBy(desc(tsMs), desc(L.id)).limit(limit + 1);
  const items = rows.slice(0, limit);
  const [t] = await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(...base));
  return { items, nextCursor: rows.length > limit ? encode(items[items.length - 1]!) : null, total: t?.n ?? 0 };
}
