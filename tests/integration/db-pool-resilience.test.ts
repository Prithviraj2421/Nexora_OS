import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from '../helpers/testdb';

/**
 * A restart-safe system must survive PostgreSQL dropping idle connections (server restart, failover, admin
 * `pg_terminate_backend`). node-postgres emits 'error' on the pool for an idle client that dies; with no listener
 * that is an unhandled 'error' event which crashes the process (worker and web app alike).
 */
let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => t.cleanup());

describe('connection pool resilience', () => {
  it('survives backends being terminated under idle pooled clients, and keeps serving queries', async () => {
    const unhandled: unknown[] = [];
    const onUncaught = (e: unknown) => unhandled.push(e);
    process.on('uncaughtException', onUncaught);
    try {
      // fill the pool with several idle clients
      await Promise.all(Array.from({ length: 6 }, () => t.db.execute(sql`select pg_sleep(0.05)`)));

      // kill every other backend connected to this database, from a separate admin connection
      const admin = new pg.Client({ connectionString: t.url }); await admin.connect();
      const killed = await admin.query(`select count(*)::int as n from (select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()) k`);
      await admin.end();
      expect(killed.rows[0].n).toBeGreaterThan(0);

      await new Promise((r) => setTimeout(r, 400)); // let the 'error' events fire
      expect(unhandled).toEqual([]);

      // the pool discards the dead clients and keeps working
      const r = await t.db.execute(sql`select 1 as ok`);
      expect(r.rows[0]).toEqual({ ok: 1 });
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
});
