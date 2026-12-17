import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb, type TestDb } from '../helpers/testdb';
import { expectDbError } from '../helpers/expect';
import { schema, appendEvent } from '@nexora/database';

let t: TestDb; let ws: string;
beforeAll(async () => {
  t = await createTestDb();
  const [w] = await t.db.insert(schema.workspaces).values({ slug: 'x', name: 'X' }).returning(); ws = w!.id;
});
afterAll(async () => t.cleanup());

describe('database-level invariants', () => {
  it('budget cap CHECK blocks reserved+settled > limit', async () => {
    await expect(t.db.insert(schema.budgets).values({ workspaceId: ws, scope: 'workspace', name: 'b', limitMicro: 100, reservedMicro: 60, settledMicro: 50 })).rejects.toThrow();
  });
  it('ledger is append-only', async () => {
    const [b] = await t.db.insert(schema.budgets).values({ workspaceId: ws, scope: 'workspace', name: 'b2', limitMicro: 100 }).returning();
    const [e] = await t.db.insert(schema.budgetLedgerEntries).values({ workspaceId: ws, budgetId: b!.id, kind: 'reserve' }).returning();
    await expectDbError(t.db.execute(sql`update budget_ledger_entries set memo='x' where id=${e!.id}`), /append-only/);
  });
  it('event seq is gap-free per run', async () => {
    const [r] = await t.db.insert(schema.workflowRuns).values({ workspaceId: ws, name: 'r', graphSnapshot: {} }).returning();
    for (let i = 0; i < 3; i++) await appendEvent(t.db, ws, { type: 'RUN_CREATED', runId: r!.id, agentId: null, taskId: null, stepId: null, payload: { apiKey: 'sk-abcdefghijklmnopqrstuv' } });
    const rows = await t.db.select().from(schema.executionEvents).where(sql`run_id = ${r!.id}`);
    expect(rows.map((x) => x.seq).sort()).toEqual([1, 2, 3]);
    expect(JSON.stringify(rows[0]!.payload)).not.toContain('sk-abc');
  });
  it('task dependency cycles are rejected by the database', async () => {
    const mk = async (title: string) => (await t.db.insert(schema.tasks).values({ workspaceId: ws, title, objective: 'o' }).returning())[0]!.id;
    const [a, b, c] = [await mk('a'), await mk('b'), await mk('c')];
    await t.db.insert(schema.taskDependencies).values({ taskId: b, dependsOnTaskId: a });
    await t.db.insert(schema.taskDependencies).values({ taskId: c, dependsOnTaskId: b });
    await expectDbError(t.db.insert(schema.taskDependencies).values({ taskId: a, dependsOnTaskId: c }), /cycle/);
  });
  it('approval operation is immutable and decisions are one-way', async () => {
    const [a] = await t.db.insert(schema.approvalRequests).values({ workspaceId: ws, title: 't', proposedTool: 'publish_report', proposedParams: { a: 1 }, actionHash: 'h'.repeat(64), riskLevel: 'high', riskCategory: 'publication' }).returning();
    await expectDbError(t.db.execute(sql`update approval_requests set proposed_params='{"a":2}' where id=${a!.id}`), /immutable/);
    await t.db.execute(sql`update approval_requests set status='rejected', decided_at=now(), decided_by='op' where id=${a!.id}`);
    await expectDbError(t.db.execute(sql`update approval_requests set status='approved', decided_at=now() where id=${a!.id}`), /already decided/);
  });
  it('illegal task transition rejected', async () => {
    const [x] = await t.db.insert(schema.tasks).values({ workspaceId: ws, title: 'z', objective: 'o', status: 'completed' }).returning();
    await expectDbError(t.db.execute(sql`update tasks set status='running' where id=${x!.id}`), /illegal task transition/);
  });
});
