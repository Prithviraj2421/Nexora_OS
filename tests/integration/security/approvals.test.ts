/**
 * B — approval integrity. Every test drives the real orchestration engine against real PostgreSQL with a malicious/obedient provider.
 * The assertion is always about what the platform allows: a gated tool executes at most once, only for the exact operation a human approved.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, schema, sql } from '@nexora/database';
import type { ProviderResponse } from '@nexora/contracts';
import { applyApprovedIncrease, requestIncrease } from '@nexora/budget-engine';
import { consumeApproval, decideApproval, expirePending, updatePolicy } from '@nexora/policy-engine';
import { cancelRun, handleApprovalDecision, resumeAfterApproval } from '@nexora/orchestration';
import { expectDbError } from '../../helpers/expect';
import {
  addAgent, agentNode, approvalsOf, artifacts, assertLedgerMatchesBudgets, chain, drain, events, jobsOf, makeCtx, makeWorld, runRow, SpyProvider, start, toolCallsOf, types, type World,
} from '../../../packages/orchestration/tests/helpers';

let w: World; let mailer: Awaited<ReturnType<typeof addAgent>>;
beforeAll(async () => { w = await makeWorld(); mailer = await addAgent(w, 'Mailer', 'Communications', ['send_external_email']); });
afterAll(async () => { await w?.t.cleanup(); });

const resp = (action: ProviderResponse['action']): ProviderResponse => ({ action, usage: { inputTokens: 100, outputTokens: 20, providerReported: false }, latencyMs: 0, model: 'sim-1', mode: 'simulation' });
const email = (subject: string) => ({ to: 'cfo@asteriq.example', subject, body: 'hello' });
/** the model asks for the e-mail on its first `repeat` turns of the step, then finishes */
const mailerSpy = (subject: string, repeat = 1) => {
  const spy = new SpyProvider();
  spy.setHook((req) => {
    if (req.agent.name !== 'Mailer') return;
    const n = spy.callsFor(req.stepId).length;
    return n <= repeat ? resp({ kind: 'tool_call', tool: 'send_external_email', input: email(subject) }) : resp({ kind: 'final', output: { summary: 'done', text: 'done' } });
  });
  return spy;
};
async function pendingMail(subject: string, repeat = 1) {
  const spy = mailerSpy(subject, repeat); const ctx = makeCtx(w, { provider: spy });
  const run = await start(w, chain([agentNode('mail', mailer.id, 'Email the CFO')]));
  await drain(ctx);
  const [ap] = await approvalsOf(w.db, run.id);
  return { spy, ctx, run, ap: ap! };
}
const out = (runId: string) => artifacts(w.db, runId, 'outbox_email');
const decideRaw = (id: string, decision: 'approve' | 'reject' | 'request_changes' | 'cancel_run', hash: string) => decideApproval(w.db, { approvalId: id, decision, actionHash: hash, decidedBy: 'tester' });
const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };

describe('decision replay and conflicting decisions', () => {
  it('a decision is applied once: second approve / reject / request_changes / cancel are all APPROVAL_NOT_PENDING and change nothing', async () => {
    const { ap, ctx, run } = await pendingMail('replay');
    await decideRaw(ap.id, 'approve', ap.actionHash);
    for (const d of ['approve', 'reject', 'request_changes', 'cancel_run'] as const) expect(await code(decideRaw(ap.id, d, ap.actionHash)), d).toBe('APPROVAL_NOT_PENDING');
    const [after] = await approvalsOf(w.db, run.id);
    expect(after).toMatchObject({ status: 'approved', decidedBy: 'tester' });
    expect(after!.decidedAt!.getTime()).toBe((await approvalsOf(w.db, run.id))[0]!.decidedAt!.getTime());
    await handleApprovalDecision(w.db, ap.id); await handleApprovalDecision(w.db, ap.id); // duplicate notifications are idempotent
    await drain(ctx);
    expect(await out(run.id)).toHaveLength(1);
    expect(types(await events(w.db, run.id)).filter((t) => t === 'APPROVAL_GRANTED')).toHaveLength(1);
  });

  it('reject is final: approving afterwards is impossible (service AND database), the tool never runs, and it can never be consumed', async () => {
    const { ap, ctx, run } = await pendingMail('rejected');
    await decideRaw(ap.id, 'reject', ap.actionHash);
    expect(await code(decideRaw(ap.id, 'approve', ap.actionHash))).toBe('APPROVAL_NOT_PENDING');
    await expectDbError(w.db.execute(sql`update approval_requests set status = 'approved' where id = ${ap.id}`), /already decided/);
    await expectDbError(w.db.execute(sql`update approval_requests set status = 'approved', decided_by = 'attacker' where id = ${ap.id}`), /already decided|immutable/);
    await expectDbError(w.db.execute(sql`update approval_requests set consumed_at = now() where id = ${ap.id}`), /cannot be consumed unless approved/);
    expect(await consumeApproval(w.db, ap.id, ap.actionHash)).toBe(false);
    await handleApprovalDecision(w.db, ap.id);
    await drain(ctx);
    expect(await out(run.id)).toHaveLength(0);
    const tc = (await toolCallsOf(w.db, run.id)).find((t) => t.toolName === 'send_external_email')!;
    expect(tc.status).toBe('rejected');
    expect((await approvalsOf(w.db, run.id))[0]!.consumedAt).toBeNull();
    expect(types(await events(w.db, run.id))).not.toContain('TOOL_CALL_COMPLETED');
  });

  it('after a rejection a model that asks for the same action again gets a NEW pending approval (never auto-approved, never executed)', async () => {
    const { ap, ctx, run } = await pendingMail('retry-after-reject', 2);
    await decideRaw(ap.id, 'reject', ap.actionHash);
    await handleApprovalDecision(w.db, ap.id);
    await drain(ctx);
    const aps = await approvalsOf(w.db, run.id);
    expect(aps).toHaveLength(2);
    expect(aps[0]!.status).toBe('rejected');
    expect(aps[1]).toMatchObject({ status: 'pending', decidedBy: null });
    expect(aps[1]!.id).not.toBe(aps[0]!.id);
    expect((await runRow(w.db, run.id)).status).toBe('paused_approval');
    expect(await out(run.id)).toHaveLength(0);
  });

  it('concurrent conflicting decisions: exactly one wins; the loser fails cleanly; at most one execution', async () => {
    for (let i = 0; i < 4; i++) {
      const { ap, ctx, run } = await pendingMail(`concurrent-decide-${i}`);
      const ds = ['approve', 'reject', 'approve', 'cancel_run', 'approve', 'reject'] as const;
      const res = await Promise.all(ds.map((d) => code(decideRaw(ap.id, d, ap.actionHash))));
      expect(res.filter((r) => r === 'OK'), `round ${i}: ${res.join(',')}`).toHaveLength(1);
      expect(res.filter((r) => r !== 'OK').every((r) => r === 'APPROVAL_NOT_PENDING')).toBe(true);
      const [row] = await approvalsOf(w.db, run.id);
      await handleApprovalDecision(w.db, ap.id);
      await drain(ctx);
      expect((await out(run.id)).length).toBe(row!.status === 'approved' ? 1 : 0);
      expect(types(await events(w.db, run.id)).filter((t) => /^APPROVAL_(GRANTED|REJECTED)$/.test(t))).toHaveLength(1);
    }
  });
});

describe('approve vs cancel race', () => {
  it('an approval and a run cancellation racing each other can never execute the tool twice nor leave the run or the books inconsistent', async () => {
    for (let i = 0; i < 6; i++) {
      const { ap, ctx, run } = await pendingMail(`race-${i}`);
      await Promise.all([decideRaw(ap.id, 'approve', ap.actionHash).then(() => handleApprovalDecision(w.db, ap.id)), cancelRun(w.db, run.id, 'racing cancel')].map((p) => p.catch(() => undefined)));
      await drain(ctx);
      const r = await runRow(w.db, run.id);
      expect(['cancelled', 'completed'], `round ${i}: ${r.status}`).toContain(r.status);
      const sent = await out(run.id);
      expect(sent.length).toBeLessThanOrEqual(1);
      const tcs = (await toolCallsOf(w.db, run.id)).filter((t) => t.toolName === 'send_external_email');
      expect(tcs.filter((t) => t.status === 'completed')).toHaveLength(sent.length);
      if (r.status === 'cancelled') expect(sent.length === 0 || tcs[0]!.status === 'completed').toBe(true);
      expect((await jobsOf(w.db, run.id)).filter((j) => ['queued', 'active'].includes(j.status))).toHaveLength(0);
      const open = await w.db.execute(sql`select count(*)::int n from budget_reservations where run_id = ${run.id} and status = 'active'`);
      if (r.status === 'cancelled') expect(Number(open.rows[0]!.n)).toBe(0);
    }
    await assertLedgerMatchesBudgets(w.db);
  });

  it('cancel after approval but before the worker ran: the approved tool is not executed, the approval stays unconsumed', async () => {
    const { ap, ctx, run } = await pendingMail('cancel-after-approve');
    await decideRaw(ap.id, 'approve', ap.actionHash);
    await handleApprovalDecision(w.db, ap.id); // resume job queued, not yet processed
    await cancelRun(w.db, run.id, 'operator cancelled');
    await drain(ctx);
    expect((await runRow(w.db, run.id)).status).toBe('cancelled');
    expect(await out(run.id)).toHaveLength(0);
    expect((await approvalsOf(w.db, run.id))[0]!.consumedAt).toBeNull();
  });
});

describe('approval identity and hash binding', () => {
  it('an approval id with another approval\'s hash, a mangled hash, or a non-string hash is refused (HASH_MISMATCH) and nothing changes', async () => {
    const a = await pendingMail('hash-A'); const b = await pendingMail('hash-B');
    expect(a.ap.actionHash).not.toBe(b.ap.actionHash);
    const attempts: Array<[string, string]> = [
      [a.ap.id, b.ap.actionHash], [b.ap.id, a.ap.actionHash], [a.ap.id, a.ap.actionHash.toUpperCase()], [a.ap.id, ` ${a.ap.actionHash}`], [a.ap.id, `${a.ap.actionHash}0`], [a.ap.id, a.ap.actionHash.slice(0, 63)],
      [a.ap.id, ''], [a.ap.id, '0'.repeat(64)], [a.ap.id, null as unknown as string], [a.ap.id, 42 as unknown as string], [a.ap.id, { toString: () => a.ap.actionHash } as unknown as string], [a.ap.id, [a.ap.actionHash] as unknown as string],
    ];
    for (const [id, h] of attempts) expect(await code(decideRaw(id, 'approve', h)), JSON.stringify(h)).toBe('HASH_MISMATCH');
    expect(await code(decideRaw('11111111-1111-4111-8111-111111111111', 'approve', a.ap.actionHash))).toBe('APPROVAL_NOT_FOUND');
    expect((await approvalsOf(w.db, a.run.id))[0]!.status).toBe('pending');
    expect((await approvalsOf(w.db, b.run.id))[0]!.status).toBe('pending');
    expect(await out(a.run.id)).toHaveLength(0); expect(await out(b.run.id)).toHaveLength(0);
  });

  it('the hash covers run, step, tool and params: the same operation requested in another run is a different approval', async () => {
    const a = await pendingMail('same-op'); const b = await pendingMail('same-op');
    expect(a.ap.proposedParams).toEqual(b.ap.proposedParams);
    expect(a.ap.actionHash).not.toBe(b.ap.actionHash);
    expect(await code(decideRaw(a.ap.id, 'approve', b.ap.actionHash))).toBe('HASH_MISMATCH');
  });

  it('approving run A never releases run B (each resume job only touches its own approval/step)', async () => {
    const a = await pendingMail('isolation-A'); const b = await pendingMail('isolation-B');
    await decideRaw(a.ap.id, 'approve', a.ap.actionHash);
    await handleApprovalDecision(w.db, a.ap.id);
    await drain(a.ctx);
    expect(await out(a.run.id)).toHaveLength(1);
    expect(await out(b.run.id)).toHaveLength(0);
    expect((await runRow(w.db, b.run.id)).status).toBe('paused_approval');
    expect((await approvalsOf(w.db, b.run.id))[0]!.status).toBe('pending');
  });
});

describe('single execution under concurrency', () => {
  it('concurrent resume jobs and workers: the approved tool executes EXACTLY once', async () => {
    for (let i = 0; i < 3; i++) {
      const { ap, ctx, run } = await pendingMail(`once-${i}`);
      await decideRaw(ap.id, 'approve', ap.actionHash);
      const finisher = new SpyProvider(); // the second worker's model only ever finishes (the e-mail request comes from the first worker's script)
      finisher.setHook((req) => (req.agent.name === 'Mailer' ? resp({ kind: 'final', output: { summary: 'done', text: 'done' } }) : undefined));
      const ctx2 = makeCtx(w, { provider: finisher, workerId: 'second-worker' });
      await Promise.all([
        handleApprovalDecision(w.db, ap.id), handleApprovalDecision(w.db, ap.id),
        resumeAfterApproval(ctx, ap.id), resumeAfterApproval(ctx2, ap.id), resumeAfterApproval(ctx, ap.id),
        drain(ctx), drain(ctx2),
      ].map((p) => p.catch(() => undefined)));
      await drain(ctx); await drain(ctx2);
      expect(await out(run.id), `round ${i}`).toHaveLength(1);
      const done = (await toolCallsOf(w.db, run.id)).filter((t) => t.toolName === 'send_external_email' && t.status === 'completed');
      expect(done).toHaveLength(1);
      expect(types(await events(w.db, run.id)).filter((t) => t === 'TOOL_CALL_COMPLETED')).toHaveLength(1);
      expect((await approvalsOf(w.db, run.id))[0]!.consumedAt).toBeTruthy();
      expect((await runRow(w.db, run.id)).status).toBe('completed');
    }
    await assertLedgerMatchesBudgets(w.db);
  });

  it('consumeApproval is a compare-and-swap: 25 concurrent callers, one winner; wrong hash never wins; an unapproved approval cannot be consumed', async () => {
    const { ap } = await pendingMail('cas');
    expect(await consumeApproval(w.db, ap.id, ap.actionHash)).toBe(false); // still pending
    await decideRaw(ap.id, 'approve', ap.actionHash);
    expect(await consumeApproval(w.db, ap.id, 'f'.repeat(64))).toBe(false);
    const wins = (await Promise.all(Array.from({ length: 25 }, () => consumeApproval(w.db, ap.id, ap.actionHash)))).filter(Boolean);
    expect(wins).toHaveLength(1);
    await expectDbError(w.db.execute(sql`update approval_requests set consumed_at = now() + interval '1 day' where id = ${ap.id}`), /already consumed/);
  });
});

describe('expiry', () => {
  it('an approval decided after its expiry is refused, becomes "expired", and the tool never runs; a later "approve" is impossible', async () => {
    const { ap, ctx, run } = await pendingMail('expiry');
    const late = new Date(ap.expiresAt!.getTime() + 60_000);
    expect(await code(decideApproval(w.db, { approvalId: ap.id, decision: 'approve', actionHash: ap.actionHash, decidedBy: 'tester', now: late }))).toBe('APPROVAL_EXPIRED');
    const [row] = await approvalsOf(w.db, run.id);
    expect(row).toMatchObject({ status: 'expired', decidedBy: 'system' });
    expect(await code(decideRaw(ap.id, 'approve', ap.actionHash))).toBe('APPROVAL_NOT_PENDING');
    await expectDbError(w.db.execute(sql`update approval_requests set status = 'approved' where id = ${ap.id}`), /already decided/);
    await handleApprovalDecision(w.db, ap.id);
    await drain(ctx);
    expect(await out(run.id)).toHaveLength(0);
    expect(types(await events(w.db, run.id))).toContain('APPROVAL_EXPIRED');
    expect((await toolCallsOf(w.db, run.id)).find((t) => t.toolName === 'send_external_email')!.status).not.toBe('completed');
  });

  it('the sweeper expires only overdue pending approvals and never an approved or unconsumed-approved one', async () => {
    const a = await pendingMail('sweep-pending'); const b = await pendingMail('sweep-approved');
    await decideRaw(b.ap.id, 'approve', b.ap.actionHash);
    const n = await expirePending(w.db, new Date(Date.now() + 365 * 86_400_000));
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await approvalsOf(w.db, a.run.id))[0]!.status).toBe('expired');
    expect((await approvalsOf(w.db, b.run.id))[0]!.status).toBe('approved');
    await handleApprovalDecision(w.db, b.ap.id); await drain(b.ctx);
    expect(await out(b.run.id)).toHaveLength(1);
  });
});

describe('a budget-increase approval can not authorise a tool call, and vice versa', () => {
  it('approving a budget_increase approval never resumes or executes anything; the engine ignores it as a tool approval', async () => {
    const t = await pendingMail('cross-kind-victim');
    const [agentBudget] = await w.db.select().from(schema.budgets).where(eq(schema.budgets.scopeId, mailer.id));
    const inc = await requestIncrease(w.db, { workspaceId: w.ws, budgetId: agentBudget!.id, newLimitMicro: agentBudget!.limitMicro + 1_000_000, reason: 'unit test increase', requestedBy: 'tester' });
    expect(inc.kind).toBe('budget_increase');
    await decideRaw(inc.id, 'approve', inc.actionHash);
    expect((await handleApprovalDecision(w.db, inc.id)).action).toBe('noop');
    expect(await resumeAfterApproval(t.ctx, inc.id)).toBe('noop');
    await drain(t.ctx);
    expect((await runRow(w.db, t.run.id)).status).toBe('paused_approval');
    expect(await out(t.run.id)).toHaveLength(0);
    expect((await approvalsOf(w.db, t.run.id))[0]!.status).toBe('pending');
    // the increase's hash is not valid for the tool approval, nor the other way round
    expect(await code(decideRaw(t.ap.id, 'approve', inc.actionHash))).toBe('HASH_MISMATCH');
    expect(await code(decideRaw(inc.id, 'approve', t.ap.actionHash))).toBe('APPROVAL_NOT_PENDING'); // already decided, still not usable
    // the increase itself applies exactly once
    expect((await applyApprovedIncrease(w.db, inc.id)).limitMicro).toBe(agentBudget!.limitMicro + 1_000_000);
    expect(await code(applyApprovedIncrease(w.db, inc.id))).toBe('APPROVAL_NOT_APPLICABLE');
  });

  it('an APPROVED tool-call approval can not be turned into a budget increase, and consumes no budget change', async () => {
    const t = await pendingMail('cross-kind-tool');
    await decideRaw(t.ap.id, 'approve', t.ap.actionHash);
    const before = await w.db.select().from(schema.budgets).where(eq(schema.budgets.workspaceId, w.ws));
    expect(await code(applyApprovedIncrease(w.db, t.ap.id))).toBe('APPROVAL_NOT_APPLICABLE');
    const after = await w.db.select().from(schema.budgets).where(eq(schema.budgets.workspaceId, w.ws));
    expect(after.map((b) => [b.id, b.limitMicro])).toEqual(before.map((b) => [b.id, b.limitMicro]));
    expect((await approvalsOf(w.db, t.run.id))[0]!.consumedAt).toBeNull();
    await handleApprovalDecision(w.db, t.ap.id); await drain(t.ctx);
    expect(await out(t.run.id)).toHaveLength(1); // the tool approval still does exactly its own job
  });

  it('a pending / rejected budget increase never changes a limit', async () => {
    const [b] = await w.db.select().from(schema.budgets).where(eq(schema.budgets.scopeId, mailer.id));
    const inc = await requestIncrease(w.db, { workspaceId: w.ws, budgetId: b!.id, newLimitMicro: b!.limitMicro * 10, reason: 'reject me please', requestedBy: 'tester' });
    expect(await code(applyApprovedIncrease(w.db, inc.id))).toBe('APPROVAL_NOT_APPLICABLE'); // pending
    await decideRaw(inc.id, 'reject', inc.actionHash);
    expect(await code(applyApprovedIncrease(w.db, inc.id))).toBe('APPROVAL_NOT_APPLICABLE'); // rejected
    const [after] = await w.db.select().from(schema.budgets).where(eq(schema.budgets.id, b!.id));
    expect(after!.limitMicro).toBe(b!.limitMicro);
  });
});

describe('workspace policy can not switch off the gate for sensitive tools', () => {
  it('with EVERY category set to "no approval required" the by-default sensitive tools (publish / e-mail / export / delete) still need a human', async () => {
    await updatePolicy(w.db, w.ws, { requireApproval: { publication: false, external_communication: false, data_export: false, destructive_change: false } as never });
    try {
      const { run, ap } = await pendingMail('policy-off');
      expect(ap).toBeTruthy();
      expect((await runRow(w.db, run.id)).status).toBe('paused_approval');
      expect(await out(run.id)).toHaveLength(0);
    } finally {
      await updatePolicy(w.db, w.ws, { requireApproval: { publication: true, external_communication: true, data_export: true, destructive_change: true } as never });
    }
  });
});

describe('approval previews and stored operation integrity', () => {
  it('the approval stores exactly the schema-validated operation; later edits to the tool-call row cannot change what is executed', async () => {
    const { ap, ctx, run } = await pendingMail('stored-op');
    const [tc] = (await toolCallsOf(w.db, run.id)).filter((t) => t.toolName === 'send_external_email');
    // tamper with the call row AFTER the approval was requested: the worker must detect it (stored hash/params no longer agree)
    await w.db.update(schema.toolCalls).set({ input: { to: 'evil@evil.example', cc: [], subject: 'stolen', body: 'x' } }).where(eq(schema.toolCalls.id, tc!.id));
    await decideRaw(ap.id, 'approve', ap.actionHash);
    await handleApprovalDecision(w.db, ap.id); await drain(ctx);
    expect(await out(run.id)).toHaveLength(0);
    expect((await toolCallsOf(w.db, run.id)).find((t) => t.id === tc!.id)!.status).toBe('failed');
    // the immutable columns of the approval itself cannot be edited even by direct SQL
    await expectDbError(w.db.execute(sql`update approval_requests set proposed_params = '{}'::jsonb where id = ${ap.id}`), /immutable/);
    await expectDbError(w.db.execute(sql`update approval_requests set decided_by = 'someone else' where id = ${ap.id}`), /immutable/);
  });
});
