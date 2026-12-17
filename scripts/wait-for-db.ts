/**
 * Blocks until the database schema is migrated AND the demo workspace is seeded, then exits 0.
 * Used as a start-up gate for the worker on platforms (e.g. Render) where the web service runs the migrations:
 * migrations take no lock, so only one process may run them, and the worker must not start before they finish.
 *   usage: tsx scripts/wait-for-db.ts   (env: DATABASE_URL, WAIT_FOR_DB_SECONDS default 900)
 */
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) { console.error('[wait-for-db] DATABASE_URL is not set'); process.exit(1); }
const deadline = Date.now() + Number(process.env.WAIT_FOR_DB_SECONDS ?? 900) * 1000;
let last: string;
for (;;) {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  try {
    await c.connect();
    const r = await c.query('select count(*)::int as n from workspaces');
    await c.end();
    if (r.rows[0].n >= 1) { console.log('[wait-for-db] schema migrated and workspace present'); process.exit(0); }
    last = 'workspaces table is empty (seed not finished)';
  } catch (e) {
    try { await c.end(); } catch { /* ignore */ }
    last = e instanceof Error ? e.message : String(e); // never print the connection string
  }
  if (Date.now() > deadline) { console.error(`[wait-for-db] gave up waiting: ${last}`); process.exit(1); }
  console.log(`[wait-for-db] not ready yet: ${last}`);
  await new Promise((r) => setTimeout(r, 5000));
}
