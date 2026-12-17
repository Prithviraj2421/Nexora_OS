import fs from 'node:fs';
import path from 'node:path';
import { sql, schema, MIGRATIONS_FOLDER } from '@nexora/database';
import { queueStats } from '@nexora/orchestration';
import type { HealthResponse } from '../../api-types';
import { json, iso } from '../http';
import { withApi } from '../with-api';
import { workspaceSlug } from '../env';

function expectedMigrations(): number | null {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as { entries?: unknown[] };
    return Array.isArray(j.entries) ? j.entries.length : null;
  } catch { return null; }
}

/** GET /api/health — no auth. Reveals only coarse status + queue counts. 503 when the database is unreachable. */
export const health = withApi(async ({ db }) => {
  const t0 = performance.now();
  const out: HealthResponse = {
    ok: false, time: new Date().toISOString(),
    db: { ok: false, latencyMs: null }, migrations: { ok: false, applied: null, expected: expectedMigrations() },
    worker: { status: 'unknown', derivedFrom: 'jobs', queue: { queued: 0, active: 0, done: 0, failed: 0, dueNow: 0 }, oldestDueAgeSec: null, lastJobFinishedAt: null },
    workspace: { seeded: false },
  };
  try {
    await db.execute(sql`select 1`);
    out.db = { ok: true, latencyMs: Math.round(performance.now() - t0) };
  } catch { return json(out, 503); }
  try {
    const r = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
    out.migrations.applied = Number((r.rows[0] as { n: number }).n);
    out.migrations.ok = out.migrations.expected !== null && out.migrations.applied >= out.migrations.expected;
  } catch { out.migrations.applied = null; }
  if (out.migrations.applied !== null) {
    try {
      const q = await queueStats(db);
      const ts = await db.execute(sql`select max(finished_at) as last_done,
        (select extract(epoch from (now() - min(run_at)))::float8 from jobs where status = 'queued' and run_at <= now()) as oldest_due
        from jobs where status = 'done'`);
      const row = ts.rows[0] as { last_done: string | Date | null; oldest_due: number | null };
      const lastDone = row.last_done ? new Date(row.last_done) : null;
      const oldestDue = row.oldest_due === null || row.oldest_due === undefined ? null : Math.max(0, Math.round(Number(row.oldest_due)));
      const everJobs = q.queued + q.active + q.done + q.failed > 0;
      let status: HealthResponse['worker']['status'] = 'unknown';
      if (everJobs) {
        if (q.active > 0 || (lastDone && Date.now() - lastDone.getTime() < 60_000)) status = 'active';
        else if (q.dueNow > 0 && (oldestDue ?? 0) > 30) status = 'stalled';
        else status = 'idle';
      }
      out.worker = { status, derivedFrom: 'jobs', queue: q, oldestDueAgeSec: oldestDue, lastJobFinishedAt: iso(lastDone) };
      const [w] = await db.select({ id: schema.workspaces.id }).from(schema.workspaces).where(sql`${schema.workspaces.slug} = ${workspaceSlug()}`);
      out.workspace.seeded = Boolean(w);
    } catch { /* tables missing: reported through migrations.ok */ }
  }
  out.ok = out.db.ok && out.migrations.ok && out.workspace.seeded;
  return json(out, out.db.ok ? 200 : 503);
}, { auth: 'none', rateLimit: false });
