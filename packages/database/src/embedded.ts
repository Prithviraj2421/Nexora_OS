import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export interface EmbeddedHandle { url: string; stop: () => Promise<void>; port: number }

/**
 * Starts a REAL PostgreSQL server (binary distribution via the `embedded-postgres` package) — used when Docker/Postgres
 * are not installed (dev on Windows) and for isolated integration-test databases. Not for production.
 */
export async function startEmbeddedPostgres(opts: { dataDir: string; port: number; database: string; persistent?: boolean }): Promise<EmbeddedHandle> {
  const { dataDir, port, database, persistent = true } = opts;
  const abs = path.resolve(dataDir);
  const fresh = !fs.existsSync(path.join(abs, 'PG_VERSION'));
  const server = new EmbeddedPostgres({ databaseDir: abs, user: 'nexora', password: 'nexora', port, persistent, onLog: () => {}, onError: () => {},
    // UTF8 explicitly: on Windows initdb otherwise picks the ANSI code page (e.g. WIN1252), and any text outside it (emoji, CJK, Devanagari...) fails with a driver error
    initdbFlags: ['--encoding=UTF8'] });
  if (fresh) await server.initialise();
  await server.start();
  const admin = new pg.Client({ connectionString: `postgres://nexora:nexora@localhost:${port}/postgres` });
  await admin.connect();
  const exists = await admin.query('select 1 from pg_database where datname = $1', [database]);
  if (!exists.rowCount) {
    const name = database.replace(/"/g, '');
    try { await admin.query(`create database "${name}" encoding 'UTF8' template template0`); } catch { await admin.query(`create database "${name}"`); }
  }
  await admin.end();
  return { url: `postgres://nexora:nexora@localhost:${port}/${database}`, port, stop: () => server.stop() };
}
