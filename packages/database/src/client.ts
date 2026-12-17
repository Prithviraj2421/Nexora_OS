import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };
/** Either the root db or a transaction handle: all repository functions accept this. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

export function createDb(connectionString = process.env.DATABASE_URL, opts: { max?: number } = {}): Db {
  if (!connectionString) throw new Error('DATABASE_URL is not set');
  // pg returns bigint (int8) as string by default; we use safe integers (< 2^53) everywhere.
  pg.types.setTypeParser(20, (v) => Number(v));
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10 });
  // An idle pooled client can die (PostgreSQL restart, failover, pg_terminate_backend). node-postgres then emits 'error'
  // on the pool; with no listener that is an unhandled event that crashes the whole process (worker and web app).
  // The pool discards the dead client itself, so logging is all that is needed. Never log the connection string.
  pool.on('error', (err) => { console.error(`[db] idle client error (connection dropped, pool will reconnect): ${err.message}`); });
  return drizzle(pool, { schema }) as unknown as Db;
}

export async function closeDb(db: Db) { await db.$client.end(); }

const globalForDb = globalThis as unknown as { __nexoraDb?: Db };
/** Process-wide singleton (Next.js dev hot reload safe). */
export function getDb(): Db {
  return (globalForDb.__nexoraDb ??= createDb());
}
