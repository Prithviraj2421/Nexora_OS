import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sql, schema, eq } from '@nexora/database';
import type { ToolDefinition } from '@nexora/contracts';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import { expectDbError } from '../../../tests/helpers/expect';
import {
  computeActionHash, createApproval, decideApproval, consumeApproval, expirePending, getPolicy, updatePolicy, evaluate, GovernanceError,
  type CreateApprovalInput,
} from './index';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => t.cleanup());

async function world() {
  const [w] = await t.db.insert(schema.workspaces).values({ slug: `w-${randomUUID()}`, name: 'W', settings: { keep: 'me' } }).returning();
  const [a] = await t.db.insert(schema.agents).values({ workspaceId: w!.id, name: 'Writer', role: 'writer', systemInstructions: 'x' }).returning();
  const [r] = await t.db.insert(schema.workflowRuns).values({ workspaceId: w!.id, name: 'run', graphSnapshot: {} }).returning();
  const [s] = await t.db.insert(schema.runSteps).values({ runId: r!.id, nodeId: 'n1', nodeType: 'agent' }).returning();
  return { ws: w!.id, agent: a!.id, run: r!.id, step: s!.id };
}
type W = Awaited<ReturnType<typeof world>>;
const req = (w: W, o: Partial<CreateApprovalInput> = {}): CreateApprovalInput => ({
  workspaceId: w.ws, runId: w.run, stepId: w.step, requestingAgentId: w.agent, title: 'Publish Q3 report', tool: 'publish_report',
  params: { reportId: 'r-1', channel: 'public' }, riskLevel: 'high', riskCategory: 'publication', affectedResources: ['report:r-1'], estimatedCostMicro: 0, ...o,
});
const row = async (id: string) => (await t.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, id)))[0]!;
const events = async (runId: string, type?: string) => (await t.db.select().from(schema.executionEvents).where(eq(schema.executionEvents.runId, runId)).orderBy(schema.executionEvents.seq)).filter((e) => !type || e.type === type);

describe('createApproval', () => {
  it('computes the hash server-side, stores context/expiry from policy TTL and appends APPROVAL_REQUESTED in the same transaction', async () => {
    const w = await world();
    await updatePolicy(t.db, w.ws, { approvalTtlMinutes: 30 });
    const now = new Date('2030-01-01T00:00:00Z');
    const a = await createApproval(t.db, req(w, { context: { why: 'quarterly', apiKey: 'sk-abcdefghijklmnopqrstuv' }, now }));
    expect(a.status).toBe('pending'); expect(a.kind).toBe('tool_call');
    expect(a.actionHash).toBe(computeActionHash({ kind: 'tool_call', runId: w.run, stepId: w.step, tool: 'publish_report', params: { channel: 'public', reportId: 'r-1' } }));
    expect(a.expiresAt!.toISOString()).toBe('2030-01-01T00:30:00.000Z');
    expect(a.affectedResources).toEqual(['report:r-1']);
    expect(JSON.stringify(a.context)).not.toContain('sk-abc');
    const evs = await events(w.run, 'APPROVAL_REQUESTED');
    expect(evs).toHaveLength(1);
    expect(evs[0]!.payload).toMatchObject({ approvalId: a.id, tool: 'publish_report', title: 'Publish Q3 report', riskLevel: 'high', riskCategory: 'publication', actionHash: a.actionHash });
    expect(evs[0]!.stepId).toBe(w.step); expect(evs[0]!.agentId).toBe(w.agent);
  });

  it('is unique-pending per (run, step, hash): concurrent identical requests collapse to one row and one event', async () => {
    const w = await world();
    const rs = await Promise.all(Array.from({ length: 10 }, () => createApproval(t.db, req(w))));
    expect(new Set(rs.map((x) => x.id)).size).toBe(1);
    expect(await t.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.runId, w.run))).toHaveLength(1);
    expect(await events(w.run, 'APPROVAL_REQUESTED')).toHaveLength(1);
    const other = await createApproval(t.db, req(w, { params: { reportId: 'r-2', channel: 'public' } }));
    expect(other.id).not.toBe(rs[0]!.id); // different params => different hash => separate approval
    await expectDbError(t.db.insert(schema.approvalRequests).values({ workspaceId: w.ws, runId: w.run, stepId: w.step, title: 'dup', proposedTool: 'publish_report', proposedParams: {}, actionHash: rs[0]!.actionHash, riskLevel: 'high', riskCategory: 'publication' }), /approvals_one_pending_per_action|duplicate key/);
  });

  it('rejects invalid input', async () => {
    const w = await world();
    await expect(createApproval(t.db, req(w, { title: '  ' }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(createApproval(t.db, req(w, { estimatedCostMicro: 1.5 }))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('decideApproval', () => {
  it('maps every decision to its status + APPROVAL_* event and records who decided', async () => {
    const cases = [
      ['approve', 'approved', 'APPROVAL_GRANTED'], ['reject', 'rejected', 'APPROVAL_REJECTED'],
      ['request_changes', 'changes_requested', 'APPROVAL_CHANGES_REQUESTED'], ['cancel_run', 'cancelled', 'APPROVAL_REJECTED'],
    ] as const;
    for (const [decision, status, evType] of cases) {
      const w = await world();
      const a = await createApproval(t.db, req(w));
      const out = await decideApproval(t.db, { approvalId: a.id, decision, actionHash: a.actionHash, decidedBy: 'alice', comment: 'because' });
      expect(out.outcome).toBe(status);
      expect(out.approval).toMatchObject({ status, decidedBy: 'alice', decisionComment: 'because' });
      expect(out.approval.decidedAt).not.toBeNull();
      const evs = await events(w.run, evType);
      expect(evs).toHaveLength(1);
      expect(evs[0]!.payload).toMatchObject({ approvalId: a.id, decidedBy: 'alice', comment: 'because', decision });
      if (decision === 'cancel_run') expect(evs[0]!.payload).toMatchObject({ cancelRun: true });
    }
  });

  it('hash mismatch is rejected with HASH_MISMATCH and changes nothing (no status change, no event)', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w));
    const wrong = computeActionHash({ kind: 'tool_call', runId: w.run, stepId: w.step, tool: 'publish_report', params: { reportId: 'EVIL', channel: 'public' } });
    await expect(decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: wrong, decidedBy: 'alice' })).rejects.toMatchObject({ code: 'HASH_MISMATCH' });
    await expect(decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: '', decidedBy: 'alice' })).rejects.toBeInstanceOf(GovernanceError);
    const after = await row(a.id);
    expect(after.status).toBe('pending'); expect(after.decidedAt).toBeNull(); expect(after.decidedBy).toBeNull();
    expect(await events(w.run, 'APPROVAL_GRANTED')).toHaveLength(0);
    // the correct hash still works afterwards
    expect((await decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: a.actionHash, decidedBy: 'alice' })).outcome).toBe('approved');
  });

  it('a decided approval cannot be decided again (sequential)', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w));
    await decideApproval(t.db, { approvalId: a.id, decision: 'reject', actionHash: a.actionHash, decidedBy: 'alice' });
    await expect(decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: a.actionHash, decidedBy: 'mallory' })).rejects.toMatchObject({ code: 'APPROVAL_NOT_PENDING' });
    expect((await row(a.id)).status).toBe('rejected');
    await expect(decideApproval(t.db, { approvalId: randomUUID(), decision: 'approve', actionHash: a.actionHash, decidedBy: 'x' })).rejects.toMatchObject({ code: 'APPROVAL_NOT_FOUND' });
  });

  it('concurrent approve vs reject (x20 each): exactly one wins, one decision event', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w));
    const calls = Array.from({ length: 20 }, (_, i) =>
      decideApproval(t.db, { approvalId: a.id, decision: i % 2 ? 'approve' : 'reject', actionHash: a.actionHash, decidedBy: `op${i}` }));
    const res = await Promise.allSettled(calls);
    const won = res.filter((r) => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    for (const r of res) if (r.status === 'rejected') expect((r.reason as GovernanceError).code).toBe('APPROVAL_NOT_PENDING');
    const final = await row(a.id);
    expect(['approved', 'rejected']).toContain(final.status);
    expect(final.status).toBe((won[0] as PromiseFulfilledResult<{ outcome: string }>).value.outcome);
    expect((await events(w.run)).filter((e) => e.type === 'APPROVAL_GRANTED' || e.type === 'APPROVAL_REJECTED')).toHaveLength(1);
  });

  it('an expired approval cannot be approved: it is marked expired (APPROVAL_EXPIRED) and the decision is refused', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w));
    await t.db.execute(sql`update approval_requests set expires_at = now() - interval '1 minute' where id = ${a.id}`);
    await expect(decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: a.actionHash, decidedBy: 'late' })).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    const after = await row(a.id);
    expect(after.status).toBe('expired'); expect(after.decidedBy).toBe('system');
    expect(await events(w.run, 'APPROVAL_GRANTED')).toHaveLength(0);
    expect(await events(w.run, 'APPROVAL_EXPIRED')).toHaveLength(1);
    expect(await consumeApproval(t.db, a.id, a.actionHash)).toBe(false);
    await expect(decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: a.actionHash, decidedBy: 'late' })).rejects.toMatchObject({ code: 'APPROVAL_NOT_PENDING' });
  });
});

describe('consumeApproval (replay guard)', () => {
  it('only an approved, hash-matching, unconsumed approval can be consumed - exactly once, even concurrently', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w));
    expect(await consumeApproval(t.db, a.id, a.actionHash)).toBe(false); // still pending
    await decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: a.actionHash, decidedBy: 'alice' });
    expect(await consumeApproval(t.db, a.id, 'f'.repeat(64))).toBe(false); // different operation than the approved one
    const results = await Promise.all(Array.from({ length: 12 }, () => consumeApproval(t.db, a.id, a.actionHash)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await consumeApproval(t.db, a.id, a.actionHash)).toBe(false);
    expect((await row(a.id)).consumedAt).not.toBeNull();
  });

  it('rejected / changes_requested / cancelled approvals are never consumable', async () => {
    for (const decision of ['reject', 'request_changes', 'cancel_run'] as const) {
      const w = await world();
      const a = await createApproval(t.db, req(w));
      await decideApproval(t.db, { approvalId: a.id, decision, actionHash: a.actionHash, decidedBy: 'alice' });
      expect(await consumeApproval(t.db, a.id, a.actionHash)).toBe(false);
    }
  });
});

describe('database triggers behind the engine', () => {
  it('proposed params / tool / hash are immutable and decisions are one-way, even via raw SQL', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w));
    await expectDbError(t.db.execute(sql`update approval_requests set proposed_params = '{"reportId":"EVIL"}'::jsonb where id = ${a.id}`), /immutable/);
    await expectDbError(t.db.execute(sql`update approval_requests set proposed_tool = 'send_external_email' where id = ${a.id}`), /immutable/);
    await expectDbError(t.db.execute(sql`update approval_requests set action_hash = ${'0'.repeat(64)} where id = ${a.id}`), /immutable/);
    expect((await row(a.id)).proposedParams).toEqual({ reportId: 'r-1', channel: 'public' });
    await decideApproval(t.db, { approvalId: a.id, decision: 'reject', actionHash: a.actionHash, decidedBy: 'alice' });
    await expectDbError(t.db.execute(sql`update approval_requests set status = 'approved' where id = ${a.id}`), /already decided/);
    await expectDbError(t.db.execute(sql`update approval_requests set consumed_at = now() where id = ${a.id}`), /cannot be consumed unless approved/);
  });
});

describe('expirePending', () => {
  it('expires only overdue pending approvals, emits events, is idempotent', async () => {
    const w = await world();
    const now = new Date('2031-06-01T12:00:00Z');
    const overdue = await createApproval(t.db, req(w, { params: { n: 1 }, expiresAt: new Date('2031-06-01T11:00:00Z') }));
    const future = await createApproval(t.db, req(w, { params: { n: 2 }, expiresAt: new Date('2031-06-01T13:00:00Z') }));
    const decided = await createApproval(t.db, req(w, { params: { n: 3 }, expiresAt: new Date('2031-06-01T10:00:00Z') }));
    await decideApproval(t.db, { approvalId: decided.id, decision: 'approve', actionHash: decided.actionHash, decidedBy: 'a', now: new Date('2031-06-01T09:00:00Z') });
    expect(await expirePending(t.db, now)).toBeGreaterThanOrEqual(1); // global sweep: also catches other tests' leftovers in this shared DB
    expect(await expirePending(t.db, now)).toBe(0);
    expect((await row(overdue.id)).status).toBe('expired');
    expect((await row(future.id)).status).toBe('pending');
    expect((await row(decided.id)).status).toBe('approved');
    const evs = await events(w.run, 'APPROVAL_EXPIRED');
    expect(evs).toHaveLength(1); expect(evs[0]!.payload).toMatchObject({ approvalId: overdue.id });
  });

  it('racing a decision against expiry yields one terminal state', async () => {
    const w = await world();
    const a = await createApproval(t.db, req(w, { expiresAt: new Date(Date.now() + 60_000) }));
    const [d, e] = await Promise.allSettled([
      decideApproval(t.db, { approvalId: a.id, decision: 'approve', actionHash: a.actionHash, decidedBy: 'alice' }),
      expirePending(t.db, new Date(Date.now() + 3_600_000)),
    ]);
    const final = (await row(a.id)).status;
    expect(['approved', 'expired']).toContain(final);
    expect(d.status === 'fulfilled' ? 'approved' : 'expired').toBe(final);
    expect(e.status).toBe('fulfilled');
  });
});

describe('policy', () => {
  const tool = (o: Partial<ToolDefinition> = {}): ToolDefinition => ({ name: 'publish_report', description: '', inputSchema: z.any(), outputSchema: z.any(), permission: 'tool:publish_report', timeoutMs: 1000, costMicro: 0,
    risk: 'high', riskCategory: 'publication', sideEffect: 'external', requiresApprovalByDefault: false, handler: async () => ({}), ...o });

  it('getPolicy returns safe defaults; updatePolicy merges, validates and preserves other settings', async () => {
    const w = await world();
    const d = await getPolicy(t.db, w.ws);
    expect(Object.values(d.requireApproval).every(Boolean)).toBe(true); expect(d.approvalTtlMinutes).toBe(1440);
    const u = await updatePolicy(t.db, w.ws, { requireApproval: { publication: false }, approvalTtlMinutes: 15 });
    expect(u.requireApproval.publication).toBe(false); expect(u.requireApproval.data_export).toBe(true); expect(u.approvalTtlMinutes).toBe(15);
    expect(await getPolicy(t.db, w.ws)).toEqual(u);
    const [ws] = await t.db.select().from(schema.workspaces).where(eq(schema.workspaces.id, w.ws));
    expect((ws!.settings as { keep: string }).keep).toBe('me');
    await expect(updatePolicy(t.db, w.ws, { approvalTtlMinutes: 0 })).rejects.toMatchObject({ code: 'INVALID_POLICY' });
    await expect(updatePolicy(t.db, w.ws, { requireApproval: { bogus: true } as never })).rejects.toMatchObject({ code: 'INVALID_POLICY' });
    await expect(getPolicy(t.db, randomUUID())).rejects.toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
    // concurrent partial updates must not lose each other
    await Promise.all([updatePolicy(t.db, w.ws, { requireApproval: { data_export: false } }), updatePolicy(t.db, w.ws, { requireApproval: { destructive_change: false } })]);
    const merged = await getPolicy(t.db, w.ws);
    expect([merged.requireApproval.data_export, merged.requireApproval.destructive_change]).toEqual([false, false]);
  });

  it('evaluate: deny > require_approval > allow, driven by agent status, allowlist, tool metadata and workspace policy', async () => {
    const w = await world();
    const agent = (o: { status?: string; tools?: string[] } = {}) => ({ id: w.agent, status: o.status ?? 'active', allowedTools: new Set(o.tools ?? ['publish_report']) });
    const ev = (tl: ToolDefinition, a = agent()) => evaluate(t.db, { workspaceId: w.ws, agent: a, tool: tl, input: {}, runId: w.run, stepId: w.step });

    expect((await ev(tool(), agent({ status: 'disabled' }))).decision).toBe('deny');
    expect((await ev(tool(), agent({ status: 'archived' }))).decision).toBe('deny');
    const notListed = await ev(tool(), agent({ tools: ['calculate'] }));
    expect(notListed.decision).toBe('deny'); expect(notListed.reasons[0]).toMatch(/allowlist/);
    // deny even when the tool would otherwise be fine
    expect((await ev(tool({ riskCategory: 'none', risk: 'low' }), agent({ tools: [] }))).decision).toBe('deny');

    const gated = await ev(tool());
    expect(gated).toMatchObject({ decision: 'require_approval', riskLevel: 'high', riskCategory: 'publication' });
    expect(gated.reasons.join(' ')).toMatch(/publication/);

    await updatePolicy(t.db, w.ws, { requireApproval: { publication: false } });
    expect((await ev(tool())).decision).toBe('allow');
    expect((await ev(tool({ requiresApprovalByDefault: true }))).decision).toBe('require_approval'); // tool default still wins
    expect((await ev(tool({ riskCategory: 'none', risk: 'low' }))).decision).toBe('allow');
    expect((await ev(tool({ riskCategory: 'data_export' }))).decision).toBe('require_approval');
  });
});
