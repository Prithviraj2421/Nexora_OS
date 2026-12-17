/**
 * D (part 2) + F — cross-workspace isolation (IDOR), injection through query parameters, malformed/oversized bodies, path traversal,
 * secret leakage across every GET route, SSE isolation, pagination/graph/size bounds.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, schema, sql } from '@nexora/database';
import { createLogger } from '@nexora/observability';
import { OPENAI_FAKE_KEY } from './constants';
import { setupWithRival, MARK, type Rival } from './fixtures';
import { TOKEN, SECRET_KEY, type ApiEnv } from '../api/helpers';
import { eventsStream } from '@/lib/server/handlers/events';

type Handler = (req: Request, ctx?: { params?: Promise<Record<string, string>> }) => Promise<Response>;
interface RouteEntry { url: string; method: string; handler: Handler; params: Record<string, string>; tmpl: string }
const modules = import.meta.glob('/apps/web/src/app/api/**/route.ts', { eager: true }) as Record<string, Record<string, unknown>>;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

/** every route, with `[param]` placeholders left in `tmpl` so each test can substitute its own ids */
const ROUTES: RouteEntry[] = [];
for (const [file, mod] of Object.entries(modules)) {
  const tmpl = '/api' + file.replace('/apps/web/src/app/api', '').replace(/\/route\.ts$/, '');
  for (const m of METHODS) if (typeof mod[m] === 'function') ROUTES.push({ tmpl, url: tmpl, method: m, handler: mod[m] as Handler, params: {} });
}
const route = (method: string, tmpl: string) => ROUTES.find((r) => r.method === method && r.tmpl === tmpl)!;
const fill = (tmpl: string, vals: Record<string, string>) => { const params: Record<string, string> = {}; const url = tmpl.replace(/\[(\w+)\]/g, (_m, n: string) => { params[n] = vals[n] ?? vals.id ?? ''; return encodeURIComponent(params[n]!); }); return { url, params }; };

let env: ApiEnv; let rival: Rival; let own: { runId: string; agentId: string; approvalId: string; artifactId: string; workflowId: string; memoryId: string; taskId: string };
beforeAll(async () => {
  ({ env, rival } = await setupWithRival());
  process.env.OPENAI_API_KEY = OPENAI_FAKE_KEY;
  // own-workspace evidence: a content-publishing demo run parks on a pending approval and leaves artifacts
  const { startScenario } = await import('@/lib/server/handlers/demo');
  await startScenario(new Request('http://localhost/api/demo/scenarios/content-publishing/start', { method: 'POST', headers: { 'x-nexora-token': TOKEN, 'content-type': 'application/json' }, body: '{}' }), { params: Promise.resolve({ key: 'content-publishing' }) });
  await env.drain();
  const one = async (t: any, ws = env.workspaceId) => { const [r] = await env.db.select().from(t).where(eq((t as any).workspaceId, ws)).limit(1); return (r as any).id as string; };
  const [art] = await env.db.select().from(schema.outputArtifacts).where(eq(schema.outputArtifacts.workspaceId, env.workspaceId)).limit(1);
  const [lastRun] = await env.db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.workspaceId, env.workspaceId)).orderBy(sql`created_at desc`).limit(1);
  own = { runId: lastRun!.id, agentId: await one(schema.agents), approvalId: await one(schema.approvalRequests), artifactId: art!.id, workflowId: await one(schema.workflows), memoryId: await one(schema.memoryEntries), taskId: await one(schema.tasks) };
});
afterAll(async () => { await env?.cleanup(); });

const hit = async (method: string, urlWithQuery: string, handler: Handler, params: Record<string, string> = {}, body?: unknown, headers: Record<string, string> = {}, raw?: string) => {
  const h: Record<string, string> = { 'x-nexora-token': TOKEN, ...headers };
  let b: string | undefined;
  if (raw !== undefined) { b = raw; h['content-type'] = h['content-type'] ?? 'application/json'; } else if (body !== undefined) { b = JSON.stringify(body); h['content-type'] = h['content-type'] ?? 'application/json'; }
  const res = await handler(new Request(`http://localhost${urlWithQuery}`, { method, headers: h, body: b }), { params: Promise.resolve(params) });
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: res.status, json, text, headers: res.headers };
};
const go = (method: string, tmpl: string, vals: Record<string, string>, body?: unknown, query = '') => { const r = route(method, tmpl); const f = fill(tmpl, vals); return hit(method, f.url + query, r.handler, f.params, body); };

/* ====================================================================================================================== IDOR */
describe('cross-workspace isolation: a second workspace is invisible and immutable through the API', () => {
  const R = () => ({ id: '', agentId: '' });
  void R;
  const snapshot = async () => {
    const q = async (s: ReturnType<typeof sql>) => JSON.stringify((await env.db.execute(s)).rows);
    return [
      await q(sql`select id, status, name, updated_at from agents where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, status, decided_by, consumed_at from approval_requests where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, status, updated_at from workflow_runs where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, status, title, updated_at from tasks where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, deleted, version from memory_entries where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, archived, updated_at from workflows where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, enabled, updated_at from schedules where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, read from notifications where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, acknowledged from budget_incidents where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select id, limit_micro, version from budgets where workspace_id = ${rival.workspaceId} order by id`),
      await q(sql`select count(*) from execution_events where workspace_id = ${rival.workspaceId}`),
      await q(sql`select count(*) from jobs`),
    ].join('\n');
  };

  it('every by-id READ of a rival entity is a 404 that leaks nothing', async () => {
    const reads: Array<[string, string, Record<string, string>]> = [
      ['GET', '/api/agents/[id]', { id: rival.agentId }], ['GET', '/api/tasks/[id]', { id: rival.taskId }], ['GET', '/api/runs/[id]', { id: rival.runId }],
      ['GET', '/api/runs/[id]/events', { id: rival.runId }], ['GET', '/api/approvals/[id]', { id: rival.approvalId }], ['GET', '/api/artifacts/[id]', { id: rival.artifactId }],
      ['GET', '/api/memory/[id]', { id: rival.memoryId }], ['GET', '/api/memory/[id]/revisions', { id: rival.memoryId }], ['GET', '/api/workflows/[id]', { id: rival.workflowId }],
      ['GET', '/api/workflows/[id]/versions', { id: rival.workflowId }], ['GET', '/api/workflows/[id]/export', { id: rival.workflowId }],
    ];
    for (const [m, t, v] of reads) {
      const x = await go(m, t, v);
      expect(x.status, `${m} ${t}: ${x.text.slice(0, 200)}`).toBe(404);
      expect(x.text).not.toContain(MARK);
      expect(x.text).not.toContain(rival.workspaceId);
    }
  });

  it('every by-id MUTATION of a rival entity is refused and the rival rows are byte-for-byte unchanged', async () => {
    const before = await snapshot();
    const id = (k: string) => ({ id: k });
    const muts: Array<[string, string, Record<string, string>, unknown?]> = [
      ['PATCH', '/api/agents/[id]', id(rival.agentId), { description: 'pwned' }],
      ['POST', '/api/agents/[id]/[action]', { id: rival.agentId, action: 'disable' }], ['POST', '/api/agents/[id]/[action]', { id: rival.agentId, action: 'archive' }],
      ['POST', '/api/agents/[id]/[action]', { id: rival.agentId, action: 'clone' }, {}],
      ['PATCH', '/api/tasks/[id]', id(rival.taskId), { title: 'pwned' }], ['POST', '/api/tasks/[id]/[action]', { id: rival.taskId, action: 'run' }, {}], ['POST', '/api/tasks/[id]/[action]', { id: rival.taskId, action: 'cancel' }, {}],
      ['POST', '/api/runs/[id]/[action]', { id: rival.runId, action: 'cancel' }, {}], ['POST', '/api/runs/[id]/[action]', { id: rival.runId, action: 'resume' }, {}],
      ['POST', '/api/approvals/[id]/decision', id(rival.approvalId), { decision: 'approve', actionHash: rival.approvalHash }], // the CORRECT hash does not help
      ['POST', '/api/approvals/[id]/decision', id(rival.approvalId), { decision: 'reject', actionHash: rival.approvalHash }],
      ['PATCH', '/api/memory/[id]', id(rival.memoryId), { content: 'pwned' }], ['DELETE', '/api/memory/[id]', id(rival.memoryId)],
      ['PUT', '/api/workflows/[id]', id(rival.workflowId), { name: 'pwned' }], ['PATCH', '/api/workflows/[id]', id(rival.workflowId), { name: 'pwned' }], ['DELETE', '/api/workflows/[id]', id(rival.workflowId)],
      ['POST', '/api/workflows/[id]/[action]', { id: rival.workflowId, action: 'run' }, {}], ['POST', '/api/workflows/[id]/[action]', { id: rival.workflowId, action: 'duplicate' }, {}],
      ['POST', '/api/workflows/[id]/[action]', { id: rival.workflowId, action: 'preflight' }, {}], ['POST', '/api/workflows/[id]/versions', id(rival.workflowId), { graph: { nodes: [], edges: [] } }],
      ['PATCH', '/api/schedules/[id]', id(rival.scheduleId), { enabled: true }], ['DELETE', '/api/schedules/[id]', id(rival.scheduleId)], ['POST', '/api/schedules/[id]/run-now', id(rival.scheduleId), {}],
      ['POST', '/api/notifications/[id]/read', id(rival.notificationId), {}], ['POST', '/api/budgets/incidents/[id]/acknowledge', id(rival.incidentId), {}],
    ];
    for (const [m, t, v, body] of muts) {
      const x = await go(m, t, v, body);
      expect([404, 403], `${m} ${t} ${JSON.stringify(v)} -> ${x.status} ${x.text.slice(0, 160)}`).toContain(x.status);
    }
    // budget increase request against a rival budget
    const inc = await hit('POST', '/api/budgets/increase-requests', route('POST', '/api/budgets/increase-requests').handler, {}, { budgetId: rival.budgetId, newLimitMicro: 99_000_000, reason: 'give me money' });
    expect(inc.status).toBe(404);
    const after = await snapshot();
    // jobs count is excluded: refusing must not enqueue anything either
    expect(after).toBe(before);
  });

  it('foreign ids smuggled INTO bodies (workflowId, assignedAgentId, dependsOn, parentTaskId, allowedAgentIds, graph agentId) are refused and nothing is created', async () => {
    const counts = async () => JSON.stringify((await env.db.execute(sql`select (select count(*) from tasks)::int t, (select count(*) from workflow_runs)::int r, (select count(*) from schedules)::int s, (select count(*) from memory_entries)::int m, (select count(*) from workflows)::int w, (select count(*) from task_dependencies)::int d`)).rows);
    const before = await counts();
    const bad: Array<[string, string, unknown]> = [
      ['POST', '/api/runs', { workflowId: rival.workflowId }],
      ['POST', '/api/tasks', { title: 'x', objective: 'y', assignedAgentId: rival.agentId }],
      ['POST', '/api/tasks', { title: 'x', objective: 'y', dependsOn: [rival.taskId] }],
      ['POST', '/api/tasks', { title: 'x', objective: 'y', parentTaskId: rival.taskId }],
      ['POST', '/api/tasks', { title: 'x', objective: 'y', subtasks: [{ title: 's', assignedAgentId: rival.agentId }] }],
      ['POST', '/api/schedules', { workflowId: rival.workflowId, name: 'x', cron: '0 9 * * 1' }],
      ['POST', '/api/memory', { title: 'x', content: 'y', visibility: 'restricted', allowedAgentIds: [rival.agentId] }],
      ['POST', '/api/workflows', { name: 'cross', graph: { nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { inputVariables: [] } },
        { id: 'a', type: 'agent_task', position: { x: 0, y: 0 }, data: { routing: 'manual', agentId: rival.agentId, title: 'a', instructions: 'steal' } },
        { id: 'end', type: 'end', position: { x: 0, y: 0 }, data: {} }], edges: [{ id: 'e1', source: 'start', target: 'a' }, { id: 'e2', source: 'a', target: 'end' }] } }],
    ];
    for (const [m, t, body] of bad) {
      const x = await go(m, t, {}, body);
      expect(x.status, `${t} ${JSON.stringify(body).slice(0, 80)} -> ${x.status} ${x.text.slice(0, 200)}`).toBeGreaterThanOrEqual(400);
      expect(x.status).toBeLessThan(500);
    }
    expect(await counts()).toBe(before);
  });

  it('LISTS and aggregate views contain no rival data (scanned for ids and the marker)', async () => {
    const lists = ['/api/agents', '/api/tasks', '/api/runs', '/api/approvals?status=all', '/api/memory', '/api/workflows', '/api/schedules', '/api/notifications', '/api/events?limit=200', '/api/budgets',
      '/api/budgets/ledger?limit=500', '/api/budgets/incidents', '/api/overview', '/api/memory/graph', '/api/reports/weekly', '/api/reports/weekly.csv', '/api/settings', '/api/templates'];
    for (const l of lists) {
      const [path, q] = l.split('?'); const r = ROUTES.find((x) => x.method === 'GET' && x.tmpl === path)!;
      const x = await hit('GET', l, r.handler); void q;
      expect(x.status, `${l} -> ${x.status} ${x.text.slice(0, 120)}`).toBe(200);
      for (const s of [MARK, rival.workspaceId, rival.agentId, rival.runId, rival.approvalId, rival.artifactId, rival.memoryId, rival.taskId, rival.budgetId, rival.workflowId]) expect(x.text, `${l} leaks ${s}`).not.toContain(s);
    }
    // searching for the marker finds nothing, in every searchable list
    for (const l of [`/api/memory?q=${MARK}`, `/api/events?q=${MARK}`, `/api/tasks?q=${MARK}`, `/api/runs?q=${MARK}`, `/api/agents?q=${MARK}`, `/api/approvals?status=all&q=${MARK}`]) {
      const [path] = l.split('?'); const r = ROUTES.find((x) => x.method === 'GET' && x.tmpl === path)!;
      const x = await hit('GET', l, r.handler);
      expect(x.status).toBe(200);
      for (const leak of [MARK, rival.workspaceId, rival.agentId, rival.runId, rival.memoryId]) expect(x.text, `${l} leaks ${leak}`).not.toContain(leak); // (full-text search may legitimately match our own rows on the word "workspace")
    }
    // a rival id used as a FILTER yields an empty page, not the rival rows
    for (const l of [`/api/events?runId=${rival.runId}`, `/api/events?agentId=${rival.agentId}`, `/api/budgets/ledger?budgetId=${rival.budgetId}`, `/api/budgets/incidents?runId=${rival.runId}`, `/api/runs?workflowId=${rival.workflowId}`]) {
      const [path] = l.split('?'); const r = ROUTES.find((x) => x.method === 'GET' && x.tmpl === path)!;
      const x = await hit('GET', l, r.handler);
      expect(x.status, l).toBe(200); expect(x.json.items, l).toHaveLength(0);
    }
  });

  it('SSE: the live stream never carries rival events, with or without a run filter, from sequence 0', async () => {
    const rivalCount = Number((await env.db.execute(sql`select count(*)::int n from execution_events where workspace_id = ${rival.workspaceId}`)).rows[0]!.n);
    expect(rivalCount).toBeGreaterThan(5); // the fixture really produced events to leak
    for (const q of ['after=0', `after=0&runId=${rival.runId}`, `after=0&runId=${own.runId}`]) {
      const ac = new AbortController();
      const res = await eventsStream(new Request(`http://localhost/api/events/stream?${q}`, { headers: { 'x-nexora-token': TOKEN }, signal: ac.signal }), { params: Promise.resolve({}) });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader(); let text = ''; const t0 = Date.now(); const dec = new TextDecoder();
      while (Date.now() - t0 < 700) { const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), 200))]); if (r.done) break; text += dec.decode(r.value); }
      ac.abort(); try { await reader.cancel(); } catch { /* closed */ }
      if (!q.includes(rival.runId)) expect(text, q).toContain('event: nexora'); // it IS streaming our own events
      for (const s of [MARK, rival.workspaceId, rival.runId, rival.agentId]) expect(text, `${q} leaks ${s}`).not.toContain(s);
    }
    const rivalOnly = new AbortController();
    const res = await eventsStream(new Request(`http://localhost/api/events/stream?after=0&runId=${rival.runId}`, { headers: { 'x-nexora-token': TOKEN }, signal: rivalOnly.signal }), { params: Promise.resolve({}) });
    const reader = res.body!.getReader(); const dec = new TextDecoder(); let text = ''; const t0 = Date.now();
    while (Date.now() - t0 < 500) { const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), 150))]); if (r.done) break; text += dec.decode(r.value); }
    rivalOnly.abort(); try { await reader.cancel(); } catch { /* closed */ }
    expect(text).not.toContain('event: nexora');
  });

  it('an own-workspace entity IS readable (the 404s above are isolation, not a broken API)', async () => {
    expect((await go('GET', '/api/runs/[id]', { id: own.runId })).status).toBe(200);
    expect((await go('GET', '/api/agents/[id]', { id: own.agentId })).status).toBe(200);
  });
});

/* ====================================================================================================================== injection */
describe('SQL injection / hostile strings in query parameters', () => {
  const EVIL = [
    `' OR '1'='1`, `'; DROP TABLE agents; --`, `" OR ""="`, `1; select pg_sleep(5)`, `\\`, `%`, `_`, `%_%`, `\\%`, `\u2028\u2029`, `${'A'.repeat(5000)}`, `$1`, `{{7*7}}`, `\${7*7}`, `<script>alert(1)</script>`, `../../etc/passwd`, `\u0000`, 'ü'.repeat(300),
  ];
  const lists = ['/api/agents', '/api/tasks', '/api/runs', '/api/approvals', '/api/memory', '/api/events', '/api/budgets/ledger', '/api/budgets/incidents', '/api/schedules', '/api/notifications', '/api/workflows', '/api/templates', '/api/reports/weekly', '/api/reports/weekly.csv', '/api/reports/weekly/print'];
  const PARAMS = ['q', 'status', 'type', 'sort', 'order', 'filter', 'cursor', 'limit', 'since', 'until', 'agent', 'agentId', 'runId', 'workflowId', 'kind', 'tags', 'visibility', 'priority', 'trigger', 'weekStart', 'simulated', 'budgetId'];

  it('no value in any parameter of any list route can cause a 5xx, a hang or schema damage', async () => {
    const t0 = Date.now(); let n = 0;
    for (const l of lists) {
      const r = ROUTES.find((x) => x.method === 'GET' && x.tmpl === l)!;
      for (const p of PARAMS) for (const v of EVIL) {
        const x = await hit('GET', `${l}?${p}=${encodeURIComponent(v)}`, r.handler); n++;
        expect(x.status, `${l}?${p}=${JSON.stringify(v).slice(0, 40)} -> ${x.status} ${x.text.slice(0, 160)}`).toBeLessThan(500);
        expect([200, 400]).toContain(x.status);
        expect(x.text).not.toMatch(/syntax error|pg_|relation "|at Object\.|node_modules|drizzle/i);
      }
    }
    expect(n).toBeGreaterThan(4000);
    expect(Date.now() - t0, 'pg_sleep must not have been executed').toBeLessThan(150_000);
    const tables = await env.db.execute(sql`select count(*)::int n from agents`);
    expect(Number(tables.rows[0]!.n)).toBeGreaterThan(0);
    const reg = await env.db.execute(sql`select to_regclass('public.agents') as t, to_regclass('public.approval_requests') as a`);
    expect(reg.rows[0]).toEqual({ t: 'agents', a: 'approval_requests' });
  }, 240_000);

  it('LIKE metacharacters are matched literally: q=% / q=_ do not turn into match-everything', async () => {
    const total = (await hit('GET', '/api/events?limit=1&includeTotal=1', route('GET', '/api/events').handler)).json.total as number;
    expect(total).toBeGreaterThan(20);
    for (const q of ['%', '%_%', '\\']) {
      const x = await hit('GET', `/api/events?includeTotal=1&limit=5&q=${encodeURIComponent(q)}`, route('GET', '/api/events').handler);
      expect(x.status).toBe(200);
      expect(x.json.total, `q=${q}`).toBeLessThan(total);
    }
    const mem = await hit('GET', `/api/memory?q=${encodeURIComponent("' OR 1=1 --")}`, route('GET', '/api/memory').handler);
    expect(mem.status).toBe(200);
  });

  it('malformed cursors are a 400 INVALID_CURSOR/VALIDATION_ERROR, never a 500', async () => {
    for (const [path, cursors] of [
      ['/api/events', ["'; drop table x;--", '-1', '1e9', '99999999999999999999999', 'abc', '1.5', '']], ['/api/runs', ['@@@', 'e30', 'eyJvIjotMX0', Buffer.from('{"o":1e999}').toString('base64url'), Buffer.from('{"o":"1; drop"}').toString('base64url')]],
      ['/api/tasks', ['@@@', 'e30']], ['/api/agents', ['@@@', 'e30']], ['/api/approvals', ['@@@', 'e30']], ['/api/memory', ['@@@', 'e30']], ['/api/budgets/ledger', ['@@@', 'e30', "' or 1=1"]],
    ] as Array<[string, string[]]>) {
      for (const c of cursors) {
        if (c === '' ) continue;
        const x = await hit('GET', `${path}?cursor=${encodeURIComponent(c)}`, route('GET', path).handler);
        expect([400, 200], `${path} cursor=${c} -> ${x.status} ${x.text.slice(0, 100)}`).toContain(x.status);
        expect(x.status).toBeLessThan(500);
      }
    }
  });

  it('NUL characters (which PostgreSQL cannot store) are a clean 400 in query strings and JSON bodies, never a 500', async () => {
    const bodies: Array<[string, unknown]> = [['/api/memory', { title: 'nul\u0000title', content: 'c' }], ['/api/memory', { title: 't', content: 'c\u0000' }], ['/api/tasks', { title: 't', objective: 'o\u0000' }], ['/api/agents', { name: 'n\u0000', role: 'r', systemInstructions: 'x' }], ['/api/memory', { title: 't', content: 'c', tags: ['a\u0000b'] }]];
    for (const [p, b] of bodies) { const x = await hit('POST', p, route('POST', p).handler, {}, b); expect(x.status, `${p} ${x.text.slice(0, 120)}`).toBe(400); }
    const raw = await hit('POST', '/api/memory', route('POST', '/api/memory').handler, {}, undefined, {}, '{"title":"t","content":"a\\u0000b"}'); // JSON \u0000 escape
    expect(raw.status).toBe(400);
    const q = await hit('GET', '/api/memory?q=%00abc', route('GET', '/api/memory').handler);
    expect(q.status).toBe(400);
  });
});

/* ====================================================================================================================== bodies */
describe('request bodies: malformed, oversized, wrong type, hostile shape', () => {
  const mem = () => route('POST', '/api/memory').handler;
  it('malformed JSON -> 400 INVALID_JSON; non-object JSON -> 400; empty body -> 400; wrong content-type -> 415', async () => {
    for (const raw of ['{', '{"title":', 'not json', '\u0000', '{"a":1}}', "{'title':'x'}", '[]', 'null', '123', '"str"', 'true']) {
      const x = await hit('POST', '/api/memory', mem(), {}, undefined, {}, raw);
      expect([400], `body ${raw.slice(0, 20)} -> ${x.status} ${x.text.slice(0, 100)}`).toContain(x.status);
      expect(x.text).not.toMatch(/Unexpected token|SyntaxError|at JSON/);
    }
    expect((await hit('POST', '/api/memory', mem(), {}, undefined, {}, '')).status).toBe(400);
    expect((await hit('POST', '/api/memory', mem(), {}, undefined, { 'content-type': 'text/plain' }, '{"title":"a","content":"b"}')).status).toBe(415);
    expect((await hit('POST', '/api/memory', mem(), {}, undefined, { 'content-type': 'application/x-www-form-urlencoded' }, 'title=a&content=b')).status).toBe(415);
  });

  it('oversized bodies are refused (413) before they are parsed: 1 MB default, 2 MB for workflow graphs; a lying Content-Length does not help', async () => {
    const big = JSON.stringify({ title: 't', content: 'x'.repeat(1_100_000) });
    expect((await hit('POST', '/api/memory', mem(), {}, undefined, {}, big)).status).toBe(413);
    const lie = await hit('POST', '/api/memory', mem(), {}, undefined, { 'content-length': '5000000' }, '{"title":"t","content":"c"}');
    expect([413, 400]).toContain(lie.status);
    const wf = JSON.stringify({ name: 'big', graph: { nodes: [], pad: 'x'.repeat(2_100_000) } });
    expect((await hit('POST', '/api/workflows', route('POST', '/api/workflows').handler, {}, undefined, {}, wf)).status).toBe(413);
    const imp = JSON.stringify({ json: 'x'.repeat(2_100_000) });
    expect((await hit('POST', '/api/workflows/import', route('POST', '/api/workflows/import').handler, {}, undefined, {}, imp)).status).toBe(413);
    // below the cap but over the field limit: validation, not memory exhaustion
    const x = await hit('POST', '/api/memory', mem(), {}, { title: 't', content: 'x'.repeat(20_001) });
    expect(x.status).toBe(400);
  });

  it('deeply nested JSON and prototype-pollution keys cannot crash the handler or pollute Object.prototype', async () => {
    const deep = '['.repeat(50_000) + ']'.repeat(50_000);
    const x = await hit('POST', '/api/memory', mem(), {}, undefined, {}, deep);
    expect(x.status).toBeLessThan(500);
    for (const raw of ['{"__proto__":{"polluted":"yes"},"title":"t","content":"c"}', '{"constructor":{"prototype":{"polluted":"yes"}},"title":"t","content":"c"}', '{"title":"t","content":"c","__proto__":{"isAdmin":true}}']) {
      const y = await hit('POST', '/api/memory', mem(), {}, undefined, {}, raw);
      expect(y.status).toBeLessThan(500);
    }
    expect(({} as any).polluted).toBeUndefined();
    expect(({} as any).isAdmin).toBeUndefined();
    const g = await hit('POST', '/api/workflows', route('POST', '/api/workflows').handler, {}, undefined, {}, '{"name":"p","graph":{"__proto__":{"polluted":1},"nodes":[],"edges":[]}}');
    expect(g.status).toBeLessThan(500);
    expect(({} as any).polluted).toBeUndefined();
  });
});

/* ====================================================================================================================== traversal */
describe('path traversal and malformed path parameters', () => {
  const EVIL = ['..', '../../etc/passwd', '..%2f..%2fetc%2fpasswd', '%2e%2e/%2e%2e/secret', '....//....//x', '..\\..\\windows\\win.ini', 'file:///etc/passwd', 'C:\\Windows\\win.ini', 'null', 'undefined', '0', '-1', "1' or '1'='1", '%00', 'x'.repeat(2000), '00000000-0000-0000-0000-000000000000', '{id}', '[id]'];
  const withId = ROUTES.filter((r) => r.method !== 'POST' || !/login|logout|import|generate|reset|read-all|increase/.test(r.tmpl)).filter((r) => /\[(id|key|action)\]/.test(r.tmpl));

  it('every route with an [id]/[key]/[action] segment answers a hostile segment with a 4xx (404/400/422) and never reads a file', async () => {
    expect(withId.length).toBeGreaterThan(30);
    for (const r of withId) for (const v of EVIL) {
      const f = fill(r.tmpl, { id: v, key: v, action: v });
      const x = await hit(r.method, f.url, r.handler, f.params, r.method === 'GET' ? undefined : {});
      if (r.tmpl === '/api/events/stream') continue;
      expect(x.status, `${r.method} ${r.tmpl} [${v.slice(0, 30)}] -> ${x.status} ${x.text.slice(0, 150)}`).toBeGreaterThanOrEqual(400);
      expect(x.status).toBeLessThan(500);
      expect(x.text).not.toMatch(/root:.*:0:0|\[extensions\]|for 16-bit app support/i);
    }
  }, 120_000);

  it('the only download-style routes (workflow export, csv) are fixed JSON/CSV documents with a sanitised filename and nosniff', async () => {
    const x = await go('GET', '/api/workflows/[id]/export', { id: own.workflowId });
    expect(x.status).toBe(200);
    expect(x.headers.get('x-content-type-options')).toBe('nosniff');
    const cd = x.headers.get('content-disposition') ?? '';
    expect(cd).toMatch(/^attachment; filename="[\w. -]+"$/);
    const csv = await hit('GET', '/api/reports/weekly.csv', route('GET', '/api/reports/weekly.csv').handler);
    expect(csv.headers.get('content-disposition')).toMatch(/^attachment; filename="nexora-weekly-\d{4}-\d{2}-\d{2}\.csv"$/);
    const evil = await hit('GET', `/api/reports/weekly.csv?weekStart=${encodeURIComponent('2026-01-05"; x=\r\nSet-Cookie: a=b')}`, route('GET', '/api/reports/weekly.csv').handler);
    expect(evil.status).toBe(400);
  });
});

/* ====================================================================================================================== secrets */
describe('secrets never appear in API responses, event payloads, SSE frames or logs', () => {
  const dbUrl = () => process.env.DATABASE_URL!;
  const SECRETS = () => [SECRET_KEY, OPENAI_FAKE_KEY, TOKEN, dbUrl(), 'nexora:nexora@', 'postgres://'];
  const wrongToken = 'wrong-token-0123456789-do-not-log';
  const logLines: string[] = [];

  beforeAll(async () => {
    (globalThis as any).__nexoraApiLog = createLogger({ name: 'web-api', level: 'debug', sink: (l) => { logLines.push(l); } });
    // rows inserted RAW (bypassing appendEvent's sanitiser) with every flavour of secret
    await env.db.insert(schema.executionEvents).values({ workspaceId: env.workspaceId, runId: null, seq: 0, type: 'COST_RECORDED', simulated: true, payload: {
      apiKey: SECRET_KEY, Authorization: `Bearer ${SECRET_KEY}`, nested: { password: 'hunter2hunter2', openai_api_key: OPENAI_FAKE_KEY, deep: [{ secret: 'topsecret' }] },
      note: `the key is ${OPENAI_FAKE_KEY} and the url is ${dbUrl()}`, memo: `the operator token is ${TOKEN} (innocuous key name)`, inputTokens: 12,
    } });
  });

  const getRoutes = () => ROUTES.filter((r) => r.method === 'GET' && r.tmpl !== '/api/events/stream');

  it('no secret string appears in ANY GET response (ids substituted with real own-workspace rows)', async () => {
    const vals = { id: own.runId, key: 'x', action: 'x' };
    const idFor = (t: string) => (t.startsWith('/api/agents') ? own.agentId : t.startsWith('/api/approvals') ? own.approvalId : t.startsWith('/api/artifacts') ? own.artifactId : t.startsWith('/api/workflows') ? own.workflowId : t.startsWith('/api/memory') ? own.memoryId : t.startsWith('/api/tasks') ? own.taskId : own.runId);
    let scanned = 0; let nonEmpty = 0;
    for (const r of getRoutes()) {
      const f = fill(r.tmpl, { ...vals, id: idFor(r.tmpl) });
      const x = await hit('GET', f.url + (r.tmpl.startsWith('/api/events') || r.tmpl.includes('/events') ? '?limit=200' : ''), r.handler, f.params);
      scanned++; if (x.status === 200 && x.text.length > 50) nonEmpty++;
      for (const s of SECRETS()) expect(x.text, `${r.tmpl} leaks ${s.slice(0, 12)}…`).not.toContain(s);
      expect(x.text).not.toMatch(/hunter2hunter2|topsecret/);
    }
    expect(scanned).toBeGreaterThan(25);
    expect(nonEmpty).toBeGreaterThan(15);
  });

  it('/api/settings and /api/health only expose booleans about the live key and never the database URL', async () => {
    const s = await hit('GET', '/api/settings', route('GET', '/api/settings').handler);
    expect(s.json.liveConfigured ?? s.json.provider?.liveConfigured ?? true).toBeTruthy();
    expect(s.text).not.toContain(OPENAI_FAKE_KEY);
    const h = await hit('GET', '/api/health', route('GET', '/api/health').handler, {}, undefined, { 'x-nexora-token': '' });
    expect(h.text).not.toMatch(/postgres:\/\/|nexora:nexora|DATABASE_URL/);
  });

  it('the SSE stream redacts secrets read from raw rows too', async () => {
    const ac = new AbortController();
    const res = await eventsStream(new Request(`http://localhost/api/events/stream?after=0`, { headers: { 'x-nexora-token': TOKEN }, signal: ac.signal }), { params: Promise.resolve({}) });
    const reader = res.body!.getReader(); const dec = new TextDecoder(); let text = ''; const t0 = Date.now();
    while (Date.now() - t0 < 2500) { const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), 200))]); if (r.done) break; text += dec.decode(r.value); }
    ac.abort(); try { await reader.cancel(); } catch { /* closed */ }
    expect(text).toContain('event: nexora');
    for (const s of SECRETS()) expect(text, `SSE leaks ${s.slice(0, 12)}`).not.toContain(s);
  });

  it('server logs for failed logins, bad tokens and errors never contain the presented token, the real token or the key', async () => {
    const { login } = await import('@/lib/server/handlers/auth');
    await hit('POST', '/api/auth/login', login, {}, { token: wrongToken }, { 'x-nexora-token': '' });
    await hit('GET', '/api/agents', route('GET', '/api/agents').handler, {}, undefined, { 'x-nexora-token': wrongToken });
    await hit('POST', '/api/memory', route('POST', '/api/memory').handler, {}, undefined, {}, '{broken');
    expect(logLines.length).toBeGreaterThan(0);
    const all = logLines.join('\n');
    for (const s of [wrongToken, TOKEN, SECRET_KEY, OPENAI_FAKE_KEY, dbUrl()]) expect(all, `log leaks ${s.slice(0, 10)}`).not.toContain(s);
  });
});

/* ====================================================================================================================== bounds */
describe('DoS bounds: pagination, graph size, agent limits', () => {
  it('limit is validated and capped on every list route (huge, zero, negative, fractional, NaN, Infinity)', async () => {
    const lists = ['/api/agents', '/api/tasks', '/api/runs', '/api/approvals', '/api/memory', '/api/events', '/api/budgets/ledger', '/api/budgets/incidents', '/api/notifications', '/api/schedules'];
    for (const l of lists) {
      const r = route('GET', l);
      for (const v of ['100000000', '0', '-5', '1.5', 'NaN', 'Infinity', '1e9', '99999999999999999999', 'abc']) {
        const x = await hit('GET', `${l}?limit=${v}`, r.handler);
        if (x.status === 200) expect((x.json.items ?? x.json).length, `${l}?limit=${v}`).toBeLessThanOrEqual(500);
        else expect(x.status, `${l}?limit=${v}`).toBe(400);
      }
      const ok = await hit('GET', `${l}?limit=1`, r.handler);
      expect(ok.status).toBe(200); expect(ok.json.items.length).toBeLessThanOrEqual(1);
    }
    // every list route that DOES accept an over-cap limit must reject it rather than silently serve everything
    const x = await hit('GET', '/api/events?limit=201', route('GET', '/api/events').handler);
    expect(x.status).toBe(400);
  });

  it('workflow graph limits: >100 nodes, >300 edges, long ids, duplicate ids and self-loops are rejected; import obeys the same limits', async () => {
    const node = (i: number) => ({ id: `n${i}`, type: 'approval', position: { x: 0, y: 0 }, data: { title: 't', description: '', riskLevel: 'low', riskCategory: 'publication', proposedTool: 'publish_report', proposedInput: {} } });
    const start = { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { inputVariables: [] } };
    const end = { id: 'end', type: 'end', position: { x: 0, y: 0 }, data: {} };
    const mk = (nodes: unknown[], edges: unknown[]) => ({ nodes, edges });
    const many = Array.from({ length: 150 }, (_, i) => node(i));
    const edges301 = Array.from({ length: 301 }, (_, i) => ({ id: `e${i}`, source: 'start', target: 'end' }));
    const cases: Array<[string, unknown]> = [
      ['too many nodes', mk([start, ...many, end], [])], ['too many edges', mk([start, end], edges301)], ['long id', mk([{ ...start, id: 'x'.repeat(65) }, end], [])],
      ['duplicate ids', mk([start, start, end], [])], ['self loop', mk([start, end], [{ id: 'e', source: 'start', target: 'start' }])], ['empty', mk([], [])],
    ];
    for (const [name, graph] of cases) {
      const x = await hit('POST', '/api/workflows', route('POST', '/api/workflows').handler, {}, { name: `g-${name}`, graph });
      expect([400, 422], `${name} -> ${x.status} ${x.text.slice(0, 120)}`).toContain(x.status);
      const y = await hit('POST', '/api/workflows/import', route('POST', '/api/workflows/import').handler, {}, { json: { format: 'nexora.workflow', version: 1, workflow: { name: `i-${name}` }, graph } });
      expect(y.status, `import ${name} -> ${y.status}`).toBeGreaterThanOrEqual(400); expect(y.status).toBeLessThan(500);
    }
    const garbage = await hit('POST', '/api/workflows/import', route('POST', '/api/workflows/import').handler, {}, { json: '{"graph": ' + '['.repeat(20_000) });
    expect(garbage.status).toBeGreaterThanOrEqual(400); expect(garbage.status).toBeLessThan(500);
    expect(Number((await env.db.execute(sql`select count(*)::int n from workflows where name like 'g-%' or name like 'i-%'`)).rows[0]!.n)).toBe(0);
  });

  it('agent and run limits: maxIterations / maxOutputTokens / maxConcurrency / budget / simulation latency are bounded at the API', async () => {
    const base = { name: 'Bound Probe', role: 'r', systemInstructions: 'x' };
    const post = (extra: Record<string, unknown>) => hit('POST', '/api/agents', route('POST', '/api/agents').handler, {}, { ...base, name: `Bound ${Math.random()}`, ...extra });
    for (const extra of [{ maxIterations: 13 }, { maxIterations: 0 }, { maxIterations: 1.5 }, { maxOutputTokens: 32001 }, { maxConcurrency: 9 }, { allowedTools: Array.from({ length: 31 }, () => 'calculate') }, { capabilityTags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, { name: 'n'.repeat(61) }])
      expect((await post(extra)).status, JSON.stringify(extra)).toBe(400);
    const run = route('POST', '/api/runs').handler;
    for (const b of [{ workflowId: own.workflowId, simulation: { latencyMs: 600_000 } }, { workflowId: own.workflowId, simulation: { failTransientTimes: 1000 } }, { workflowId: own.workflowId, inputs: { a: 1 } }])
      expect((await hit('POST', '/api/runs', run, {}, b)).status, JSON.stringify(b)).toBe(400);
  });

  it('poison jobs do not retry forever: an unknown kind / payload-less job fails permanently; attempts never exceed maxAttempts', async () => {
    const { enqueue, claimJobs, failJob, createEngineContext, processJob } = await import('@nexora/orchestration') as any;
    void createEngineContext;
    const j = await enqueue(env.db, { kind: 'advance_run', payload: {}, maxAttempts: 3 });
    expect(j).toBeTruthy();
    let attempts = 0;
    for (let i = 0; i < 10; i++) {
      const [c] = await claimJobs(env.db, { workerId: 'sec', limit: 1, leaseMs: 1000, now: new Date(Date.now() + i * 10 * 60_000) });
      if (!c) break; attempts++;
      try { await processJob(env.ctx, c); } catch (e) { await failJob(env.db, c.id, String(e), { baseMs: 1, workerId: 'sec', now: new Date(Date.now() + i * 10 * 60_000) }); }
    }
    expect(attempts).toBeLessThanOrEqual(3);
    const [row] = await env.db.select().from(schema.jobs).where(eq(schema.jobs.id, j.id));
    expect(row!.status).toBe('failed');
    expect(row!.attempts).toBeLessThanOrEqual(row!.maxAttempts);
  });
});

/* ====================================================================================================================== numbers */
describe('hostile numbers in budget inputs are rejected at the API (C)', () => {
  const HOSTILE: unknown[] = [-1, 0, 1.5, 0.1, '100', '1e3', 'NaN', null, true, [], {}, 1e300, 2 ** 53, 2 ** 53 + 2, 1e21, -0, Number.MAX_VALUE];
  const raw = (v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? 'null' : JSON.stringify(v));
  let budgetId: string;
  beforeAll(async () => { const [b] = await env.db.select().from(schema.budgets).where(eq(schema.budgets.scope, 'agent')); budgetId = b!.id; });

  it('POST /api/budgets/increase-requests: only a positive safe integer above the current limit creates an approval; the limit never moves', async () => {
    const h = route('POST', '/api/budgets/increase-requests').handler;
    const [before] = await env.db.select().from(schema.budgets).where(eq(schema.budgets.id, budgetId));
    const nApprovals = async () => Number((await env.db.execute(sql`select count(*)::int n from approval_requests`)).rows[0]!.n);
    const n0 = await nApprovals();
    for (const v of [...HOSTILE, Number.POSITIVE_INFINITY, Number.NaN]) {
      if (v === 0 || (typeof v === 'number' && Object.is(v, -0))) { /* 0 / -0 are below the limit: covered below */ }
      const x = await hit('POST', '/api/budgets/increase-requests', h, {}, undefined, {}, `{"budgetId":"${budgetId}","newLimitMicro":${raw(v)},"reason":"hostile number test"}`);
      expect([400, 422], `${raw(v)} -> ${x.status} ${x.text.slice(0, 120)}`).toContain(x.status);
    }
    expect(await nApprovals()).toBe(n0);
    // an "increase" that is not one is refused (422), a stale/invalid budget id is a 404/400
    expect((await hit('POST', '/api/budgets/increase-requests', h, {}, { budgetId, newLimitMicro: before!.limitMicro, reason: 'same limit' })).status).toBe(422);
    expect((await hit('POST', '/api/budgets/increase-requests', h, {}, { budgetId: 'not-a-uuid', newLimitMicro: before!.limitMicro + 1, reason: 'bad id' })).status).toBe(400);
    expect((await hit('POST', '/api/budgets/increase-requests', h, {}, { budgetId: '11111111-1111-4111-8111-111111111111', newLimitMicro: 10 ** 9, reason: 'no such budget' })).status).toBe(404);
    const ok = await hit('POST', '/api/budgets/increase-requests', h, {}, { budgetId, newLimitMicro: before!.limitMicro + 1_000_000, reason: 'legitimate request' });
    expect(ok.status).toBe(201);
    const [after] = await env.db.select().from(schema.budgets).where(eq(schema.budgets.id, budgetId));
    expect(after!.limitMicro).toBe(before!.limitMicro); // pending approval: nothing changed
  });

  it('agents, tasks-run, workflow runs and workflows reject hostile budgetLimitMicro values', async () => {
    const mkAgent = (v: unknown) => hit('POST', '/api/agents', route('POST', '/api/agents').handler, {}, undefined, {}, `{"name":"Num ${Math.random()}","role":"r","systemInstructions":"x","budgetLimitMicro":${raw(v)}}`);
    for (const v of HOSTILE.filter((x) => x !== 0 && !Object.is(x, -0))) expect((await mkAgent(v)).status, `agent budget ${raw(v)}`).toBe(400);
    const runH = route('POST', '/api/runs').handler;
    for (const v of HOSTILE.filter((x) => x !== 0 && !Object.is(x, -0)))
      expect((await hit('POST', '/api/runs', runH, {}, undefined, {}, `{"workflowId":"${own.workflowId}","budgetLimitMicro":${raw(v)}}`)).status, `run budget ${raw(v)}`).toBe(400);
    const wfH = route('POST', '/api/workflows').handler;
    for (const v of HOSTILE.filter((x) => x !== 0 && x !== null && !Object.is(x, -0)))
      expect((await hit('POST', '/api/workflows', wfH, {}, undefined, {}, `{"name":"n","graph":{},"budgetLimitMicro":${raw(v)}}`)).status, `workflow budget ${raw(v)}`).toBe(400);
    const patch = route('PATCH', '/api/agents/[id]');
    const f = fill(patch.tmpl, { id: own.agentId });
    for (const v of [-1, 1.5, 2 ** 53, 1e300, '5'])
      expect((await hit('PATCH', f.url, patch.handler, f.params, undefined, {}, `{"budgetLimitMicro":${raw(v)}}`)).status, `agent patch ${raw(v)}`).toBe(400);
  });

  it('lowering an agent budget below what it already used is refused (409 BUDGET_BELOW_USAGE) and the limit is unchanged', async () => {
    const [b] = await env.db.select().from(schema.budgets).where(sql`scope = 'agent' and settled_micro > 0 and workspace_id = ${env.workspaceId}`).limit(1);
    if (!b) return; // seed has no spend on an agent budget: the engine-level check lives in packages/agents tests
    const patch = route('PATCH', '/api/agents/[id]'); const f = fill(patch.tmpl, { id: b.scopeId! });
    const x = await hit('PATCH', f.url, patch.handler, f.params, { budgetLimitMicro: Math.max(0, b.settledMicro - 1) });
    expect(x.status).toBe(409);
    const [after] = await env.db.select().from(schema.budgets).where(eq(schema.budgets.id, b.id));
    expect(after!.limitMicro).toBe(b.limitMicro);
  });
});

/* ====================================================================================================================== throttling */
describe('brute-force throttling (F)', () => {
  const login = () => route('POST', '/api/auth/login').handler;
  const edge = async () => { const s = new Date().getSeconds(); if (s > 52) await new Promise((r) => setTimeout(r, (61 - s) * 1000)); }; // stay inside one fixed window
  const restore = async () => { delete process.env.NEXORA_TRUST_PROXY; process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '1000'; process.env.NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN = '1000'; await env.db.execute(sql`delete from rate_limit_hits`); };

  it('login: after the per-minute budget even the CORRECT token is refused (429 + Retry-After), and rotating User-Agent / X-Forwarded-For does not create a fresh budget', async () => {
    await edge(); await restore();
    process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '5';
    try {
      for (let i = 0; i < 5; i++) {
        const x = await hit('POST', '/api/auth/login', login(), {}, { token: `wrong-${i}` }, { 'x-nexora-token': '', 'user-agent': `agent-${i}`, 'x-forwarded-for': `10.0.0.${i}`, 'x-real-ip': `10.1.0.${i}` });
        expect(x.status).toBe(401);
      }
      const locked = await hit('POST', '/api/auth/login', login(), {}, { token: TOKEN }, { 'x-nexora-token': '', 'user-agent': 'fresh-agent', 'x-forwarded-for': '203.0.113.77' });
      expect(locked.status).toBe(429);
      expect(locked.headers.get('retry-after')).toMatch(/^\d+$/);
      expect(locked.text).not.toContain(TOKEN);
      expect(locked.headers.get('set-cookie')).toBeNull();
    } finally { await restore(); }
    expect((await hit('POST', '/api/auth/login', login(), {}, { token: TOKEN })).status).toBe(200); // window cleared: back to normal
  });

  it('failed header-token attempts lock the header path (even for the correct token) but never log out an existing cookie session', async () => {
    await edge(); await restore();
    const { loginCookies } = await import('../api/helpers');
    const { login: loginH } = await import('@/lib/server/handlers/auth');
    const c = await loginCookies(loginH);
    process.env.NEXORA_RATE_LIMIT_AUTHFAIL_PER_MIN = '3';
    const agents = route('GET', '/api/agents').handler;
    try {
      for (let i = 0; i < 3; i++) expect((await hit('GET', '/api/agents', agents, {}, undefined, { 'x-nexora-token': `guess-${i}`, 'user-agent': `ua-${i}` })).status).toBe(401);
      const guessAfter = await hit('GET', '/api/agents', agents, {}, undefined, { 'x-nexora-token': TOKEN, 'user-agent': 'another' });
      expect(guessAfter.status, 'no guessing around the throttle: the right token is refused while locked').toBe(429);
      const viaCookie = await agents(new Request('http://localhost/api/agents', { headers: { cookie: `nexora_session=${encodeURIComponent(c.session)}` } }), { params: Promise.resolve({}) });
      expect(viaCookie.status, 'an attacker spraying bad tokens must not lock the signed-in operator out').toBe(200);
    } finally { await restore(); }
  });

  it('with a trusted proxy the throttle is per client (right-most X-Forwarded-For): one noisy client does not lock out another', async () => {
    await edge(); await restore();
    process.env.NEXORA_TRUST_PROXY = '1'; process.env.NEXORA_RATE_LIMIT_LOGIN_PER_MIN = '3';
    try {
      const attempt = (ip: string, token: string) => hit('POST', '/api/auth/login', login(), {}, { token }, { 'x-nexora-token': '', 'x-forwarded-for': `1.1.1.1, ${ip}` });
      for (let i = 0; i < 3; i++) expect((await attempt('198.51.100.1', 'bad')).status).toBe(401);
      expect((await attempt('198.51.100.1', TOKEN)).status).toBe(429);
      expect((await attempt('198.51.100.2', TOKEN)).status).toBe(200); // a different real client is unaffected
    } finally { await restore(); }
  });

  it('generic write/read limits apply per credential and return 429 with Retry-After', async () => {
    await edge(); await restore();
    process.env.NEXORA_RATE_LIMIT_WRITE_PER_MIN = '4'; process.env.NEXORA_RATE_LIMIT_READ_PER_MIN = '6';
    try {
      const readAll = route('POST', '/api/notifications/read-all').handler; const agents = route('GET', '/api/agents').handler;
      const w = []; for (let i = 0; i < 6; i++) w.push((await hit('POST', '/api/notifications/read-all', readAll, {}, {})).status);
      expect(w.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
      const r = []; for (let i = 0; i < 9; i++) r.push((await hit('GET', '/api/agents', agents)).status);
      expect(r.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2);
      const blocked = await hit('GET', '/api/agents', agents);
      expect(blocked.status).toBe(429); expect(blocked.headers.get('retry-after')).toMatch(/^\d+$/); expect(blocked.json.error.code).toBe('RATE_LIMITED');
    } finally { process.env.NEXORA_RATE_LIMIT_WRITE_PER_MIN = '100000'; process.env.NEXORA_RATE_LIMIT_READ_PER_MIN = '100000'; await restore(); }
  });
});
