import { and, asc, eq, schema, sql, createDb, runMigrations, closeDb, type Db } from '@nexora/database';
import {
  WorkflowGraphSchema, type ExecutionEvent, type LLMProvider, type ProviderRequest, type ProviderResponse, type WorkflowGraph,
} from '@nexora/contracts';
import { createAgent, syncToolDefinitions, type AgentView } from '@nexora/agents';
import { SimulationProvider, pricingSeedRows } from '@nexora/providers';
import { decideApproval } from '@nexora/policy-engine';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import {
  createEngineContext, handleApprovalDecision, runUntilIdle, startRun, loadAllRunEvents,
  type EngineContext, type RunUntilIdleOptions, type StartRunInput,
} from '../src';

export { createTestDb, type TestDb, closeDb, createDb, runMigrations };

export const POS = { x: 0, y: 0 };

export interface World {
  t: TestDb; db: Db; ws: string;
  atlas: AgentView; vector: AgentView; scribe: AgentView; sentinel: AgentView; archivist: AgentView;
}

export const AGENT_DEFAULTS = { description: 'test agent', provider: 'simulation', model: 'sim-1', budgetLimitMicro: 2_000_000, maxOutputTokens: 256, maxIterations: 6, maxConcurrency: 2 };

/** Isolated PostgreSQL database + workspace + tools + pricing + the five standard agents (simulation provider roles). */
export async function makeWorld(o: { providerMode?: 'simulation' | 'live' } = {}): Promise<World> {
  const t = await createTestDb(); const db = t.db;
  const [w] = await db.insert(schema.workspaces).values({ slug: `ws-${Math.random().toString(36).slice(2, 8)}`, name: 'Test workspace', providerMode: o.providerMode ?? 'simulation' }).returning();
  await syncToolDefinitions(db);
  await db.insert(schema.modelPricing).values(pricingSeedRows()).onConflictDoNothing();
  const ws = w!.id;
  const mk = (name: string, role: string, tags: string[], tools: string[], extra: Record<string, unknown> = {}) =>
    createAgent(db, ws, { name, role, systemInstructions: `You are ${name}.`, capabilityTags: tags, allowedTools: tools, ...AGENT_DEFAULTS, ...extra });
  const atlas = await mk('Atlas', 'Researcher', ['market_research', 'document_retrieval'], ['search_company_data', 'read_document', 'write_memory']);
  const vector = await mk('Vector', 'Data Analyst', ['data_analysis', 'pricing_analysis'], ['search_company_data', 'calculate']);
  const scribe = await mk('Scribe', 'Writer', ['writing', 'report_drafting'], ['generate_report', 'publish_report', 'request_approval']);
  const sentinel = await mk('Sentinel', 'Reviewer', ['review', 'quality_assurance'], ['read_document']);
  const archivist = await mk('Archivist', 'Archivist', ['records', 'knowledge_management'], ['write_memory', 'search_company_data']);
  return { t, db, ws, atlas, vector, scribe, sentinel, archivist };
}

export async function addAgent(w: World, name: string, role: string, tools: string[], extra: Record<string, unknown> = {}): Promise<AgentView> {
  return createAgent(w.db, w.ws, { name, role, systemInstructions: `You are ${name}.`, capabilityTags: [role.toLowerCase().replace(/\s+/g, '_')], allowedTools: tools, ...AGENT_DEFAULTS, ...extra });
}

/* ------------------------------------------------------------------ graph builders */
export const START = { id: 'start', type: 'start', position: POS, label: 'Start', data: { inputVariables: [] } };
export const END = (outputFrom?: string) => ({ id: 'end', type: 'end', position: POS, label: 'End', data: outputFrom ? { outputFrom } : {} });
export const agentNode = (id: string, agentId: string, instructions = '', extra: Record<string, unknown> = {}) =>
  ({ id, type: 'agent_task', position: POS, label: id, data: { routing: 'manual', agentId, title: id, instructions: instructions || `Work on ${id}: competitor pricing overview`, ...extra } });
export const autoNode = (id: string, caps: string[], instructions = 'competitor pricing overview') =>
  ({ id, type: 'agent_task', position: POS, label: id, data: { routing: 'auto', agentId: null, requiredCapabilities: caps, title: id, instructions } });
export const parNode = (maxConcurrency = 3, id = 'par') => ({ id, type: 'parallel', position: POS, label: id, data: { maxConcurrency } });
export const condNode = (condition: Record<string, unknown>, id = 'cond') => ({ id, type: 'conditional', position: POS, label: id, data: { condition } });
export const toolNode = (id: string, agentId: string, toolName: string, input: Record<string, unknown>) =>
  ({ id, type: 'tool_action', position: POS, label: id, data: { agentId, toolName, input } });
export const memNode = (id: string, agentId: string, data: Record<string, unknown>) => ({ id, type: 'memory_action', position: POS, label: id, data: { agentId, tags: [], ...data } });
export const approvalNode = (id: string, agentId: string, tool = 'publish_report', input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, type: 'approval', position: POS, label: id, data: { title: `Approve ${tool}`, description: 'needs a human', riskLevel: 'high', riskCategory: 'publication', requestingAgentId: agentId, proposedTool: tool, proposedInput: input, ...extra } });
export const E = (s: string, t: string, h?: 'true' | 'false') => ({ id: `${s}__${t}${h ? `__${h}` : ''}`, source: s, target: t, ...(h ? { sourceHandle: h } : {}) });
export const graph = (nodes: unknown[], edges: unknown[]): WorkflowGraph => WorkflowGraphSchema.parse({ nodes, edges });

/** start -> n1 -> n2 -> ... -> end */
export function chain(nodes: Array<{ id: string }>, outputFrom?: string): WorkflowGraph {
  const ids = ['start', ...nodes.map((n) => n.id), 'end'];
  return graph([START, ...nodes, END(outputFrom ?? nodes[nodes.length - 1]?.id)], ids.slice(1).map((id, i) => E(ids[i]!, id)));
}

/* ------------------------------------------------------------------ engine helpers */
export function makeCtx(w: Pick<World, 'db'>, o: Partial<EngineContext> & { provider?: LLMProvider } = {}): EngineContext {
  const { provider, ...rest } = o;
  return createEngineContext({
    db: w.db, providers: { simulation: provider ?? new SimulationProvider() }, workerId: 'test-worker', retry: { baseMs: 1, maxAttempts: 3 }, leaseMs: 30_000, ...rest,
  });
}

export function drain(ctx: EngineContext, o: RunUntilIdleOptions = {}) {
  return runUntilIdle(ctx, { fastForward: true, maxJobs: 400, ...o });
}

export async function start(w: World, g: WorkflowGraph, o: Partial<StartRunInput> = {}) {
  return startRun(w.db, { workspaceId: w.ws, graph: g, name: 'test run', ...o });
}

export async function startAndDrain(w: World, ctx: EngineContext, g: WorkflowGraph, o: Partial<StartRunInput> = {}) {
  const run = await start(w, g, o);
  await drain(ctx);
  return run;
}

export async function runRow(db: Db, runId: string) {
  const [r] = await db.select().from(schema.workflowRuns).where(eq(schema.workflowRuns.id, runId)); return r!;
}
export async function steps(db: Db, runId: string) {
  const rows = await db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, runId));
  return Object.fromEntries(rows.map((s) => [s.nodeId, s]));
}
export async function stepStatuses(db: Db, runId: string): Promise<Record<string, string>> {
  const s = await steps(db, runId); return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.status]));
}
export const events = (db: Db, runId: string): Promise<ExecutionEvent[]> => loadAllRunEvents(db, runId);
export const types = (evs: ExecutionEvent[]) => evs.map((e) => e.type);
export async function artifacts(db: Db, runId: string, kind?: string) {
  const rows = await db.select().from(schema.outputArtifacts).where(eq(schema.outputArtifacts.runId, runId)).orderBy(asc(schema.outputArtifacts.createdAt));
  return kind ? rows.filter((r) => r.kind === kind) : rows;
}
export async function toolCallsOf(db: Db, runId: string) {
  return db.select().from(schema.toolCalls).where(eq(schema.toolCalls.runId, runId)).orderBy(asc(schema.toolCalls.createdAt));
}
export async function approvalsOf(db: Db, runId: string) {
  return db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.runId, runId)).orderBy(asc(schema.approvalRequests.createdAt));
}
export async function jobsOf(db: Db, runId: string, status?: string) {
  const rows = await db.select().from(schema.jobs).where(eq(schema.jobs.runId, runId));
  return status ? rows.filter((j) => j.status === status) : rows;
}
export async function budgetsOfRun(db: Db, runId: string) {
  const [b] = await db.select().from(schema.budgets).where(and(eq(schema.budgets.scope, 'run'), eq(schema.budgets.scopeId, runId))); return b!;
}

/** Approve / reject through the REAL guarded path then notify the engine, exactly like the API does. */
export async function decide(db: Db, approvalId: string, decision: 'approve' | 'reject' | 'request_changes' | 'cancel_run', comment?: string) {
  const [a] = await db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, approvalId));
  await decideApproval(db, { approvalId, decision, actionHash: a!.actionHash, decidedBy: 'tester', comment });
  return handleApprovalDecision(db, approvalId);
}

/** Row counts of every table replay / reads must never write to. */
export async function tableCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of ['execution_events', 'tool_calls', 'budget_ledger_entries', 'budget_reservations', 'output_artifacts', 'jobs', 'approval_requests', 'handoffs', 'run_steps', 'workflow_runs', 'tasks', 'notifications']) {
    const r = await db.execute(sql.raw(`select count(*)::int as n from ${t}`)); out[t] = Number((r.rows[0] as { n: number }).n);
  }
  return out;
}

/** Assert events of a run are gap-free (seq 1..n), strictly ordered and global_seq increasing. */
export function assertGapFree(evs: ExecutionEvent[]): void {
  evs.forEach((e, i) => { if (e.seq !== i + 1) throw new Error(`event seq gap at index ${i}: expected ${i + 1}, got ${e.seq} (${e.type})`); });
  for (let i = 1; i < evs.length; i++) if (evs[i]!.globalSeq <= evs[i - 1]!.globalSeq) throw new Error(`global_seq not increasing at ${i}`);
}

/** Ledger sums must equal the budget columns for EVERY budget (the money invariant). */
export async function assertLedgerMatchesBudgets(db: Db): Promise<void> {
  const res = await db.execute(sql`
    select b.id, b.name, b.limit_micro, b.reserved_micro, b.settled_micro,
      coalesce(sum(l.delta_reserved_micro), 0)::bigint as lr, coalesce(sum(l.delta_settled_micro), 0)::bigint as ls
    from budgets b left join budget_ledger_entries l on l.budget_id = b.id group by b.id`);
  for (const r of res.rows as Array<Record<string, unknown>>) {
    if (Number(r.reserved_micro) !== Number(r.lr) || Number(r.settled_micro) !== Number(r.ls))
      throw new Error(`ledger mismatch for budget ${String(r.name)}: columns reserved/settled=${String(r.reserved_micro)}/${String(r.settled_micro)} ledger=${String(r.lr)}/${String(r.ls)}`);
    if (Number(r.reserved_micro) + Number(r.settled_micro) > Number(r.limit_micro)) throw new Error(`budget ${String(r.name)} exceeds its cap`);
  }
}

/* ------------------------------------------------------------------ spy / fake providers */
export type GenerateHook = (req: ProviderRequest, callNo: number) => Promise<ProviderResponse | void> | ProviderResponse | void;
export class SpyProvider implements LLMProvider {
  readonly name = 'simulation'; readonly mode = 'simulation' as const;
  calls: ProviderRequest[] = [];
  inFlight = 0; maxInFlight = 0;
  constructor(private inner: LLMProvider = new SimulationProvider(), private hook?: GenerateHook) {}
  setHook(h: GenerateHook | undefined) { this.hook = h; }
  estimateInputTokens(r: ProviderRequest) { return this.inner.estimateInputTokens(r); }
  pricing(m: string) { return this.inner.pricing(m); }
  async generate(req: ProviderRequest): Promise<ProviderResponse> {
    this.calls.push(req); this.inFlight++; this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.hook) { const r = await this.hook(req, this.calls.length); if (r) return r; }
      return await this.inner.generate(req);
    } finally { this.inFlight--; }
  }
  get count() { return this.calls.length; }
  callsFor(stepId: string) { return this.calls.filter((c) => c.stepId === stepId); }
}

export const deferred = <T = void>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function waitFor(fn: () => Promise<boolean> | boolean, ms = 10_000, every = 15): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await sleep(every); }
  throw new Error(`waitFor timed out after ${ms}ms`);
}
