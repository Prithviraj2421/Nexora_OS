import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { schema } from '@nexora/database';
import { startScenario } from '@/lib/server/handlers/demo';
import { decideApprovalRoute, listApprovals } from '@/lib/server/handlers/approvals';
import { eventsStream } from '@/lib/server/handlers/events';
import { weeklyReport, weeklyCsv, weeklyPrint, mondayOf } from '@/lib/server/handlers/reports';
import { getSettings, patchSettings } from '@/lib/server/handlers/settings';
import { listAgents, getAgent, agentAction } from '@/lib/server/handlers/agents';
import { overview } from '@/lib/server/handlers/overview';
import { listTasks } from '@/lib/server/handlers/tasks';
import { listWorkflowsRoute, getWorkflowRoute, postWorkflow, workflowAction } from '@/lib/server/handlers/workflows';
import { listSchedulesRoute, postSchedule } from '@/lib/server/handlers/schedules';
import { listTemplatesRoute, installTemplateRoute } from '@/lib/server/handlers/templates';
import { listNotifications } from '@/lib/server/handlers/notifications';
import { getBudgets, getLedger } from '@/lib/server/handlers/budgets';
import { getMemoryGraph } from '@/lib/server/handlers/memory';
import { health } from '@/lib/server/handlers/health';
import { setupApi, call, SECRET_KEY, TOKEN, type ApiEnv } from './helpers';

let env: ApiEnv;
beforeAll(async () => { env = await setupApi(); });
afterAll(async () => { await env?.cleanup(); });

const startRun = async (key: string) => (await call(startScenario, '/x', { method: 'POST', params: { key }, body: {} })).body.run.id as string;

/* ------------------------------------------------------------------ SSE */
async function readSse(url: string, until: (text: string) => boolean, headers: Record<string, string> = {}, maxMs = 8000): Promise<{ text: string; status: number; contentType: string | null }> {
  const ac = new AbortController();
  const res = await eventsStream(new Request(`http://localhost${url}`, { headers: { 'x-nexora-token': TOKEN, ...headers }, signal: ac.signal }), { params: Promise.resolve({}) });
  const reader = res.body!.getReader(); const dec = new TextDecoder(); let text = '';
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < maxMs && !until(text)) {
      const r = await Promise.race([reader.read(), new Promise<{ done: true; value?: undefined }>((ok) => setTimeout(() => ok({ done: true }), 400))]);
      if (r.value) text += dec.decode(r.value);
      if (r.done && !until(text)) continue;
    }
  } finally { ac.abort(); try { await reader.cancel(); } catch { /* closed */ } }
  return { text, status: res.status, contentType: res.headers.get('content-type') };
}

describe('SSE /api/events/stream', () => {
  it('requires authentication', async () => {
    const res = await eventsStream(new Request('http://localhost/api/events/stream'), { params: Promise.resolve({}) });
    expect(res.status).toBe(401);
  });

  it('emits backlog after a cursor, with ids and `event: nexora`, redacting secret-looking payload values', async () => {
    const [{ m }] = (await env.db.execute(sql`select coalesce(max(global_seq),0)::bigint as m from execution_events`)).rows as Array<{ m: number }>;
    const cursor = Number(m);
    const [ev] = await env.db.insert(schema.executionEvents).values({
      workspaceId: env.workspaceId, runId: null, seq: 0, type: 'TASK_CREATED', simulated: true,
      payload: { note: 'visible text', apiKey: SECRET_KEY, header: 'Bearer abcdefghijklmnopqrstuvwx', nested: { password: 'hunter2hunter2', url: 'postgres://user:pw@host/db' } },
    }).returning();
    const out = await readSse(`/api/events/stream?after=${cursor}`, (t) => t.includes('event: nexora') && t.includes('\n\n', t.indexOf('event: nexora')));
    expect(out.status).toBe(200);
    expect(out.contentType).toMatch(/text\/event-stream/);
    expect(out.text).toContain(`id: ${ev!.globalSeq}`);
    expect(out.text).toContain('event: nexora');
    expect(out.text).toContain('visible text');
    for (const secret of [SECRET_KEY, 'abcdefghijklmnopqrstuvwx', 'hunter2hunter2', 'user:pw@host']) expect(out.text).not.toContain(secret);
    expect(out.text).toMatch(/redacted/i);
  });

  it('honours Last-Event-ID and only returns later events; delivers live events appended while connected', async () => {
    const [{ m }] = (await env.db.execute(sql`select coalesce(max(global_seq),0)::bigint as m from execution_events`)).rows as Array<{ m: number }>;
    const last = Number(m);
    const ac = new AbortController();
    const res = await eventsStream(new Request('http://localhost/api/events/stream', { headers: { 'x-nexora-token': TOKEN, 'last-event-id': String(last - 1) }, signal: ac.signal }), { params: Promise.resolve({}) });
    const reader = res.body!.getReader(); const dec = new TextDecoder(); let text = '';
    const pump = async (cond: () => boolean) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < 8000) { const r = await Promise.race([reader.read(), new Promise<{ value?: undefined }>((ok) => setTimeout(() => ok({}), 300))]); if (r.value) text += dec.decode(r.value); } };
    await pump(() => text.includes(`id: ${last}\n`));
    expect(text).toContain(`id: ${last}\n`);
    expect(text).not.toContain(`id: ${last - 1}\n`);
    const [live] = await env.db.insert(schema.executionEvents).values({ workspaceId: env.workspaceId, runId: null, seq: 0, type: 'TASK_CREATED', simulated: true, payload: { live: true } }).returning();
    await pump(() => text.includes(`id: ${live!.globalSeq}\n`));
    expect(text).toContain(`id: ${live!.globalSeq}\n`);
    ac.abort(); await reader.cancel().catch(() => undefined);
  });

  it('rejects a malformed cursor with 400', async () => {
    const res = await eventsStream(new Request('http://localhost/api/events/stream?after=abc', { headers: { 'x-nexora-token': TOKEN } }), { params: Promise.resolve({}) });
    expect(res.status).toBe(400);
  });
});

/* ------------------------------------------------------------------ reports */
describe('weekly report equals values computed by hand from stored rows', () => {
  it('computes only from stored records', async () => {
    const a = await startRun('content-publishing');
    await env.drain();
    const [ap] = (await call(listApprovals, '/x', { query: { status: 'pending', runId: a } })).body.items;
    await call(decideApprovalRoute, '/x', { params: { id: ap.id }, body: { decision: 'approve', actionHash: ap.actionHash } });
    await env.drain();
    await startRun('budget-breach');
    await startRun('market-intelligence');
    await env.drain();

    const start = mondayOf(new Date());
    const end = new Date(start.getTime() + 7 * 86_400_000);
    const inWin = (d: Date | null | undefined) => !!d && d >= start && d < end;
    const weekStart = start.toISOString().slice(0, 10);
    const rep = (await call(weeklyReport, '/api/reports/weekly', { query: { weekStart } })).body;

    // runs
    const runs = await env.db.select().from(schema.workflowRuns);
    const fin = (r: (typeof runs)[number]) => r.finishedAt ?? r.updatedAt;
    expect(rep.runs.created).toBe(runs.filter((r) => inWin(r.createdAt)).length);
    expect(rep.runs.completed).toBe(runs.filter((r) => r.status === 'completed' && inWin(fin(r))).length);
    expect(rep.runs.completed).toBeGreaterThanOrEqual(2);
    expect(rep.runs.simulated).toBe(runs.filter((r) => r.simulated && inWin(r.createdAt)).length);
    expect(rep.runs.live).toBe(0);
    expect(rep.mode).toBe('simulated');

    // cost: settle rows, each reservation counted once (lowest budget id)
    const ledger = (await env.db.select().from(schema.budgetLedgerEntries)).filter((l) => l.kind === 'settle' && l.reservationId && inWin(l.createdAt));
    const byRes = new Map<string, (typeof ledger)[number]>();
    for (const l of ledger) { const cur = byRes.get(l.reservationId!); if (!cur || l.budgetId < cur.budgetId) byRes.set(l.reservationId!, l); }
    const unique = [...byRes.values()];
    const expectedTotal = unique.reduce((s, l) => s + l.deltaSettledMicro, 0);
    expect(expectedTotal).toBeGreaterThan(0);
    expect(rep.cost.totalMicro).toBe(expectedTotal);
    expect(rep.cost.simulatedMicro).toBe(expectedTotal);
    expect(rep.cost.liveMicro).toBe(0);
    const perAgent = new Map<string, number>();
    for (const l of unique) perAgent.set(l.agentId ?? 'none', (perAgent.get(l.agentId ?? 'none') ?? 0) + l.deltaSettledMicro);
    for (const row of rep.cost.perAgent) expect(row.costMicro).toBe(perAgent.get(row.agentId ?? 'none'));
    expect(rep.cost.perAgent.length).toBe(perAgent.size);
    expect(rep.cost.perAgent.reduce((s: number, x: any) => s + x.costMicro, 0)).toBe(expectedTotal);

    // approvals
    const approvals = (await env.db.select().from(schema.approvalRequests)).filter((x) => inWin(x.decidedAt));
    const human = approvals.filter((x) => x.status !== 'expired' && x.decidedBy !== 'system');
    expect(rep.approvals.decided).toBe(human.length);
    expect(rep.approvals.approved).toBe(human.filter((x) => x.status === 'approved').length);
    const waits = human.map((x) => x.decidedAt!.getTime() - x.createdAt.getTime());
    expect(waits.length).toBeGreaterThan(0);
    expect(Math.abs(rep.approvals.averageWaitMs - Math.round(waits.reduce((s, x) => s + x, 0) / waits.length))).toBeLessThanOrEqual(1);
    expect(Math.abs(rep.approvals.maxWaitMs - Math.max(...waits))).toBeLessThanOrEqual(1);

    // budget incidents
    const inc = (await env.db.select().from(schema.budgetIncidents)).filter((i) => inWin(i.createdAt));
    expect(rep.budget.breaches).toBe(inc.filter((i) => i.kind === 'breach').length);
    expect(rep.budget.breaches).toBeGreaterThanOrEqual(1);
    expect(rep.budget.warnings).toBe(inc.filter((i) => i.kind !== 'breach').length);

    // average step duration over completed work steps
    const steps = (await env.db.select().from(schema.runSteps)).filter((s) => s.status === 'completed' && ['agent_task', 'tool_action', 'memory_action'].includes(s.nodeType) && s.startedAt && inWin(s.finishedAt));
    expect(rep.steps.measured).toBe(steps.length);
    const avg = Math.round(steps.reduce((s, x) => s + (x.finishedAt!.getTime() - x.startedAt!.getTime()), 0) / steps.length);
    expect(Math.abs(rep.steps.averageDurationMs - avg)).toBeLessThanOrEqual(1);

    // daily buckets add up
    expect(rep.daily).toHaveLength(7);
    expect(rep.daily.reduce((s: number, d: any) => s + d.costMicro, 0)).toBe(expectedTotal);

    // csv + printable carry the same numbers
    const csv = await call(weeklyCsv, '/api/reports/weekly.csv', { query: { weekStart } });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(csv.text).toContain(`cost,all,totalMicro,${expectedTotal},`);
    const print = await call(weeklyPrint, '/api/reports/weekly/print', { query: { weekStart } });
    expect(print.status).toBe(200);
    expect(print.body.sections.map((s: any) => s.id)).toEqual(expect.arrayContaining(['runs', 'cost', 'approvals', 'budget']));
    expect(print.body.labels.join(' ')).toMatch(/simulated/i);
  });

  it('an empty week yields zeros and nulls (nothing fabricated); a bad date is 400', async () => {
    const r = await call(weeklyReport, '/x', { query: { weekStart: '2001-01-01' } });
    expect(r.status).toBe(200);
    expect(r.body.runs.created).toBe(0);
    expect(r.body.cost.totalMicro).toBe(0);
    expect(r.body.cost.perCompletedTaskMicro).toBeNull();
    expect(r.body.steps.averageDurationMs).toBeNull();
    expect(r.body.approvals.averageWaitMs).toBeNull();
    expect(r.body.mode).toBe('none');
    expect((await call(weeklyReport, '/x', { query: { weekStart: 'yesterday' } })).status).toBe(400);
  });
});

/* ------------------------------------------------------------------ settings */
describe('settings never expose secrets', () => {
  it('the API key and access token appear in no response body, in any route, even when configured', async () => {
    process.env.OPENAI_API_KEY = SECRET_KEY;
    try {
      const bodies: string[] = [];
      const push = async (p: Promise<{ text: string; status: number }>) => { const r = await p; expect(r.status).toBeLessThan(500); bodies.push(r.text); };
      await push(call(getSettings, '/api/settings'));
      await push(call(overview, '/api/overview'));
      await push(call(health, '/api/health', { auth: 'none' }));
      await push(call(listAgents, '/api/agents'));
      await push(call(listTasks, '/api/tasks'));
      await push(call(listWorkflowsRoute, '/api/workflows'));
      await push(call(getBudgets, '/api/budgets'));
      await push(call(getLedger, '/api/budgets/ledger'));
      await push(call(listNotifications, '/api/notifications'));
      await push(call(patchSettings, '/api/settings', { method: 'PATCH', body: { providerMode: 'live' } }));
      await push(call(patchSettings, '/api/settings', { method: 'PATCH', body: { providerMode: 'simulation' } }));
      const s = (await call(getSettings, '/api/settings')).body;
      expect(s.liveConfigured).toBe(true);
      expect(s.liveVerified).toBe(false);
      expect(s.providerMode).toBe('simulation');
      for (const b of bodies) { expect(b).not.toContain(SECRET_KEY); expect(b).not.toContain('SECRETVALUE'); expect(b).not.toContain(TOKEN); }
      expect(JSON.stringify(s)).not.toMatch(/"api_?key"/i);
    } finally { delete process.env.OPENAI_API_KEY; }
  });

  it('switching to live without a configured key => 409, state unchanged, no silent fallback', async () => {
    delete process.env.OPENAI_API_KEY;
    const r = await call(patchSettings, '/api/settings', { method: 'PATCH', body: { providerMode: 'live' } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('LIVE_NOT_CONFIGURED');
    const s = (await call(getSettings, '/api/settings')).body;
    expect(s.providerMode).toBe('simulation');
    expect(s.liveConfigured).toBe(false);
    expect(s.liveVerified).toBe(false);
  });

  it('reports the default-token warning when no token is configured in development', async () => {
    const prev = process.env.NEXORA_ACCESS_TOKEN;
    delete process.env.NEXORA_ACCESS_TOKEN;
    try {
      const r = await call(getSettings, '/api/settings', { auth: 'none', headers: { 'x-nexora-token': 'change-me-demo-token' } });
      expect(r.status).toBe(200);
      expect(r.body.securityWarnings.some((w: any) => w.id === 'default-token')).toBe(true);
    } finally { process.env.NEXORA_ACCESS_TOKEN = prev; }
  });

  it('a policy patch is validated and audited via a notification', async () => {
    const before = (await call(getSettings, '/x')).body.policy;
    const bad = await call(patchSettings, '/x', { method: 'PATCH', body: { policy: { approvalTtlMinutes: -5 } } });
    expect(bad.status).toBe(400);
    const ok = await call(patchSettings, '/x', { method: 'PATCH', body: { policy: { approvalTtlMinutes: 90 } } });
    expect(ok.status).toBe(200);
    expect(ok.body.policy.approvalTtlMinutes).toBe(90);
    expect(ok.body.policy.requireApproval).toEqual(before.requireApproval);
    const n = await call(listNotifications, '/x');
    expect(n.body.items.some((i: any) => /policy/i.test(i.title))).toBe(true);
  });
});

/* ------------------------------------------------------------------ misc reads and writes */
describe('other routes', () => {
  it('agents, workflows, schedules, templates, memory graph respond with the documented shapes', async () => {
    const agents = await call(listAgents, '/api/agents');
    expect(agents.body.items.length).toBeGreaterThanOrEqual(5);
    const one = await call(getAgent, '/x', { params: { id: agents.body.items[0].id } });
    expect(one.status).toBe(200);
    const wfs = await call(listWorkflowsRoute, '/api/workflows');
    expect(wfs.body.items.length).toBeGreaterThan(0);
    const wf = await call(getWorkflowRoute, '/x', { params: { id: wfs.body.items[0].id } });
    expect(wf.body.graph.nodes.length).toBeGreaterThan(0);
    expect(wf.body.versions.length).toBeGreaterThan(0);
    const pf = await call(workflowAction, '/x', { params: { id: wfs.body.items[0].id, action: 'preflight' }, body: {} });
    expect(pf.status).toBe(200);
    expect(typeof pf.body.ok).toBe('boolean');
    const sch = await call(listSchedulesRoute, '/api/schedules');
    expect(sch.status).toBe(200);
    for (const s of sch.body.items) { expect(Array.isArray(s.upcoming)).toBe(true); }
    expect((await call(postSchedule, '/x', { body: { workflowId: wfs.body.items[0].id, name: 'bad cron', cron: 'not a cron', timezone: 'UTC', inputs: {} } })).status).toBe(400);
    const tpl = await call(listTemplatesRoute, '/api/templates');
    expect(tpl.body.items.length).toBeGreaterThan(0);
    const key = tpl.body.items[0].key;
    const clash = await call(installTemplateRoute, '/x', { method: 'POST', params: { key }, body: {} });
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('DUPLICATE_NAME');
    const atlas = agents.body.items.find((a: any) => a.name === 'Atlas');
    const arch = await call(agentAction, '/x', { params: { id: atlas.id, action: 'archive' }, body: {} });
    expect(arch.status).toBe(200);
    const first = await call(installTemplateRoute, '/x', { method: 'POST', params: { key }, body: {} });
    expect(first.status).toBe(201);
    const second = await call(installTemplateRoute, '/x', { method: 'POST', params: { key }, body: {} });
    expect(second.status).toBe(200);
    expect(second.body.created).toBe(false);
    expect((await call(installTemplateRoute, '/x', { method: 'POST', params: { key: 'nope' }, body: {} })).status).toBe(404);
    expect((await call(getMemoryGraph, '/api/memory/graph')).status).toBe(200);
  });

  it('workflow preflight refusal on run => 422 with the report', async () => {
    const g = { nodes: [{ id: 'start', type: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} }], edges: [] };
    const bad = await call(postWorkflow, '/x', { body: { name: 'broken', graph: g } });
    expect([400, 422]).toContain(bad.status);
  });

  it('a run whose preflight fails is refused with 422 PREFLIGHT_FAILED and the report; nothing is enqueued', async () => {
    const wf = (await call(listWorkflowsRoute, '/x')).body.items[0];
    const before = (await env.db.select().from(schema.workflowRuns)).length;
    const r = await call(workflowAction, '/x', { params: { id: wf.id, action: 'run' }, body: { budgetLimitMicro: 1 } });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('PREFLIGHT_FAILED');
    expect(r.body.error.details.report).toBeTruthy();
    expect((await env.db.select().from(schema.workflowRuns)).length).toBe(before);
  });

  it('reads of a missing agent => 404', async () => {
    expect((await call(getAgent, '/x', { params: { id: '00000000-0000-4000-8000-000000000000' } })).status).toBe(404);
  });
});
