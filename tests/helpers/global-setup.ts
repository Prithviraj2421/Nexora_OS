import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { startEmbeddedPostgres } from '@nexora/database';

/** Starts ONE real PostgreSQL server for the whole integration run; each test file gets its own database. */
export default async function setup() {
  if (process.env.TEST_DATABASE_ADMIN_URL) return; // CI / docker compose provides its own server
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-pg-'));
  const port = 54000 + Math.floor(Math.random() * 900);
  const h = await startEmbeddedPostgres({ dataDir: dir, port, database: 'postgres', persistent: false });
  process.env.TEST_DATABASE_ADMIN_URL = `postgres://nexora:nexora@localhost:${port}/postgres`;
  process.env.NEXORA_TEST_PG_PORT = String(port);
  return async () => { await h.stop(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* windows file locks */ } };
}
