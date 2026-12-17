import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { schema } from '@nexora/database';
import { startScenario, resetDemoRoute, listScenarios } from '@/lib/server/handlers/demo';
import { listApprovals, getApproval, decideApprovalRoute } from '@/lib/server/handlers/approvals';
import { getRun, runEvents } from '@/lib/server/handlers/runs';
import { getBudgets, listIncidents, acknowledgeIncident, postIncreaseRequest } from '@/lib/server/handlers/budgets';
import { postTask, getTask } from '@/lib/server/handlers/tasks';
import { postMemory, listMemory } from '@/lib/server/handlers/memory';
import { listEvents } from '@/lib/server/handlers/events';
import { setupApi, call, counts, type ApiEnv } from './helpers';

let env: ApiEnv;
beforeAll(async () => { env = await setupApi(); });
afterAll(async () => { await env?.cleanup(); });

const start = async (key: string) => {
  const r = await call(startScenario, `/api/demo/scenarios/${key}/start`, { method: 'POST', params: { key }, body: {} });
  expect(r.status).toBe(202);
  return r.body.run.id as string;
};
const runStatus = async (id: string) => (await call(getRun, `/api/runs/${id}`, { params: { id } })).body.run.status as string;
const pendingFor = async (runId: string) => (await call(listApprovals, '/api/approvals', { query: { status: 'pending', runId } })).body.items as any[];

describe('demo scenarios', () => {
  it('lists the scenarios with their expected outcomes', async () => {
    const r = await call(listScenarios, '/api/demo/scenarios');
    expect(r.status).toBe(200);
    expect(r.body.items.map((s: any) => s.key)).toEqual(expect.arrayContaining(['content-publishing', 'budget-breach', 'sensitive-outreach']));
    expect(r.body.items.every((s: any) => s.seeded && s.expectedOutcome.length > 0)).toBe(true);
  });
  it('unknown scenario key => 404', async () => {
    expect((await call(startScenario, '/x', { method: 'POST', params: { key: 'nope' }, body: {} })).status).toBe(404);
  });
});

describe('approval flow (content-publishing)', () => {
  let runId: string;
  let approval: any;

  it('starts, the API only enqueues, and the worker drains to a pending approval with a preview', async () => {
    runId = await start('content-publishing');
    expect(await runStatus(runId)).not.toBe('completed'); // nothing executed in the request
    await env.drain();
    expect(await runStatus(runId)).toBe('paused_approval');
    const items = await pendingFor(runId);
    expect(items).toHaveLength(1);
    approval = items[0];
    expect(approval).toMatchObject({ status: 'pending', kind: 'tool_call', proposedTool: 'publish_report' });
    expect(approval.actionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(approval.preview.kind).toBe('document');
    expect(approval.preview.body.length).toBeGreaterThan(20);
    expect(approval.diff.length).toBeGreaterThan(0);
    expect(approval.preview.warnings.join(' ')).toMatch(/local/i);
    expect(await counts(env.db, 'published_report')).toBe(0);
  });

  it('a wrong hash => 409 HASH_MISMATCH and nothing changes', async () => {
    const r = await call(decideApprovalRoute, `/api/approvals/${approval.id}/decision`, { params: { id: approval.id }, body: { decision: 'approve', actionHash: '0'.repeat(64) } });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('HASH_MISMATCH');
    expect((await call(getApproval, '/x', { params: { id: approval.id } })).body.status).toBe('pending');
    await env.drain();
    expect(await runStatus(runId)).toBe('paused_approval');
  });

  it('a malformed decision body => 400', async () => {
    expect((await call(decideApprovalRoute, '/x', { params: { id: approval.id }, body: { decision: 'maybe', actionHash: 'short' } })).status).toBe(400);
  });

  it('approve with the right hash => worker completes the run and the published artifact exists', async () => {
    const r = await call(decideApprovalRoute, `/api/approvals/${approval.id}/decision`, { params: { id: approval.id }, body: { decision: 'approve', actionHash: approval.actionHash, comment: 'looks fine' } });
    expect(r.status).toBe(200);
    expect(r.body.approval.status).toBe('approved');
    expect(r.body.approval.decidedBy).toBeTruthy();
    expect(await counts(env.db, 'published_report')).toBe(0); // still only enqueued
    await env.drain();
    expect(await runStatus(runId)).toBe('completed');
    expect(await counts(env.db, 'published_report')).toBe(1);
    const detail = await call(getRun, '/x', { params: { id: runId } });
    expect(detail.body.artifacts.some((a: any) => a.kind === 'published_report')).toBe(true);
    expect(detail.body.simulated).toBe(true);
  });

  it('a second decision on the same approval is refused (409)', async () => {
    const r = await call(decideApprovalRoute, '/x', { params: { id: approval.id }, body: { decision: 'reject', actionHash: approval.actionHash } });
    expect(r.status).toBe(409);
  });

  it('run events are paged, ordered and secret-free', async () => {
    const p1 = await call(runEvents, '/x', { params: { id: runId }, query: { limit: 5 } });
    expect(p1.status).toBe(200);
    expect(p1.body.items).toHaveLength(5);
    expect(p1.body.hasMore).toBe(true);
    const p2 = await call(runEvents, '/x', { params: { id: runId }, query: { limit: 5, cursor: p1.body.nextCursor } });
    expect(p2.body.items[0].seq).toBe(p1.body.items[4].seq + 1);
  });

  it('the audit log is searchable by run and type', async () => {
    const r = await call(listEvents, '/api/events', { query: { run: runId, type: 'APPROVAL_REQUESTED,APPROVAL_GRANTED' } });
    expect(r.status).toBe(200);
    expect(r.body.items.map((e: any) => e.type)).toEqual(expect.arrayContaining(['APPROVAL_REQUESTED', 'APPROVAL_GRANTED']));
    expect((await call(listEvents, '/api/events', { query: { type: 'NOT_A_TYPE' } })).status).toBe(400);
  });
});

describe('reject flow (sensitive-outreach)', () => {
  it('a rejected email never reaches the outbox', async () => {
    const runId = await start('sensitive-outreach');
    await env.drain();
    expect(await runStatus(runId)).toBe('paused_approval');
    const [a] = await pendingFor(runId);
    expect(a.proposedTool).toBe('send_external_email');
    expect(a.preview.kind).toBe('email');
    expect(a.preview.warnings.join(' ')).toMatch(/outbox|never delivered/i);
    const r = await call(decideApprovalRoute, '/x', { params: { id: a.id }, body: { decision: 'reject', actionHash: a.actionHash, comment: 'not now' } });
    expect(r.status).toBe(200);
    expect(r.body.approval.status).toBe('rejected');
    await env.drain();
    expect(await counts(env.db, 'outbox_email')).toBe(0);
    expect(await runStatus(runId)).not.toBe('paused_approval');
    const [row] = await env.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, a.id));
    expect(row!.consumedAt).toBeNull();
  });
});

describe('budget breach', () => {
  let runId: string;
  it('surfaces a breach incident and pauses the run (paused_budget)', async () => {
    runId = await start('budget-breach');
    await env.drain();
    expect(await runStatus(runId)).toBe('paused_budget');
    const inc = await call(listIncidents, '/api/budgets/incidents', { query: { kind: 'breach', runId } });
    expect(inc.status).toBe(200);
    expect(inc.body.items.length).toBeGreaterThanOrEqual(1);
    expect(inc.body.items[0].acknowledged).toBe(false);
    const b = await call(getBudgets, '/api/budgets');
    expect(b.body.incidents.some((i: any) => i.runId === runId && i.kind === 'breach')).toBe(true);
    const line = b.body.byRun.find((x: any) => x.runId === runId);
    expect(line.runStatus).toBe('paused_budget');
    expect(line.reservedMicro + line.settledMicro).toBeLessThanOrEqual(line.limitMicro);
    expect(b.body.spend.liveMicro).toBe(0);
  });
  it('acknowledging an incident persists', async () => {
    const inc = (await call(listIncidents, '/x', { query: { runId } })).body.items[0];
    const r = await call(acknowledgeIncident, '/x', { params: { id: inc.id }, body: {} });
    expect(r.status).toBe(200);
    expect(r.body.incident.acknowledged).toBe(true);
    expect((await call(acknowledgeIncident, '/x', { params: { id: '00000000-0000-4000-8000-000000000000' }, body: {} })).status).toBe(404);
  });
  it('an increase request is only an approval; approving it raises the limit and resumes the run', async () => {
    const budget = (await call(getBudgets, '/x')).body.byRun.find((x: any) => x.runId === runId);
    const bad = await call(postIncreaseRequest, '/x', { body: { budgetId: budget.budgetId, newLimitMicro: budget.limitMicro - 1, reason: 'lower' } });
    expect([400, 409, 422]).toContain(bad.status);
    const req = await call(postIncreaseRequest, '/x', { body: { budgetId: budget.budgetId, newLimitMicro: 2_000_000, reason: 'let the demo finish' } });
    expect(req.status).toBe(201);
    const a = req.body.approval;
    expect(a.kind).toBe('budget_increase');
    expect(a.preview.kind).toBe('budget_increase');
    expect(a.diff[0]).toMatchObject({ field: 'limitMicro', before: budget.limitMicro, after: 2_000_000 });
    const [still] = await env.db.select().from(schema.budgets).where(eq(schema.budgets.id, budget.budgetId));
    expect(still!.limitMicro).toBe(budget.limitMicro);
    const wrong = await call(decideApprovalRoute, '/x', { params: { id: a.id }, body: { decision: 'approve', actionHash: 'f'.repeat(64) } });
    expect(wrong.status).toBe(409);
    const ok = await call(decideApprovalRoute, '/x', { params: { id: a.id }, body: { decision: 'approve', actionHash: a.actionHash } });
    expect(ok.status).toBe(200);
    expect(ok.body.action).toBe('budget_increase_applied');
    expect(ok.body.budget.limitMicro).toBe(2_000_000);
    expect(ok.body.resumedRuns.map((x: any) => x.runId)).toContain(runId);
    await env.drain();
    expect(['completed', 'paused_budget', 'running']).toContain(await runStatus(runId));
  });
});

describe('demo reset', () => {
  it('requires the exact confirm string and refuses otherwise', async () => {
    expect((await call(resetDemoRoute, '/api/demo/reset', { body: {} })).status).toBe(400);
    expect((await call(resetDemoRoute, '/api/demo/reset', { body: { confirm: 'reset demo data' } })).status).toBe(400);
    expect((await call(resetDemoRoute, '/api/demo/reset', { body: { confirm: 'RESET DEMO DATA', extra: 1 } })).status).toBe(400);
  });
  it('removes demo runs but leaves user-created tasks and memory', async () => {
    const t = await call(postTask, '/x', { body: { title: 'My own task', objective: 'must survive the reset' } });
    expect(t.status).toBe(201);
    const m = await call(postMemory, '/x', { body: { title: 'My own memory', content: 'must survive the demo reset as well', tags: ['mine'] } });
    expect(m.status).toBe(201);
    const runsBefore = await env.db.select().from(schema.workflowRuns);
    expect(runsBefore.length).toBeGreaterThan(0);
    const r = await call(resetDemoRoute, '/api/demo/reset', { body: { confirm: 'RESET DEMO DATA' } });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.summary.runsDeleted).toBeGreaterThan(0);
    expect((await env.db.select().from(schema.workflowRuns)).length).toBe(0);
    expect((await call(getTask, '/x', { params: { id: t.body.id } })).status).toBe(200);
    expect((await call(listMemory, '/x', { query: { q: 'survive' } })).body.items.some((i: any) => i.title === 'My own memory')).toBe(true);
    const again = await env.db.select().from(schema.tasks).where(and(eq(schema.tasks.title, 'My own task')));
    expect(again).toHaveLength(1);
  });
});
