import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login } from '@/lib/server/handlers/auth';
import { listAgents } from '@/lib/server/handlers/agents';
import { setupApi, call, TOKEN, type ApiEnv } from './helpers';

let env: ApiEnv;
beforeAll(async () => { env = await setupApi(); });
afterAll(async () => { await env?.cleanup(); });

describe('rate limiting (DB-backed)', () => {
  it('login is throttled: 429 with Retry-After once the per-minute budget is spent', async () => {
    process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '3';
    const codes: number[] = [];
    let last;
    for (let i = 0; i < 5; i++) { last = await call(login, '/api/auth/login', { auth: 'none', body: { token: i % 2 ? TOKEN : 'wrong' } }); codes.push(last.status); }
    expect(codes.slice(0, 3)).not.toContain(429);
    expect(codes[3]).toBe(429);
    expect(codes[4]).toBe(429);
    expect(last!.body.error.code).toBe('RATE_LIMITED');
    expect(Number(last!.headers.get('retry-after'))).toBeGreaterThan(0);
    process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '1000';
  });

  it('even a CORRECT token is refused while the login bucket is exhausted', async () => {
    process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '1';
    await call(login, '/api/auth/login', { auth: 'none', body: { token: TOKEN } });
    const r = await call(login, '/api/auth/login', { auth: 'none', body: { token: TOKEN } });
    expect(r.status).toBe(429);
    process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '1000';
  });

  it('repeated wrong header tokens lock out the client (the right token is then also refused until the window resets)', async () => {
    process.env.NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN = '3';
    const bad = { auth: 'none' as const, headers: { 'x-nexora-token': 'wrong-wrong-wrong' } };
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await call(listAgents, '/api/agents', bad)).status);
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    expect(codes[4]).toBe(429);
    expect((await call(listAgents, '/api/agents')).status).toBe(429);
    process.env.NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN = '1000';
  });

  it('the generic per-client limiter applies to reads', async () => {
    process.env.NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN = '1000';
    process.env.NEXORA_RATE_LIMIT_READ_PER_MIN = '4';
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await call(listAgents, '/api/agents')).status);
    expect(codes).toContain(429);
    expect(codes[0]).toBe(200);
    process.env.NEXORA_RATE_LIMIT_READ_PER_MIN = '100000';
  });
});
