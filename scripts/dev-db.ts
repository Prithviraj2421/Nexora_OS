import 'dotenv/config';
import { startEmbeddedPostgres, createDb, runMigrations, closeDb } from '@nexora/database';

const port = Number(new URL(process.env.DATABASE_URL ?? 'postgres://nexora:nexora@localhost:54320/nexora').port || 54320);
const h = await startEmbeddedPostgres({ dataDir: '.pgdata/dev', port, database: 'nexora', persistent: true });
const db = createDb(h.url, { max: 2 });
await runMigrations(db); await closeDb(db);
console.log(`[nexora] embedded PostgreSQL ready on ${h.url}  (Ctrl+C to stop)`);
const stop = async () => { await h.stop(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
