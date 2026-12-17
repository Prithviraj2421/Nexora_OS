/**
 * Shared fixtures for the API security suites: the demo-seeded API environment PLUS a second, fully populated workspace
 * ("rival") whose entities must never be readable or modifiable through the (single-workspace) API.
 */
import { eq, schema } from '@nexora/database';
import { createAgent } from '@nexora/agents';
import { createWorkflow, createEngineContext, runUntilIdle, startRun } from '@nexora/orchestration';
import { writeMemory } from '@nexora/memory';
import { pricingSeedRows } from '@nexora/providers';
import { SpyProvider, chain, agentNode } from '../../../packages/orchestration/tests/helpers';
import { setupApi, type ApiEnv } from '../api/helpers';

export const MARK = 'RIVAL-WORKSPACE-MARKER-7f3a9c';

export interface Rival {
  workspaceId: string; agentId: string; workflowId: string; runId: string; approvalId: string; approvalHash: string; artifactId: string;
  memoryId: string; taskId: string; budgetId: string; incidentId: string; scheduleId: string; notificationId: string;
}

export async function setupWithRival(): Promise<{ env: ApiEnv; rival: Rival }> {
  const env = await setupApi();
  const db = env.db;
  await db.insert(schema.modelPricing).values(pricingSeedRows()).onConflictDoNothing();
  const [w] = await db.insert(schema.workspaces).values({ slug: 'rival', name: `Rival ${MARK}`, providerMode: 'simulation' }).returning();
  const ws = w!.id;
  const agent = await createAgent(db, ws, {
    name: `Rival-Scribe-${MARK}`, role: 'Writer', systemInstructions: `secret rival instructions ${MARK}`, capabilityTags: ['writing'], allowedTools: ['generate_report', 'publish_report'],
    description: MARK, provider: 'simulation', model: 'sim-1', budgetLimitMicro: 2_000_000, maxOutputTokens: 256, maxIterations: 6, maxConcurrency: 2,
  });
  const graph = chain([agentNode('write', agent.id, `write the rival report ${MARK}`)]);
  const wf = await createWorkflow(db, { workspaceId: ws, name: `Rival workflow ${MARK}`, graph });
  const mem = await writeMemory(db, { workspaceId: ws, actorLabel: 'operator', simulated: false }, {
    title: `Rival memory ${MARK}`, content: `rival confidential ${MARK}`, tags: ['rival'], visibility: 'workspace', allowedAgentIds: [],
  });

  // a run in the rival workspace that produces an artifact and parks on a pending approval
  const spy = new SpyProvider();
  spy.setHook((req, n) => (req.agent.name.startsWith('Rival-Scribe')
    ? { action: n === 1 ? { kind: 'tool_call', tool: 'generate_report', input: { title: `Rival report ${MARK}`, markdown: `# ${MARK}\nrival numbers` } } : { kind: 'tool_call', tool: 'publish_report', input: { note: MARK } },
      usage: { inputTokens: 100, outputTokens: 20, providerReported: false }, latencyMs: 0, model: 'sim-1', mode: 'simulation' }
    : undefined));
  const ctx = createEngineContext({ db, providers: { simulation: spy }, workerId: 'rival-worker', retry: { baseMs: 1, maxAttempts: 3 }, leaseMs: 30_000 });
  const run = await startRun(db, { workspaceId: ws, graph, name: `Rival run ${MARK}`, workflowId: wf.workflow.id, versionId: wf.version.id });
  await runUntilIdle(ctx, { fastForward: true, maxJobs: 200 });
  const [ap] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.runId, run.id));
  const [art] = await db.select().from(schema.outputArtifacts).where(eq(schema.outputArtifacts.runId, run.id));
  if (!ap || !art) throw new Error('rival fixture failed: no approval/artifact');
  const [bud] = await db.select().from(schema.budgets).where(eq(schema.budgets.workspaceId, ws));

  const [task] = await db.insert(schema.tasks).values({ workspaceId: ws, title: `Rival task ${MARK}`, objective: `rival objective ${MARK}`, status: 'draft' }).returning();
  const [inc] = await db.insert(schema.budgetIncidents).values({ workspaceId: ws, budgetId: bud!.id, kind: 'warning', message: `rival incident ${MARK}` }).returning();
  const [sch] = await db.insert(schema.schedules).values({ workspaceId: ws, workflowId: wf.workflow.id, name: `Rival schedule ${MARK}`, cron: '0 9 * * 1', enabled: false }).returning();
  const [not] = await db.insert(schema.notifications).values({ workspaceId: ws, level: 'info', title: `Rival notification ${MARK}`, body: MARK }).returning();
  return {
    env,
    rival: {
      workspaceId: ws, agentId: agent.id, workflowId: wf.workflow.id, runId: run.id, approvalId: ap.id, approvalHash: ap.actionHash, artifactId: art.id,
      memoryId: mem.entry.id, taskId: task!.id, budgetId: bud!.id, incidentId: inc!.id, scheduleId: sch!.id, notificationId: not!.id,
    },
  };
}
