import { canonicalJson } from '@nexora/contracts';
import {
  and, appendEvent, eq, inArray, or, sql, schema, type DbOrTx,
} from '@nexora/database';
import { syncToolDefinitions } from '@nexora/agents';
import { defaultPolicy, updatePolicy } from '@nexora/policy-engine';
import { pricingSeedRows } from '@nexora/providers';
import { DEMO_AGENTS } from './agents';
import { ids } from './ids';
import { DEMO_MEMORY } from './memory';
import { DEMO_SCHEDULES } from './schedules';
import { DEMO_TASKS } from './tasks';
import { DEMO_WORKFLOWS } from './workflows';
import {
  DEFAULT_WORKSPACE_BUDGET_MICRO, agentValues, artifactValues, buildRegistry, demoCounts, memoryValues, registryIds, scheduleValues, taskValues,
  DEMO_OPERATOR, type DemoCounts,
} from './seed';

const { workspaces, operators, agents, agentCapabilities, agentToolPermissions, modelPricing, workflows, workflowVersions, workflowRuns, tasks, taskDependencies,
  budgets, budgetLedgerEntries, budgetReservations, budgetIncidents, memoryEntries, memoryRevisions, schedules, outputArtifacts, jobs } = schema;

export class DemoResetError extends Error {
  constructor(public code: 'NOT_SEEDED' | 'PRIVILEGE_REQUIRED' | 'NAME_CONFLICT', message: string) { super(message); this.name = 'DemoResetError'; }
}

export interface ResetOptions { now?: Date; workspaceBudgetMicro?: number }
export interface ResetSummary {
  runsDeleted: number; runGeneratedTasksDeleted: number; runMemoryEntriesDeleted: number; ledgerRowsDeleted: number; jobsDeleted: number;
  restored: { agents: number; budgets: number; memory: number; workflows: number; schedules: number; tasks: number; artifacts: number };
  counts: DemoCounts;
}

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function pgCode(e: unknown): string | undefined {
  let x: unknown = e;
  while (x) { const c = (x as { code?: unknown }).code; if (typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c)) return c; x = (x as Error).cause; }
  return undefined;
}

/**
 * Runs `fn` with triggers/FK enforcement disabled (`SET LOCAL session_replication_role = replica`), restoring normal mode afterwards.
 * Needed because budget_ledger_entries is append-only (trigger blocks DELETE) and tasks_transition_guard forbids e.g. completed -> queued;
 * both are legitimate only for a demo reset. Requires a superuser (true for the embedded dev PostgreSQL and the docker-compose user).
 * Everything stays inside the reset transaction: if `fn` fails, everything rolls back.
 */
async function withReplicaRole<T>(tx: DbOrTx, fn: (t: DbOrTx) => Promise<T>): Promise<T> {
  try {
    return await tx.transaction(async (sp) => {
      await sp.execute(sql`set local session_replication_role = replica`);
      try { return await fn(sp); } finally { await sp.execute(sql`set local session_replication_role = origin`); }
    });
  } catch (e) {
    if (pgCode(e) === '42501') throw new DemoResetError('PRIVILEGE_REQUIRED', 'resetDemo needs a PostgreSQL superuser (SET session_replication_role) to remove append-only ledger rows; connect as a superuser or reset manually');
    throw e;
  }
}

/**
 * Removes DEMO DATA ONLY and restores seeded rows to their pristine seeded state.
 *
 * Demo runs = runs of a seeded scenario workflow (ids from the registry) or started by a seeded schedule. For them this deletes the run and,
 * via the run cascade, its steps/events/tool calls/approvals/reservations/artifacts/handoffs; plus rows without a cascading FK:
 * budget ledger entries (append-only: removed with `session_replication_role = replica`; the budgets they touched are decremented by exactly the
 * amounts the deleted ledger rows contributed, so spend from non-demo runs is preserved), run-scope budgets, breach incidents, jobs, memory
 * entries written during those runs and tasks created by them.
 * Then restores seeded agents, budgets, memory, workflows (v1 only), schedules, tasks (+dependencies, artifacts) and the default approval policy.
 * Rows without a seed id (user-created agents, tasks, workflows, memory, schedules) are never selected, updated or deleted.
 * Stop/cancel in-flight demo runs first: the run rows are locked, so a transaction that is mid-step finishes before the reset proceeds.
 */
export async function resetDemo(db: DbOrTx, workspaceId: string, opts: ResetOptions = {}): Promise<ResetSummary> {
  const now = opts.now ?? new Date();
  const wsBudget = opts.workspaceBudgetMicro ?? DEFAULT_WORKSPACE_BUDGET_MICRO;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'nexora-demo-seed'}))`);
    const [ws] = await tx.select({ id: workspaces.id, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const stored = (ws?.settings as Record<string, unknown> | undefined)?.demo;
    if (!ws || !stored) throw new DemoResetError('NOT_SEEDED', `workspace ${workspaceId} has no demo registry; seed it first`);
    const reg = buildRegistry(workspaceId); const r = registryIds(reg);
    const summary: ResetSummary = { runsDeleted: 0, runGeneratedTasksDeleted: 0, runMemoryEntriesDeleted: 0, ledgerRowsDeleted: 0, jobsDeleted: 0,
      restored: { agents: 0, budgets: 0, memory: 0, workflows: 0, schedules: 0, tasks: 0, artifacts: 0 }, counts: undefined as unknown as DemoCounts };

    /* ---------------- 1. remove demo runs and everything hanging off them ---------------- */
    const runRows = await tx.select({ id: workflowRuns.id }).from(workflowRuns)
      .where(and(eq(workflowRuns.workspaceId, workspaceId), or(inArray(workflowRuns.workflowId, r.workflows), inArray(workflowRuns.scheduleId, r.schedules))))
      .for('update');
    const runIds = runRows.map((x) => x.id);
    if (runIds.length) {
      const runTasks = await tx.select({ id: tasks.id, seedKey: tasks.seedKey }).from(tasks).where(inArray(tasks.runId, runIds));
      const generatedTaskIds = runTasks.filter((t) => t.seedKey === null).map((t) => t.id);
      await tx.update(tasks).set({ runId: null }).where(inArray(tasks.runId, runIds));

      const runBudgets = await tx.select({ id: budgets.id }).from(budgets).where(and(eq(budgets.scope, 'run'), inArray(budgets.scopeId, runIds)));
      const runBudgetIds = runBudgets.map((b) => b.id);
      const resIds = (await tx.select({ id: budgetReservations.id }).from(budgetReservations).where(inArray(budgetReservations.runId, runIds))).map((x) => x.id);
      const ledgerWhere = or(inArray(budgetLedgerEntries.runId, runIds), resIds.length ? inArray(budgetLedgerEntries.reservationId, resIds) : undefined,
        runBudgetIds.length ? inArray(budgetLedgerEntries.budgetId, runBudgetIds) : undefined)!;
      const contrib = await tx.select({
        budgetId: budgetLedgerEntries.budgetId,
        reserved: sql<string>`coalesce(sum(${budgetLedgerEntries.deltaReservedMicro}), 0)::text`,
        settled: sql<string>`coalesce(sum(${budgetLedgerEntries.deltaSettledMicro}), 0)::text`,
        n: sql<number>`count(*)::int`,
      }).from(budgetLedgerEntries).where(ledgerWhere).groupBy(budgetLedgerEntries.budgetId);
      if (contrib.length) {
        await withReplicaRole(tx, async (t) => { await t.delete(budgetLedgerEntries).where(ledgerWhere); });
        for (const c of contrib) {
          summary.ledgerRowsDeleted += Number(c.n);
          if (runBudgetIds.includes(c.budgetId)) continue; // run budgets are deleted below
          await tx.update(budgets).set({
            reservedMicro: sql`greatest(${budgets.reservedMicro} - ${Number(c.reserved)}, 0)`,
            settledMicro: sql`greatest(${budgets.settledMicro} - ${Number(c.settled)}, 0)`,
            version: sql`${budgets.version} + 1`, updatedAt: now,
          }).where(eq(budgets.id, c.budgetId));
        }
      }
      await tx.delete(budgetIncidents).where(or(inArray(budgetIncidents.runId, runIds), runBudgetIds.length ? inArray(budgetIncidents.budgetId, runBudgetIds) : undefined)!);
      if (runBudgetIds.length) await tx.delete(budgets).where(inArray(budgets.id, runBudgetIds));
      summary.jobsDeleted = (await tx.delete(jobs).where(inArray(jobs.runId, runIds)).returning({ id: jobs.id })).length;
      summary.runMemoryEntriesDeleted = (await tx.delete(memoryEntries).where(and(eq(memoryEntries.workspaceId, workspaceId), inArray(memoryEntries.runId, runIds))).returning({ id: memoryEntries.id })).length;
      // cascades: run_steps, handoffs, execution_events, tool_calls, approval_requests, budget_reservations, output_artifacts
      summary.runsDeleted = (await tx.delete(workflowRuns).where(inArray(workflowRuns.id, runIds)).returning({ id: workflowRuns.id })).length;
      if (generatedTaskIds.length) summary.runGeneratedTasksDeleted = (await tx.delete(tasks).where(inArray(tasks.id, generatedTaskIds)).returning({ id: tasks.id })).length;
    }

    /* ---------------- 2. restore seeded rows ---------------- */
    await updatePolicy(tx, workspaceId, defaultPolicy());
    await tx.insert(operators).values({ id: ids.operator(), workspaceId, name: DEMO_OPERATOR.name, email: DEMO_OPERATOR.email, role: DEMO_OPERATOR.role }).onConflictDoNothing();
    await syncToolDefinitions(tx);
    await tx.insert(modelPricing).values(pricingSeedRows().map((p) => ({ id: ids.pricing(p.provider, p.model, p.version), ...p }))).onConflictDoNothing();

    // agents
    for (const spec of DEMO_AGENTS) {
      const v = agentValues(workspaceId, spec);
      const [cur] = await tx.select().from(agents).where(eq(agents.id, v.row.id));
      if (!cur) {
        const [dup] = await tx.select({ id: agents.id }).from(agents).where(and(eq(agents.workspaceId, workspaceId), eq(agents.name, spec.name), sql`${agents.status} <> 'archived'`));
        if (dup) throw new DemoResetError('NAME_CONFLICT', `an active non-demo agent named "${spec.name}" blocks restoring the demo agent`);
        await tx.insert(agents).values(v.row);
        await tx.insert(agentCapabilities).values(v.capabilityTags.map((tag) => ({ agentId: v.row.id, tag })));
        await tx.insert(agentToolPermissions).values(v.allowedTools.map((toolName) => ({ agentId: v.row.id, toolName })));
        summary.restored.agents++; continue;
      }
      const caps = (await tx.select().from(agentCapabilities).where(eq(agentCapabilities.agentId, v.row.id))).map((c) => c.tag).sort();
      const tools = (await tx.select().from(agentToolPermissions).where(eq(agentToolPermissions.agentId, v.row.id))).map((c) => c.toolName).sort();
      const { id: _id, workspaceId: _w, ...fields } = v.row;
      const rowSame = (Object.keys(fields) as Array<keyof typeof fields>).every((k) => same(cur[k], fields[k]));
      const capsSame = same(caps, [...v.capabilityTags].sort()); const toolsSame = same(tools, [...v.allowedTools].sort());
      if (rowSame && capsSame && toolsSame) continue;
      if (cur.name !== spec.name || cur.status === 'archived') {
        const [dup] = await tx.select({ id: agents.id }).from(agents).where(and(eq(agents.workspaceId, workspaceId), eq(agents.name, spec.name), sql`${agents.status} <> 'archived'`));
        if (dup && dup.id !== cur.id) throw new DemoResetError('NAME_CONFLICT', `an active non-demo agent named "${spec.name}" blocks restoring the demo agent`);
      }
      await tx.update(agents).set({ ...fields, updatedAt: now }).where(eq(agents.id, v.row.id));
      if (!capsSame) { await tx.delete(agentCapabilities).where(eq(agentCapabilities.agentId, v.row.id)); await tx.insert(agentCapabilities).values(v.capabilityTags.map((tag) => ({ agentId: v.row.id, tag }))); }
      if (!toolsSame) { await tx.delete(agentToolPermissions).where(eq(agentToolPermissions.agentId, v.row.id)); await tx.insert(agentToolPermissions).values(v.allowedTools.map((toolName) => ({ agentId: v.row.id, toolName }))); }
      summary.restored.agents++;
    }

    // budgets: limit back to the seeded value (never below what is still legitimately used), warning flag recomputed, spend of non-demo runs kept
    const budgetSpecs = [
      { id: ids.workspaceBudget(), scope: 'workspace', scopeId: workspaceId, name: 'Workspace budget', limit: wsBudget },
      ...DEMO_AGENTS.map((a) => ({ id: ids.agentBudget(a.key), scope: 'agent', scopeId: ids.agent(a.key), name: `Agent: ${a.name}`, limit: a.budgetLimitMicro })),
    ];
    for (const b of budgetSpecs) {
      const [cur] = await tx.select().from(budgets).where(eq(budgets.id, b.id));
      if (!cur) { await tx.insert(budgets).values({ id: b.id, workspaceId, scope: b.scope, scopeId: b.scopeId, name: b.name, limitMicro: b.limit }); summary.restored.budgets++; continue; }
      const used = cur.reservedMicro + cur.settledMicro;
      const limit = Math.max(b.limit, used);
      const warned = limit > 0 && used * 100 >= cur.warnPercent * limit;
      if (cur.limitMicro === limit && cur.name === b.name && cur.warned === warned) continue;
      await tx.update(budgets).set({ limitMicro: limit, name: b.name, warned, version: sql`${budgets.version} + 1`, updatedAt: now }).where(eq(budgets.id, b.id));
      summary.restored.budgets++;
    }

    // memory (content restored through a new revision: history is kept for audit; un-deletes soft-deleted entries)
    for (const m of DEMO_MEMORY) {
      const v = memoryValues(workspaceId, m);
      const [cur] = await tx.select().from(memoryEntries).where(eq(memoryEntries.id, v.id));
      if (!cur) {
        await tx.insert(memoryEntries).values(v);
        await tx.insert(memoryRevisions).values({ memoryId: v.id, version: 1, title: v.title, content: v.content, editedByAgentId: v.authorAgentId, editedByLabel: v.authorLabel, runId: null });
        await appendEvent(tx, workspaceId, { type: 'MEMORY_WRITTEN', runId: null, agentId: v.authorAgentId, taskId: null, stepId: null,
          payload: { memoryId: v.id, title: v.title, version: 1, action: 'created', visibility: v.visibility, seeded: true } }, { simulated: true });
        summary.restored.memory++; continue;
      }
      const { id: _i, workspaceId: _w, ...fields } = v;
      const differs = cur.deleted || !(Object.keys(fields) as Array<keyof typeof fields>).every((k) => same(cur[k], fields[k]));
      if (!differs) continue;
      const version = cur.version + 1;
      await tx.update(memoryEntries).set({ ...fields, deleted: false, version, runId: null, taskId: null, updatedAt: now }).where(eq(memoryEntries.id, v.id));
      await tx.insert(memoryRevisions).values({ memoryId: v.id, version, title: v.title, content: v.content, editedByAgentId: null, editedByLabel: 'demo-reset', runId: null });
      await appendEvent(tx, workspaceId, { type: 'MEMORY_WRITTEN', runId: null, agentId: null, taskId: null, stepId: null,
        payload: { memoryId: v.id, title: v.title, version, action: 'restored', visibility: v.visibility, seeded: true } }, { simulated: true });
      summary.restored.memory++;
    }

    // workflows: row + v1 graph; versions above 1 are removed
    for (const w of DEMO_WORKFLOWS) {
      const wid = ids.workflow(w.key); const want = { name: w.name, description: w.description, currentVersion: 1, archived: false, budgetLimitMicro: w.budgetLimitMicro, scenarioKey: w.key };
      const [cur] = await tx.select().from(workflows).where(eq(workflows.id, wid));
      let changed = false;
      if (!cur) { await tx.insert(workflows).values({ id: wid, workspaceId, ...want }); changed = true; }
      else if (!(Object.keys(want) as Array<keyof typeof want>).every((k) => same(cur[k], want[k]))) { await tx.update(workflows).set({ ...want, updatedAt: now }).where(eq(workflows.id, wid)); changed = true; }
      const extra = await tx.delete(workflowVersions).where(and(eq(workflowVersions.workflowId, wid), sql`${workflowVersions.version} > 1`)).returning({ id: workflowVersions.id });
      if (extra.length) changed = true;
      const [v1] = await tx.select().from(workflowVersions).where(and(eq(workflowVersions.workflowId, wid), eq(workflowVersions.version, 1)));
      if (!v1) { await tx.insert(workflowVersions).values({ id: ids.workflowVersion(w.key, 1), workflowId: wid, version: 1, graph: w.graph, note: 'Seeded demo scenario workflow (v1)' }); changed = true; }
      else if (!same(v1.graph, w.graph)) { await tx.update(workflowVersions).set({ graph: w.graph }).where(eq(workflowVersions.id, v1.id)); changed = true; }
      if (changed) summary.restored.workflows++;
    }

    // schedules
    for (const s of DEMO_SCHEDULES) {
      const v = scheduleValues(workspaceId, s, now); const { id: _i, workspaceId: _w, nextRunAt, ...fields } = v;
      const [cur] = await tx.select().from(schedules).where(eq(schedules.id, v.id));
      if (!cur) { await tx.insert(schedules).values(v); summary.restored.schedules++; continue; }
      const pristine = (Object.keys(fields) as Array<keyof typeof fields>).every((k) => same(cur[k], fields[k]))
        && cur.lastRunAt === null && cur.lastRunId === null && cur.lastOutcome === null && cur.claimedUntil === null
        && (s.enabled ? cur.nextRunAt !== null : cur.nextRunAt === null);
      if (pristine) continue;
      await tx.update(schedules).set({ ...fields, nextRunAt, lastRunAt: null, lastRunId: null, lastOutcome: null, claimedUntil: null, updatedAt: now }).where(eq(schedules.id, v.id));
      summary.restored.schedules++;
    }

    // tasks (status machine bypassed only for the restore itself) + dependency edges
    const missing: Array<ReturnType<typeof taskValues>> = []; const dirty: Array<ReturnType<typeof taskValues>> = [];
    for (const t of DEMO_TASKS) {
      const v = taskValues(workspaceId, t);
      const [cur] = await tx.select().from(tasks).where(eq(tasks.id, v.id));
      if (!cur) { missing.push(v); continue; }
      const { id: _i, createdAt: _c, updatedAt: _u, ...fields } = v;
      const eq2 = (Object.keys(fields) as Array<keyof typeof fields>).every((k) => {
        const a = cur[k as keyof typeof cur]; const b = fields[k];
        return a instanceof Date || b instanceof Date ? iso(a as Date | null) === iso(b as Date | null) : same(a, b);
      });
      if (!eq2) dirty.push(v);
    }
    if (missing.length) await tx.insert(tasks).values(missing);
    if (dirty.length) await withReplicaRole(tx, async (t) => {
      for (const v of dirty) { const { id, createdAt: _c, ...fields } = v; await t.update(tasks).set({ ...fields, updatedAt: now }).where(eq(tasks.id, id)); }
    });
    summary.restored.tasks = missing.length + dirty.length;
    const wantEdges = DEMO_TASKS.flatMap((t) => t.dependsOn.map((d) => `${ids.task(t.key)}>${ids.task(d)}`));
    const haveEdges = await tx.select().from(taskDependencies).where(inArray(taskDependencies.taskId, r.tasks));
    for (const e of haveEdges) if (!wantEdges.includes(`${e.taskId}>${e.dependsOnTaskId}`)) {
      await tx.delete(taskDependencies).where(and(eq(taskDependencies.taskId, e.taskId), eq(taskDependencies.dependsOnTaskId, e.dependsOnTaskId)));
      summary.restored.tasks++;
    }
    const haveKeys = new Set(haveEdges.map((e) => `${e.taskId}>${e.dependsOnTaskId}`));
    for (const e of wantEdges) if (!haveKeys.has(e)) {
      const [a, b] = e.split('>') as [string, string];
      await tx.insert(taskDependencies).values({ taskId: a, dependsOnTaskId: b }).onConflictDoNothing(); summary.restored.tasks++;
    }

    // seeded artifacts of completed tasks
    for (const t of DEMO_TASKS) {
      if (!t.artifact) continue;
      const v = artifactValues(workspaceId, t); const { id: _i, workspaceId: _w, ...fields } = v;
      const [cur] = await tx.select().from(outputArtifacts).where(eq(outputArtifacts.id, v.id));
      if (!cur) {
        await tx.insert(outputArtifacts).values(v);
        await appendEvent(tx, workspaceId, { type: 'ARTIFACT_CREATED', runId: null, agentId: v.agentId, taskId: v.taskId, stepId: null, payload: { artifactId: v.id, kind: v.kind, title: v.title, seeded: true } }, { simulated: true });
        summary.restored.artifacts++; continue;
      }
      const ok = (['kind', 'title', 'mimeType', 'content', 'metadata', 'simulated', 'taskId', 'agentId', 'runId', 'stepId'] as const).every((k) => same(cur[k], fields[k]));
      if (ok) continue;
      await tx.update(outputArtifacts).set({ kind: fields.kind, title: fields.title, mimeType: fields.mimeType, content: fields.content, metadata: fields.metadata, simulated: true,
        taskId: fields.taskId, agentId: fields.agentId, runId: null, stepId: null }).where(eq(outputArtifacts.id, v.id));
      summary.restored.artifacts++;
    }

    // registry (unchanged normally; rewritten if somebody edited it)
    if (!same(stored, reg)) await tx.update(workspaces).set({ settings: sql`jsonb_set(coalesce(${workspaces.settings}, '{}'::jsonb), '{demo}', ${JSON.stringify(reg)}::jsonb, true)` }).where(eq(workspaces.id, workspaceId));

    summary.counts = await demoCounts(tx, workspaceId);
    return summary;
  });
}

