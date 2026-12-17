import { eq } from 'drizzle-orm';
import { schema, type Db } from '@nexora/database';
import { seedDemo } from '@nexora/demo';
import { createEngineContext, runUntilIdle, type EngineContext } from '@nexora/orchestration';
import { SimulationProvider } from '@nexora/providers';
import { createTestDb, type TestDb } from '../../helpers/testdb';

export const TOKEN = 'test-token-0123456789-abcdefghijklmnop';
export const SECRET_KEY = 'sk-test-SECRETVALUE1234567890abcdef';

export interface ApiEnv { t: TestDb; db: Db; ctx: EngineContext; workspaceId: string; drain: () => Promise<void>; cleanup: () => Promise<void> }

/** Isolated, migrated, demo-seeded database; env is set BEFORE any handler runs (handlers read env/DB lazily per call). */
export async function setupApi(): Promise<ApiEnv> {
  const t = await createTestDb();
  process.env.DATABASE_URL = t.url;
  process.env.NEXORA_ACCESS_TOKEN = TOKEN;
  process.env.NEXORA_WORKSPACE_SLUG = 'asteriq';
  process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '1000';
  process.env.NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN = '1000';
  process.env.NEXORA_RATE_LIMIT_READ_PER_MIN = '100000';
  process.env.NEXORA_RATE_LIMIT_WRITE_PER_MIN = '100000';
  process.env.NEXORA_SSE_POLL_MS = '50';
  delete process.env.OPENAI_API_KEY;
  (globalThis as unknown as { __nexoraDb?: Db }).__nexoraDb = t.db;
  await seedDemo(t.db);
  const [ws] = await t.db.select().from(schema.workspaces).where(eq(schema.workspaces.slug, 'asteriq'));
  const ctx = createEngineContext({ db: t.db, providers: { simulation: new SimulationProvider() }, workerId: 'api-test-worker', retry: { baseMs: 1, maxAttempts: 3 }, leaseMs: 30_000 });
  return {
    t, db: t.db, ctx, workspaceId: ws!.id,
    drain: async () => { await runUntilIdle(ctx, { fastForward: true, maxJobs: 600, maxMs: 50_000 }); },
    cleanup: async () => { (globalThis as unknown as { __nexoraDb?: Db }).__nexoraDb = undefined; await t.cleanup(); },
  };
}

type Handler = (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>;
export interface CallOpts { method?: string; query?: Record<string, string | number | boolean>; body?: unknown; rawBody?: string; params?: Record<string, string>; auth?: 'token' | 'none' | { cookie: string; csrf?: string | null }; headers?: Record<string, string> }
export interface ApiResult<T = any> { status: number; body: T; headers: Headers; text: string; res: Response }

export async function call<T = any>(handler: Handler, path: string, o: CallOpts = {}): Promise<ApiResult<T>> {
  const method = o.method ?? (o.body !== undefined || o.rawBody !== undefined ? 'POST' : 'GET');
  const url = new URL(`http://localhost${path}`);
  for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, String(v));
  const headers: Record<string, string> = {};
  const auth = o.auth ?? 'token';
  if (auth === 'token') headers['x-nexora-token'] = TOKEN;
  else if (auth !== 'none') {
    headers.cookie = `nexora_session=${auth.cookie}${auth.csrf ? `; nexora_csrf=${auth.csrf}` : ''}`;
    if (auth.csrf) headers['x-nexora-csrf'] = auth.csrf;
  }
  Object.assign(headers, o.headers ?? {});
  let body: string | undefined;
  if (o.rawBody !== undefined) body = o.rawBody;
  else if (o.body !== undefined) { body = JSON.stringify(o.body); headers['content-type'] = 'application/json'; }
  const res = await handler(new Request(url, { method, headers, body }), { params: Promise.resolve(o.params ?? {}) });
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* non-JSON (csv, sse) */ }
  return { status: res.status, body: parsed as T, headers: res.headers, text, res };
}

/** Logs in through the real handler and returns the cookie values. */
export async function loginCookies(login: Handler): Promise<{ session: string; csrf: string; setCookies: string[] }> {
  const r = await call(login, '/api/auth/login', { auth: 'none', body: { token: TOKEN } });
  if (r.status !== 200) throw new Error(`login failed: ${r.status} ${r.text}`);
  const set = r.headers.getSetCookie();
  const pick = (n: string) => set.find((c) => c.startsWith(`${n}=`))!.split(';')[0]!.slice(n.length + 1);
  return { session: pick('nexora_session'), csrf: pick('nexora_csrf'), setCookies: set };
}

export async function counts(db: Db, kind: string): Promise<number> {
  const rows = await db.select().from(schema.outputArtifacts).where(eq(schema.outputArtifacts.kind, kind));
  return rows.length;
}
