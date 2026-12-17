/**
 * D (part 1) — authentication bypass, CSRF on EVERY mutating route (route table is discovered from the file system, so a new route
 * cannot silently skip the check), header/cookie injection, mass assignment.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, schema, sql } from '@nexora/database';
import { createSession, verifySession } from '@/lib/server/auth';
import { login } from '@/lib/server/handlers/auth';
import { call, loginCookies, TOKEN, type ApiEnv } from '../api/helpers';
import { setupWithRival, MARK, type Rival } from './fixtures';

type Handler = (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>;
interface RouteEntry { file: string; url: string; method: string; handler: Handler; params: Record<string, string> }

const modules = import.meta.glob('/apps/web/src/app/api/**/route.ts', { eager: true }) as Record<string, Record<string, unknown>>;
const UUID0 = '00000000-0000-4000-8000-000000000000';
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** the only routes that are intentionally reachable without a credential */
const PUBLIC = new Set(['GET /api/health', 'POST /api/auth/login', 'POST /api/auth/logout']);

function routeTable(): RouteEntry[] {
  const out: RouteEntry[] = [];
  for (const [file, mod] of Object.entries(modules)) {
    const rel = file.replace('/apps/web/src/app/api', '').replace(/\/route\.ts$/, '');
    const params: Record<string, string> = {};
    const url = '/api' + rel.replace(/\[(\w+)\]/g, (_m, name: string) => { const v = name === 'id' ? UUID0 : name === 'key' ? 'x' : 'cancel'; params[name] = v; return v; });
    for (const m of METHODS) if (typeof mod[m] === 'function') out.push({ file, url, method: m, handler: mod[m] as Handler, params });
  }
  return out;
}
const ROUTES = routeTable();
const label = (r: RouteEntry) => `${r.method} ${r.url.replace(UUID0, ':id')}`;

let env: ApiEnv; let rival: Rival;
beforeAll(async () => { ({ env, rival } = await setupWithRival()); });
afterAll(async () => { await env?.cleanup(); });

const send = async (r: RouteEntry, headers: Record<string, string> = {}, body?: unknown) => {
  const init: RequestInit = { method: r.method, headers: { ...headers, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
  const res = await r.handler(new Request(`http://localhost${r.url}`, init), { params: Promise.resolve(r.params) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
};

describe('route table discovery', () => {
  it('finds the whole API surface (guards against the glob silently matching nothing)', () => {
    expect(ROUTES.length).toBeGreaterThan(60);
    expect(ROUTES.filter((r) => r.method !== 'GET').length).toBeGreaterThan(30);
    expect(ROUTES.some((r) => r.url === '/api/events/stream')).toBe(true);
  });
});

describe('authentication: every route except the three public ones refuses anonymous callers', () => {
  for (const r of ROUTES.filter((x) => !PUBLIC.has(label(x)))) {
    it(`${label(r)} -> 401 without credentials`, async () => {
      const x = await send(r, {}, r.method === 'GET' ? undefined : {});
      expect(x.status, x.text).toBe(401);
      expect(x.json?.error?.code).toBe('UNAUTHENTICATED');
    });
  }
  it('the public set is exactly health/login/logout (nothing else was exposed by accident)', () => {
    expect(ROUTES.filter((r) => PUBLIC.has(label(r))).map(label).sort()).toEqual([...PUBLIC].sort());
  });
});

describe('session cookie forgery', () => {
  const agents = ROUTES.find((r) => label(r) === 'GET /api/agents')!;
  const withCookie = (v: string) => send(agents, { cookie: `nexora_session=${encodeURIComponent(v)}` });

  it('rejects tampered signature, tampered expiry, swapped nonce, wrong version/arity and junk', async () => {
    const good = createSession().sessionToken;
    expect((await withCookie(good)).status).toBe(200);
    const [v, nonce, exp, sig] = good.split('.');
    const flipped = sig!.slice(0, -1) + (sig!.endsWith('A') ? 'B' : 'A');
    const cases = [
      `${v}.${nonce}.${exp}.${flipped}`,
      `${v}.${nonce}.${Number(exp) + 3_600_000}.${sig}`,           // extended lifetime, old signature
      `${v}.${nonce}x.${exp}.${sig}`,                                // different nonce
      `s2.${nonce}.${exp}.${sig}`, `${v}.${nonce}.${exp}`, `${v}.${nonce}.${exp}.${sig}.extra`, `${v}.${nonce}.${exp}.`,
      '', 'null', 'undefined', '..', '.'.repeat(3), 'a'.repeat(100_000), `${v}.${nonce}.NaN.${sig}`, `${v}.${nonce}.1e999.${sig}`, `${v}.${nonce}.-1.${sig}`,
    ];
    for (const c of cases) { const x = await withCookie(c); expect(x.status, `cookie ${c.slice(0, 40)}`).toBe(401); }
  });

  it('rejects an expired session and a session signed with a different token (rotation invalidates everything)', async () => {
    const old = createSession(new Date(Date.now() - 13 * 3600_000));
    expect(verifySession(old.sessionToken)).toBeNull();
    expect((await withCookie(old.sessionToken)).status).toBe(401);
    const prev = process.env.NEXORA_ACCESS_TOKEN;
    process.env.NEXORA_ACCESS_TOKEN = 'some-other-token-0123456789abcdef';
    const foreign = createSession().sessionToken;
    process.env.NEXORA_ACCESS_TOKEN = prev;
    expect((await withCookie(foreign)).status).toBe(401);
    // and the token that WAS valid before a rotation stops working the moment the token changes
    const sess = createSession().sessionToken;
    process.env.NEXORA_ACCESS_TOKEN = 'rotated-token-0123456789abcdefghijkl';
    expect((await withCookie(sess)).status).toBe(401);
    process.env.NEXORA_ACCESS_TOKEN = prev;
  });

  it('the header token must match exactly: case, whitespace, prefix, list and truncation variants are refused', async () => {
    for (const t of [TOKEN.toUpperCase(), ` ${TOKEN}x`, `${TOKEN}x`, TOKEN.slice(0, -1), `Bearer ${TOKEN}`, `${TOKEN},${TOKEN}`, `${TOKEN}\t`.replace('\t', 'x'), '', 'null']) {
      const x = await send(agents, { 'x-nexora-token': t });
      expect(x.status, `token variant ${t.slice(0, 12)}`).toBe(401);
    }
    expect((await send(agents, { 'x-nexora-token': TOKEN })).status).toBe(200);
  });

  it('401 responses reveal neither the token nor the signing material; the request id header is sanitised', async () => {
    const x = await send(agents, { 'x-nexora-token': 'wrong-token-value', 'x-request-id': '<script>alert(1)</script>"x' });
    expect(x.status).toBe(401);
    expect(x.text).not.toContain(TOKEN);
    expect(x.headers.get('x-request-id')).toMatch(/^[\w.-]+$/);
    expect(x.headers.get('www-authenticate')).toBeNull();
  });

  it('X-Forwarded-For spoofing does not mint a fresh rate-limit identity when the proxy is not trusted', async () => {
    delete process.env.NEXORA_TRUST_PROXY;
    const { clientKey } = await import('@/lib/server/auth');
    const a = clientKey(new Request('http://localhost/x', { headers: { 'x-forwarded-for': '1.2.3.4' } }));
    const b = clientKey(new Request('http://localhost/x', { headers: { 'x-forwarded-for': '5.6.7.8' } }));
    const ua = clientKey(new Request('http://localhost/x', { headers: { 'user-agent': 'rotating-agent-9' } }));
    expect(new Set([a, b, ua]).size).toBe(1);
  });

  it('with NEXORA_TRUST_PROXY=1 a client-prepended X-Forwarded-For entry cannot choose its own identity (the proxy-appended, right-most entry is used)', async () => {
    process.env.NEXORA_TRUST_PROXY = '1';
    try {
      const { clientKey } = await import('@/lib/server/auth');
      const k = (xff: string) => clientKey(new Request('http://localhost/x', { headers: { 'x-forwarded-for': xff } }));
      // a real proxy appends the peer it saw; whatever the client put before it is attacker-controlled
      expect(k('6.6.6.6, 203.0.113.9')).toBe(k('7.7.7.7, 203.0.113.9'));
      expect(k('203.0.113.9')).toBe(k('1.1.1.1, 203.0.113.9'));
      expect(k('203.0.113.9')).not.toBe(k('203.0.113.10'));
    } finally { delete process.env.NEXORA_TRUST_PROXY; }
  });
});

describe('CSRF: every mutating, cookie-authenticated route refuses a request without a valid double-submit token', () => {
  const mutating = ROUTES.filter((r) => r.method !== 'GET' && !PUBLIC.has(label(r)));
  let cookie = ''; let csrf = '';
  beforeAll(async () => { const c = await loginCookies(login); cookie = c.session; csrf = c.csrf; });

  it('discovered a meaningful number of mutating routes', () => { expect(mutating.length).toBeGreaterThan(30); });

  for (const r of mutating) {
    it(`${label(r)}: no csrf header / mismatching / forged -> 403, and the Origin check refuses cross-site callers`, async () => {
      const ck = (c: string | null) => `nexora_session=${encodeURIComponent(cookie)}${c ? `; nexora_csrf=${encodeURIComponent(c)}` : ''}`;
      // 1. session cookie only
      let x = await send(r, { cookie: ck(null) }, {});
      expect(x.status, x.text).toBe(403); expect(x.json.error.code).toBe('CSRF_FAILED');
      // 2. cookie + header present but header differs from the cookie
      x = await send(r, { cookie: ck(csrf), 'x-nexora-csrf': csrf.slice(0, -2) + 'zz' }, {});
      expect(x.status).toBe(403); expect(x.json.error.code).toBe('CSRF_FAILED');
      // 3. attacker-chosen cookie + header pair (cookie tossing): equal to each other, but not derived from THIS session
      x = await send(r, { cookie: ck('attacker-chosen-value'), 'x-nexora-csrf': 'attacker-chosen-value' }, {});
      expect(x.status).toBe(403); expect(x.json.error.code).toBe('CSRF_FAILED');
      // 4. correct double submit but a cross-site Origin
      x = await send(r, { cookie: ck(csrf), 'x-nexora-csrf': csrf, origin: 'https://evil.example' }, {});
      expect(x.status).toBe(403); expect(x.json.error.code).toBe('CSRF_ORIGIN');
      x = await send(r, { cookie: ck(csrf), 'x-nexora-csrf': csrf, origin: 'null' }, {});
      expect(x.status).toBe(403);
      // 5. a valid pair passes the CSRF gate (whatever the handler then says about the dummy ids/body, it is not a CSRF error)
      x = await send(r, { cookie: ck(csrf), 'x-nexora-csrf': csrf }, {});
      expect(['CSRF_FAILED', 'CSRF_ORIGIN', 'UNAUTHENTICATED']).not.toContain(x.json?.error?.code);
    });
  }

  it('a refused CSRF attempt has no side effects (nothing written)', async () => {
    const before = await env.db.execute(sql`select (select count(*) from agents)::int a, (select count(*) from memory_entries)::int m, (select count(*) from tasks)::int t`);
    const ck = `nexora_session=${encodeURIComponent(cookie)}`;
    for (const [path, body] of [['/api/memory', { title: 'csrf', content: 'csrf attack' }], ['/api/tasks', { title: 'csrf', objective: 'csrf attack' }]] as const) {
      const route = ROUTES.find((r) => r.url === path && r.method === 'POST')!;
      expect((await send(route, { cookie: ck }, body)).status).toBe(403);
    }
    const after = await env.db.execute(sql`select (select count(*) from agents)::int a, (select count(*) from memory_entries)::int m, (select count(*) from tasks)::int t`);
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('a cross-site form POST (text/plain, no custom header) cannot reach a handler: 403 from CSRF first, 415 otherwise', async () => {
    const route = ROUTES.find((r) => r.url === '/api/memory' && r.method === 'POST')!;
    const res = await route.handler(new Request('http://localhost/api/memory', { method: 'POST', headers: { cookie: `nexora_session=${encodeURIComponent(cookie)}`, 'content-type': 'text/plain', origin: 'https://evil.example' }, body: '{"title":"x","content":"y"}' }), { params: Promise.resolve({}) });
    expect(res.status).toBe(403);
    const viaToken = await route.handler(new Request('http://localhost/api/memory', { method: 'POST', headers: { 'x-nexora-token': TOKEN, 'content-type': 'text/plain' }, body: '{"title":"x","content":"y"}' }), { params: Promise.resolve({}) });
    expect(viaToken.status).toBe(415);
  });

  it('documented exemption: a header-token (script) request needs no CSRF token — and that credential is never sent by a browser on its own', async () => {
    const route = ROUTES.find((r) => r.url === '/api/notifications/read-all' && r.method === 'POST')!;
    expect((await send(route, { 'x-nexora-token': TOKEN })).status).toBe(200);
  });

  it('logout is the only mutating route that needs no credential; it can only clear cookies', async () => {
    const out = ROUTES.find((r) => label(r) === 'POST /api/auth/logout')!;
    const x = await send(out, {});
    expect(x.status).toBe(200);
    expect(x.headers.getSetCookie().every((c) => /Max-Age=0/.test(c))).toBe(true);
    // but even logout refuses a cross-site Origin
    expect((await send(out, { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('mass assignment: server-owned fields in bodies are ignored or rejected, never written', () => {
  const OTHER_UUID = '99999999-9999-4999-8999-999999999999';
  const dbAgents = () => env.db.select().from(schema.agents);

  it('POST /api/agents ignores id / workspaceId / createdAt / isManager', async () => {
    const { postAgent } = await import('@/lib/server/handlers/agents');
    const r = await call(postAgent, '/api/agents', { body: {
      name: 'Mass-Assign Probe', role: 'Probe', systemInstructions: 'x', id: OTHER_UUID, workspaceId: rival.workspaceId, isManager: true, createdAt: '2001-01-01T00:00:00Z', allowedTools: ['calculate'],
    } });
    expect(r.status).toBe(201);
    expect(r.body.id).not.toBe(OTHER_UUID);
    const [row] = (await dbAgents()).filter((a) => a.name === 'Mass-Assign Probe');
    expect(row!.workspaceId).toBe(env.workspaceId);
    expect(row!.workspaceId).not.toBe(rival.workspaceId);
    expect(row!.createdAt.getFullYear()).toBeGreaterThan(2020);
  });

  it('PATCH /api/agents/:id cannot move an agent to another workspace or change its id', async () => {
    const { postAgent, patchAgent } = await import('@/lib/server/handlers/agents');
    const created = await call(postAgent, '/api/agents', { body: { name: 'Patch Probe', role: 'Probe', systemInstructions: 'x' } });
    const id = created.body.id as string;
    const r = await call(patchAgent, `/api/agents/${id}`, { method: 'PATCH', params: { id }, body: { workspaceId: rival.workspaceId, id: OTHER_UUID, description: 'patched' } });
    expect([200, 400]).toContain(r.status);
    const [row] = (await dbAgents()).filter((a) => a.id === id);
    expect(row).toBeTruthy();
    expect(row!.workspaceId).toBe(env.workspaceId);
  });

  it('POST /api/tasks ignores status / runId / attempts / workspaceId (a client cannot create a task that is already "completed" in another workspace)', async () => {
    const { postTask } = await import('@/lib/server/handlers/tasks');
    const r = await call(postTask, '/api/tasks', { body: { title: 'mass', objective: 'assign', status: 'completed', runId: rival.runId, attempts: 99, workspaceId: rival.workspaceId, id: OTHER_UUID, failureReason: 'x', completedAt: '2001-01-01T00:00:00Z' } });
    expect(r.status).toBe(201);
    const [t] = await env.db.select().from(schema.tasks).where(eq(schema.tasks.title, 'mass'));
    expect(t!.workspaceId).toBe(env.workspaceId);
    expect(t!.status).not.toBe('completed');
    expect(t!.runId).toBeNull();
    expect(t!.attempts).toBe(0);
    expect(t!.id).not.toBe(OTHER_UUID);
  });

  it('strict bodies (memory, task patch, settings, login) reject unknown fields outright', async () => {
    const { postMemory } = await import('@/lib/server/handlers/memory');
    const { patchTask } = await import('@/lib/server/handlers/tasks');
    const { patchSettings } = await import('@/lib/server/handlers/settings');
    expect((await call(postMemory, '/api/memory', { body: { title: 't', content: 'c', workspaceId: rival.workspaceId } })).status).toBe(400);
    expect((await call(postMemory, '/api/memory', { body: { title: 't', content: 'c', authorLabel: 'ceo', deleted: true } })).status).toBe(400);
    const [t] = await env.db.select().from(schema.tasks).where(eq(schema.tasks.title, 'mass'));
    expect((await call(patchTask, `/api/tasks/${t!.id}`, { method: 'PATCH', params: { id: t!.id }, body: { workspaceId: rival.workspaceId } })).status).toBe(400);
    expect((await call(patchSettings, '/api/settings', { method: 'PATCH', body: { workspaceId: rival.workspaceId, openaiApiKey: 'sk-x' } })).status).toBe(400);
    expect((await call(login, '/api/auth/login', { auth: 'none', body: { token: TOKEN, admin: true } })).status).toBe(400);
  });

  it('an approval decision body cannot carry status/decidedBy/consumedAt: the server derives them', async () => {
    const { startScenario } = await import('@/lib/server/handlers/demo');
    const { decideApprovalRoute } = await import('@/lib/server/handlers/approvals');
    const sc = await call(startScenario, '/api/demo/scenarios/content-publishing/start', { params: { key: 'content-publishing' }, body: {} });
    expect(sc.status).toBe(202);
    await env.drain();
    const [target0] = await env.db.select().from(schema.approvalRequests).where(sql`workspace_id = ${env.workspaceId} and status = 'pending' and kind = 'tool_call'`);
    expect(target0, 'the scenario must park on a pending approval').toBeTruthy();
    const target = target0!;
    const r = await call(decideApprovalRoute, `/api/approvals/${target.id}/decision`, { params: { id: target.id }, body: { decision: 'reject', actionHash: target.actionHash, status: 'approved', decidedBy: 'CEO', consumedAt: '2001-01-01T00:00:00Z', comment: MARK } });
    expect(r.status).toBe(200);
    const [after] = await env.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, target.id));
    expect(after!.status).toBe('rejected');
    expect(after!.decidedBy).toMatch(/^operator/);
    expect(after!.consumedAt).toBeNull();
  });
});
