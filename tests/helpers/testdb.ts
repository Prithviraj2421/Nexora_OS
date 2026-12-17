import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { createDb, runMigrations, closeDb, type Db } from '@nexora/database';

export interface TestDb { db: Db; url: string; cleanup: () => Promise<void> }

/** Creates a brand-new migrated database (isolated per test file). Requires vitest globalSetup. */
export async function createTestDb(): Promise<TestDb> {
  const admin = process.env.TEST_DATABASE_ADMIN_URL;
  if (!admin) throw new Error('TEST_DATABASE_ADMIN_URL not set — run through vitest (globalSetup starts PostgreSQL)');
  const name = `t_${randomBytes(6).toString('hex')}`;
  const c = new pg.Client({ connectionString: admin }); await c.connect();
  try { await c.query(`create database ${name} encoding 'UTF8' template template0`); } catch { await c.query(`create database ${name}`); } await c.end();
  const url = admin.replace(/\/[^/]*$/, `/${name}`);
  const db = createDb(url, { max: 12 });
  await runMigrations(db);
  return { db, url, cleanup: async () => { await closeDb(db); } };
}
