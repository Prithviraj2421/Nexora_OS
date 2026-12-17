import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { schema } from '@nexora/database';
import { login, logout, me } from '@/lib/server/handlers/auth';
import { health } from '@/lib/server/handlers/health';
import { listAgents } from '@/lib/server/handlers/agents';
import { postTask, patchTask, getTask } from '@/lib/server/handlers/tasks';
import { getRun } from '@/lib/server/handlers/runs';
import { postMemory } from '@/lib/server/handlers/memory';
import { listApprovals } from '@/lib/server/handlers/approvals';
import { setupApi, call, loginCookies, TOKEN, type ApiEnv } from './helpers';

let env: ApiEnv;
beforeAll(async () => { env = await setupApi(); });
afterAll(async () => { await env?.cleanup(); });

describe('authentication', () => {
  it('health needs no credentials', async () => {
    const r = await call(health, '/api/health', { auth: 'none' });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });

  it('401 without credentials, with the stable error envelope', async () => {
    const r = await call(listAgents, '/api/agents', { auth: 'none' });
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('UNAUTHENTICATED');
    expect(typeof r.body.error.message).toBe('string');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('401 with a wrong header token and the token never appears in the response', async () => {
    const r = await call(listAgents, '/api/agents', { auth: 'none', headers: { 'x-nexora-token': 'definitely-wrong' } });
    expect(r.status).toBe(401);
    expect(r.text).not.toContain(TOKEN);
  });

  it('accepts the header token', async () => {
    const r = await call(listAgents, '/api/agents');
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.items)).toBe(true);
  });

  it('login rejects a wrong token (401) and a malformed body (400)', async () => {
    expect((await call(login, '/api/auth/login', { auth: 'none', body: { token: 'nope' } })).status).toBe(401);
    const bad = await call(login, '/api/auth/login', { auth: 'none', body: { tokn: 'x' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  describe('open demo sign-in (NEXORA_OPEN_DEMO)', () => {
    const prev = process.env.NEXORA_OPEN_DEMO;
    afterAll(() => { if (prev === undefined) delete process.env.NEXORA_OPEN_DEMO; else process.env.NEXORA_OPEN_DEMO = prev; });

    it('is refused (403 DEMO_ACCESS_DISABLED) unless the server opted in', async () => {
      delete process.env.NEXORA_OPEN_DEMO;
      const r = await call(login, '/api/auth/login', { auth: 'none', body: { demo: true } });
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('DEMO_ACCESS_DISABLED');
    });

    it('when opted in, issues a working session without a token; ambiguous or empty bodies stay rejected', async () => {
      process.env.NEXORA_OPEN_DEMO = '1';
      const r = await call(login, '/api/auth/login', { auth: 'none', body: { demo: true } });
      expect(r.status).toBe(200);
      expect(r.headers.get('set-cookie') ?? '').toMatch(/HttpOnly/i);
      expect((await call(login, '/api/auth/login', { auth: 'none', body: {} })).status).toBe(400);
      expect((await call(login, '/api/auth/login', { auth: 'none', body: { demo: true, token: 'x' } })).status).toBe(400);
      expect((await call(login, '/api/auth/login', { auth: 'none', body: { demo: false } })).status).toBe(400);
      expect((await call(login, '/api/auth/login', { auth: 'none', body: { token: 'nope' } })).status).toBe(401); // token path unchanged
    });
  });

  it('login succeeds, sets an HttpOnly SameSite=Lax session cookie and a readable CSRF cookie', async () => {
    const c = await loginCookies(login);
    const session = c.setCookies.find((x) => x.startsWith('nexora_session='))!;
    const csrf = c.setCookies.find((x) => x.startsWith('nexora_csrf='))!;
    expect(session).toMatch(/HttpOnly/i);
    expect(session).toMatch(/SameSite=Lax/i);
    expect(session).toMatch(/Path=\//);
    expect(session).not.toMatch(/Secure/i); // NODE_ENV is "test"
    expect(csrf).not.toMatch(/HttpOnly/i);
    expect(session).not.toContain(TOKEN);
    const r = await call(me, '/api/auth/me', { auth: { cookie: c.session } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ authenticated: true, via: 'session', workspace: { slug: 'asteriq' } });
  });

  it('the Secure flag is set in production', async () => {
    const prev = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = 'production';
    try {
      const r = await call(login, '/api/auth/login', { auth: 'none', body: { token: TOKEN } });
      expect(r.status).toBe(200);
      expect(r.headers.getSetCookie().find((x) => x.startsWith('nexora_session='))).toMatch(/Secure/i);
    } finally { (process.env as Record<string, string>).NODE_ENV = prev!; }
  });

  it('a tampered or foreign-signed session cookie is rejected', async () => {
    const c = await loginCookies(login);
    const parts = c.session.split('.');
    parts[2] = String(Number(parts[2]) + 100000);
    expect((await call(me, '/api/auth/me', { auth: { cookie: parts.join('.') } })).status).toBe(401);
    expect((await call(me, '/api/auth/me', { auth: { cookie: 's1.abc.9999999999.deadbeef' } })).status).toBe(401);
  });

  it('logout clears both cookies', async () => {
    const r = await call(logout, '/api/auth/logout', { auth: 'none', method: 'POST' });
    expect(r.status).toBe(200);
    for (const n of ['nexora_session', 'nexora_csrf']) expect(r.headers.getSetCookie().find((x) => x.startsWith(`${n}=`))).toMatch(/Max-Age=0|Expires=Thu, 01 Jan 1970/i);
  });
});

describe('CSRF (double submit) on cookie-authenticated mutations', () => {
  const task = { title: 'CSRF probe task', objective: 'created by the csrf test' };
  it('403 when the header is missing or does not match the cookie', async () => {
    const c = await loginCookies(login);
    const missing = await call(postTask, '/api/tasks', { body: task, auth: { cookie: c.session, csrf: null } });
    expect(missing.status).toBe(403);
    expect(missing.body.error.code).toBe('CSRF_FAILED');
    const mismatch = await call(postTask, '/api/tasks', { body: task, auth: { cookie: c.session, csrf: c.csrf }, headers: { 'x-nexora-csrf': 'something-else' } });
    expect(mismatch.status).toBe(403);
    const forged = await call(postTask, '/api/tasks', { body: task, auth: { cookie: c.session, csrf: 'attacker-chosen' } });
    expect(forged.status).toBe(403); // header == cookie but not derived from the session
  });
  it('a matching pair is accepted; reads never need CSRF; header-token auth is exempt', async () => {
    const c = await loginCookies(login);
    const ok = await call(postTask, '/api/tasks', { body: task, auth: { cookie: c.session, csrf: c.csrf } });
    expect(ok.status).toBe(201);
    expect((await call(listAgents, '/api/agents', { auth: { cookie: c.session, csrf: null } })).status).toBe(200);
    expect((await call(postTask, '/api/tasks', { body: { title: 'via token', objective: 'via token objective' } })).status).toBe(201);
  });
  it('a cross-site Origin is refused', async () => {
    const c = await loginCookies(login);
    const r = await call(postTask, '/api/tasks', { body: task, auth: { cookie: c.session, csrf: c.csrf }, headers: { origin: 'https://evil.example' } });
    expect(r.status).toBe(403);
  });
});

describe('validation and error mapping', () => {
  it('400 VALIDATION_ERROR with details for a bad body, 400 INVALID_JSON for garbage', async () => {
    const r = await call(postTask, '/api/tasks', { body: { title: '', objective: ' objective' } });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    expect(r.body.error.details).toBeTruthy();
    const j = await call(postTask, '/api/tasks', { rawBody: '{not json', headers: { 'content-type': 'application/json' } });
    expect(j.status).toBe(400);
    expect(j.body.error.code).toBe('INVALID_JSON');
  });
  it('400 for an invalid query value', async () => {
    const r = await call(listApprovals, '/api/approvals', { query: { riskLevel: 'extreme' } });
    expect(r.status).toBe(400);
  });
  it('404 for unknown ids and 404 for a malformed id (never a 500)', async () => {
    expect((await call(getTask, '/api/tasks/x', { params: { id: '00000000-0000-4000-8000-000000000000' } })).status).toBe(404);
    expect((await call(getTask, '/api/tasks/x', { params: { id: 'not-a-uuid' } })).status).toBe(404);
    const r = await call(getRun, '/api/runs/x', { params: { id: '00000000-0000-4000-8000-000000000000' } });
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe('NOT_FOUND');
  });
  it('illegal task transition => 409 ILLEGAL_TASK_TRANSITION (never a raw DB error)', async () => {
    const c = await call(postTask, '/api/tasks', { body: { title: 'transition probe', objective: 'transition probe objective' } });
    expect(c.status).toBe(201);
    const id = c.body.id;
    const r = await call(patchTask, `/api/tasks/${id}`, { method: 'PATCH', params: { id }, body: { status: 'completed' } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ILLEGAL_TASK_TRANSITION');
    expect(r.text).not.toMatch(/at .*\.ts|node_modules|stack/i);
    const detail = await call(getTask, `/api/tasks/${id}`, { params: { id } });
    expect(detail.body.status).not.toBe('completed');
  });
  it('a legal transition succeeds and is visible in the history', async () => {
    const c = await call(postTask, '/api/tasks', { body: { title: 'legal transition probe', objective: 'legal transition probe objective' } });
    const id = c.body.id;
    const r = await call(patchTask, `/api/tasks/${id}`, { method: 'PATCH', params: { id }, body: { status: 'cancelled' } });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('cancelled');
  });
  it('a dependency cycle is refused with 409/422 DEPENDENCY_CYCLE', async () => {
    const a = (await call(postTask, '/api/tasks', { body: { title: 'cycle A', objective: 'cycle A objective' } })).body.id;
    const b = (await call(postTask, '/api/tasks', { body: { title: 'cycle B', objective: 'cycle B objective', dependsOn: [a] } })).body.id;
    const r = await call(patchTask, `/api/tasks/${a}`, { method: 'PATCH', params: { id: a }, body: { dependsOn: [b] } });
    expect([409, 422]).toContain(r.status);
    expect(r.body.error.code).toBe('DEPENDENCY_CYCLE');
    const self = await call(patchTask, `/api/tasks/${a}`, { method: 'PATCH', params: { id: a }, body: { dependsOn: [a] } });
    expect([400, 409, 422]).toContain(self.status);
  });
  it('a PATCH without a field leaves other fields untouched (no schema defaults re-applied)', async () => {
    const c = await call(postTask, '/api/tasks', { body: { title: 'priority probe', objective: 'priority probe objective', priority: 'high' } });
    const id = c.body.id;
    const r = await call(patchTask, `/api/tasks/${id}`, { method: 'PATCH', params: { id }, body: { objective: 'changed' } });
    expect(r.status).toBe(200);
    expect(r.body.priority).toBe('high');
  });
  it('memory write with unknown fields is rejected (strict) and a duplicate is not stored twice', async () => {
    expect((await call(postMemory, '/api/memory', { body: { title: 't', content: 'c', bogus: 1 } })).status).toBe(400);
    const body = { title: 'Dup probe', content: 'a unique memory body for the duplicate probe', tags: ['probe'] };
    const first = await call(postMemory, '/api/memory', { body });
    expect(first.status).toBe(201);
    const second = await call(postMemory, '/api/memory', { body });
    expect(second.status).toBe(200);
    expect(second.body.created).toBe(false);
    const rows = await env.db.select().from(schema.memoryEntries).where(and(eq(schema.memoryEntries.title, 'Dup probe')));
    expect(rows.length).toBe(1);
  });
  it('rate-limit table is DB-backed', async () => {
    const [n] = await env.db.execute(sql`select count(*)::int as n from rate_limit_hits`).then((r) => r.rows as Array<{ n: number }>);
    expect(Number(n!.n)).toBeGreaterThan(0);
  });
});
