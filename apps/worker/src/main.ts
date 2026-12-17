/**
 * NEXORA worker: the queue consumer + scheduler. All run progress is database state, so this process can be killed at any time:
 * leases expire and another worker (or this one after a restart) resumes from the step checkpoints.
 */
import 'dotenv/config';
import { hostname } from 'node:os';
import { closeDb, createDb, sql } from '@nexora/database';
import { createLogger, parseLogLevel } from '@nexora/observability';
import { createProvider, providerFromEnv } from '@nexora/providers';
import { createEngineContext, runWorkerLoop } from '@nexora/orchestration';

const intEnv = (name: string, fallback: number, min = 1): number => {
  const raw = process.env[name]; if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be an integer >= ${min}, got "${raw}"`);
  return n;
};

async function main(): Promise<void> {
  const logger = createLogger({ name: 'worker', level: parseLogLevel(process.env.LOG_LEVEL, 'info') });
  const workerId = process.env.WORKER_ID?.trim() || `worker-${hostname()}-${process.pid}`;
  const concurrency = intEnv('WORKER_CONCURRENCY', 4);
  const pollMs = intEnv('WORKER_POLL_MS', 500, 50);
  const tickMs = intEnv('SCHEDULER_TICK_MS', 5_000, 250);
  const leaseMs = intEnv('WORKER_LEASE_MS', 60_000, 1_000);

  const db = createDb(process.env.DATABASE_URL, { max: Math.max(10, concurrency * 3) });
  await db.execute(sql`select 1`); // fail fast (and loudly) when the database is unreachable

  // simulation is ALWAYS available; the live provider exists only when a key is configured (never a silent fallback)
  const simulation = createProvider('simulation');
  const openai = process.env.OPENAI_API_KEY ? providerFromEnv({ ...process.env, NEXORA_PROVIDER: 'openai' }) : undefined;
  const ctx = createEngineContext({ db, providers: { simulation, ...(openai ? { openai } : {}) }, logger, workerId, leaseMs });

  logger.info('NEXORA worker starting', {
    workerId, concurrency, pollMs, tickMs, leaseMs,
    providerMode: openai ? 'simulation + live (openai-compatible, used only for runs started in live mode)' : 'simulation only (deterministic, no external calls; live mode runs are refused)',
    liveProviderConfigured: Boolean(openai),
  });

  const ac = new AbortController();
  let stopping = false;
  const stop = (sig: string) => {
    if (stopping) { logger.warn('second signal received: exiting immediately', { signal: sig }); process.exit(1); }
    stopping = true; logger.info('shutdown requested; draining in-flight jobs', { signal: sig }); ac.abort();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  const stats = await runWorkerLoop({ ctx, concurrency, pollMs, tickMs, signal: ac.signal, shutdownGraceMs: intEnv('WORKER_SHUTDOWN_GRACE_MS', 30_000) });
  logger.info('worker exited cleanly', { ...stats });
  await closeDb(db);
}

main().catch((e) => {
  process.stderr.write(`${JSON.stringify({ level: 'error', msg: 'worker crashed', error: e instanceof Error ? e.message : String(e) })}\n`);
  process.exit(1);
});
