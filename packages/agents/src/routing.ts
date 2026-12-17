import { and, eq, inArray, sql, agents, agentCapabilities, agentToolPermissions, budgets, runSteps, tasks, appendEvent } from '@nexora/database';
import type { DbOrTx } from '@nexora/database';

/* ------------------------------------------------------------------------------------------------
 * Deterministic, explainable task routing.
 * Everything here is computed from stored records (agents, capability tags, tool permissions, run_steps/tasks workload,
 * agent budget rows). No randomness, no model calls; the optional LLM recommendation is only ever *validated* against
 * the eligible set (validateRecommendation) and never trusted blindly.
 * ---------------------------------------------------------------------------------------------- */

export interface RoutingRequest {
  workspaceId: string;
  objective: string;
  requiredCapabilities: string[];
  requiredTools?: string[];
  excludeAgentIds?: string[];
  /** hard budget filter: agents whose remaining agent budget is below this are disqualified */
  estimatedCostMicro?: number;
}

export interface RoutingFactors {
  /** 0..1 fraction of required capability tags the agent holds */
  capability: number;
  /** 0..1 share of objective keywords found in the agent's tags/role/description */
  keyword: number;
  /** 0..1, 1 = idle, 0 = at/over maxConcurrency */
  workload: number;
  /** 0..1, 1 = unconstrained or plenty of headroom */
  budget: number;
  /** 0..1 fraction of required tools the agent is permitted to use (1 when none required) */
  permissions: number;
}

export interface RoutingCandidate {
  agentId: string; name: string; score: number; factors: RoutingFactors; disqualified?: string;
}

export interface RoutingDecision {
  chosenAgentId: string | null;
  candidates: RoutingCandidate[];
  explanation: string;
}

/** Everything scoring needs about one agent; assembled from the DB by loadRoutingProfiles or built by hand in unit tests. */
export interface AgentRoutingProfile {
  id: string; name: string; role: string; description: string;
  status: string; isManager: boolean;
  capabilityTags: string[]; allowedTools: string[];
  /** running+ready steps plus running+queued tasks */
  activeLoad: number; maxConcurrency: number;
  /** limit - reserved - settled of the agent budget row; null = no agent budget row (unconstrained) */
  budgetRemainingMicro: number | null;
}

export interface ScoreInputs {
  objective: string; requiredCapabilities: string[]; requiredTools?: string[];
  excludeAgentIds?: string[]; estimatedCostMicro?: number;
  agents: AgentRoutingProfile[];
}

export const ROUTING_WEIGHTS = { capability: 0.4, keyword: 0.2, workload: 0.15, budget: 0.1, permissions: 0.15 } as const;

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'your', 'their', 'have', 'will', 'should', 'would', 'could', 'please', 'using', 'based', 'each', 'all', 'any', 'are', 'was', 'were', 'been', 'than', 'then', 'them', 'they', 'what', 'when', 'which', 'while', 'over', 'under', 'also', 'task', 'create', 'make', 'write', 'prepare', 'need', 'needs']);

const round4 = (n: number) => Math.round(n * 10000) / 10000;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
/** normalise a capability tag: lowercase, `_`/`-`/spaces unified */
export const normTag = (t: string) => t.trim().toLowerCase().replace(/[\s_-]+/g, '_');
/** deliberately tiny stemmer (plural/-ing/-ed) so "sources"/"source", "researching"/"research" line up; deterministic and dependency-free */
function stem(w: string): string {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 6 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 5 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** word tokens (lowercase, stemmed, stopwords + very short words removed), deduplicated in first-seen order */
export function extractKeywords(text: string): string[] {
  const out: string[] = []; const seen = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw)) continue;
    const w = stem(raw);
    if (w.length < 3 || seen.has(w)) continue;
    seen.add(w); out.push(w);
  }
  return out;
}

const humanize = (t: string) => t.replace(/[_-]+/g, ' ').trim();
function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Pure scoring. Disqualified agents are returned (with the reason) after all eligible ones. */
export function scoreAgents(inp: ScoreInputs): RoutingDecision {
  const excluded = new Set(inp.excludeAgentIds ?? []);
  const reqCaps = [...new Set(inp.requiredCapabilities.map(normTag).filter(Boolean))];
  const reqTools = [...new Set(inp.requiredTools ?? [])];
  const objectiveKw = extractKeywords(inp.objective);
  const kwDenominator = Math.max(1, Math.min(objectiveKw.length, 6));
  const est = inp.estimatedCostMicro ?? 0;
  const hasSignal = reqCaps.length > 0 || objectiveKw.length > 0;

  interface Row extends RoutingCandidate { load: number; matchedCaps: string[]; matchedKw: string[]; profile: AgentRoutingProfile }
  const rows: Row[] = [];
  for (const a of inp.agents) {
    if (excluded.has(a.id)) continue;
    const tags = new Set(a.capabilityTags.map(normTag));
    const matchedCaps = reqCaps.filter((c) => tags.has(c));
    const capability = reqCaps.length ? matchedCaps.length / reqCaps.length : 0;

    const profileWords = new Set(extractKeywords([...a.capabilityTags.map(humanize), a.role, a.description].join(' ')));
    const matchedKw = objectiveKw.filter((k) => profileWords.has(k));
    const keyword = clamp01(matchedKw.length / kwDenominator);

    const maxC = Math.max(1, a.maxConcurrency);
    const workload = clamp01(1 - a.activeLoad / maxC);

    let budget = 1;
    if (a.budgetRemainingMicro !== null) {
      if (est > 0) budget = a.budgetRemainingMicro >= est ? clamp01(0.5 + 0.5 * (1 - est / Math.max(a.budgetRemainingMicro, 1))) : 0;
      else budget = a.budgetRemainingMicro > 0 ? 1 : 0;
    }

    const held = new Set(a.allowedTools);
    const missingTools = reqTools.filter((t) => !held.has(t));
    const permissions = reqTools.length ? (reqTools.length - missingTools.length) / reqTools.length : 1;

    let disqualified: string | undefined;
    if (a.status !== 'active') disqualified = `agent is ${a.status}`;
    else if (a.isManager) disqualified = 'manager agents are not assigned work';
    else if (missingTools.length) disqualified = `missing tool permissions: ${missingTools.join(', ')}`;
    else if (a.budgetRemainingMicro !== null && a.budgetRemainingMicro < est) disqualified = `insufficient remaining budget (${a.budgetRemainingMicro} < ${est} µUSD)`;
    else if (a.budgetRemainingMicro !== null && a.budgetRemainingMicro <= 0) disqualified = 'agent budget exhausted';
    else if (hasSignal && capability === 0 && keyword === 0) disqualified = 'no capability or keyword match';

    const factors: RoutingFactors = { capability: round4(capability), keyword: round4(keyword), workload: round4(workload), budget: round4(budget), permissions: round4(permissions) };
    const score = round4(
      ROUTING_WEIGHTS.capability * factors.capability + ROUTING_WEIGHTS.keyword * factors.keyword +
      ROUTING_WEIGHTS.workload * factors.workload + ROUTING_WEIGHTS.budget * factors.budget + ROUTING_WEIGHTS.permissions * factors.permissions,
    );
    rows.push({ agentId: a.id, name: a.name, score, factors, ...(disqualified ? { disqualified } : {}), load: a.activeLoad, matchedCaps, matchedKw, profile: a });
  }

  rows.sort((x, y) => {
    const dx = x.disqualified ? 1 : 0; const dy = y.disqualified ? 1 : 0;
    if (dx !== dy) return dx - dy;
    return (y.score - x.score) || (x.load - y.load) || cmpStr(x.name, y.name) || cmpStr(x.agentId, y.agentId);
  });

  const eligible = rows.filter((r) => !r.disqualified);
  const best = eligible[0];
  const candidates: RoutingCandidate[] = rows.map(({ agentId, name, score, factors, disqualified }) => ({ agentId, name, score, factors, ...(disqualified ? { disqualified } : {}) }));
  if (!best) {
    const why = rows.length ? `${rows.length} candidate${rows.length === 1 ? ' was' : 's were'} disqualified (${rows.map((r) => `${r.name}: ${r.disqualified}`).join('; ')})` : 'there are no active, non-manager agents to consider';
    return { chosenAgentId: null, candidates, explanation: `No agent was assigned because ${why}.` };
  }

  const need = reqCaps.length ? joinList(reqCaps.map(humanize)) : `work matching ${joinList(objectiveKw.slice(0, 4)) || 'the stated objective'}`;
  const parts: string[] = [`Assigned to ${best.name} because this task requires ${need}.`];
  if (reqCaps.length) {
    parts.push(best.matchedCaps.length === reqCaps.length ? `${best.name} holds all ${reqCaps.length} required capabilit${reqCaps.length === 1 ? 'y' : 'ies'}.`
      : `${best.name} holds ${best.matchedCaps.length} of ${reqCaps.length} required capabilities (${joinList(best.matchedCaps.map(humanize))}).`);
  } else if (best.matchedKw.length) parts.push(`${best.name}'s profile matches the objective keywords ${joinList(best.matchedKw.slice(0, 4))}.`);
  const perm = reqTools.length ? `${best.name} has the required permissions (${reqTools.join(', ')})` : `${best.name} has no special tool requirements to satisfy`;
  const rem = best.profile.budgetRemainingMicro;
  const bud = rem === null ? 'has no agent budget cap configured' : `has sufficient remaining budget (${rem} µUSD${est > 0 ? ` vs ${est} estimated` : ''})`;
  parts.push(`${perm} and ${bud}.`);
  parts.push(`Current workload ${best.load}/${Math.max(1, best.profile.maxConcurrency)}.`);
  const runnerUp = eligible[1];
  if (runnerUp) parts.push(`Runner-up: ${runnerUp.name} (score ${runnerUp.score} vs ${best.score}).`);
  return { chosenAgentId: best.agentId, candidates, explanation: parts.join(' ') };
}

/* ---------- optional LLM recommendation: must be validated, never trusted ---------- */
export interface RecommendationCheck {
  /** recommended ids that are eligible (non-disqualified candidates of this decision), in the order given, deduplicated */
  accepted: string[];
  rejected: Array<{ id: string; reason: string }>;
  /** first accepted id, or null: the id a backend may use instead of the deterministic choice */
  agentId: string | null;
}

/** Validates an untrusted recommendation (e.g. from a model) against a decision. Ids that are unknown or disqualified are rejected. */
export function validateRecommendation(decision: RoutingDecision, recommended: unknown): RecommendationCheck {
  const ids = Array.isArray(recommended) ? recommended : [recommended];
  const byId = new Map(decision.candidates.map((c) => [c.agentId, c]));
  const accepted: string[] = []; const rejected: Array<{ id: string; reason: string }> = [];
  for (const raw of ids) {
    if (typeof raw !== 'string' || !raw) { rejected.push({ id: String(raw), reason: 'not a string id' }); continue; }
    const c = byId.get(raw);
    if (!c) rejected.push({ id: raw, reason: 'not a candidate for this task' });
    else if (c.disqualified) rejected.push({ id: raw, reason: `disqualified: ${c.disqualified}` });
    else if (!accepted.includes(raw)) accepted.push(raw);
  }
  return { accepted, rejected, agentId: accepted[0] ?? null };
}

/* ---------- DB-backed ---------- */
async function seq<T extends Array<() => PromiseLike<unknown>>>(fns: [...T]): Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }> {
  const out: unknown[] = []; for (const f of fns) out.push(await f()); return out as never;
}
export async function loadRoutingProfiles(db: DbOrTx, workspaceId: string): Promise<AgentRoutingProfile[]> {
  const rows = await db.select().from(agents).where(and(eq(agents.workspaceId, workspaceId), eq(agents.status, 'active'), eq(agents.isManager, false)));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  // sequential on purpose: `db` may be a transaction handle (single connection)
  const [caps, tools, stepLoad, taskLoad, bud] = await seq([
    () => db.select().from(agentCapabilities).where(inArray(agentCapabilities.agentId, ids)),
    () => db.select().from(agentToolPermissions).where(inArray(agentToolPermissions.agentId, ids)),
    () => db.select({ agentId: runSteps.agentId, n: sql<number>`count(*)::int` }).from(runSteps)
      .where(and(inArray(runSteps.agentId, ids), inArray(runSteps.status, ['running', 'ready']))).groupBy(runSteps.agentId),
    () => db.select({ agentId: tasks.assignedAgentId, n: sql<number>`count(*)::int` }).from(tasks)
      .where(and(inArray(tasks.assignedAgentId, ids), inArray(tasks.status, ['running', 'queued']))).groupBy(tasks.assignedAgentId),
    () => db.select().from(budgets).where(and(eq(budgets.workspaceId, workspaceId), eq(budgets.scope, 'agent'), inArray(budgets.scopeId, ids))),
  ]);
  const load = new Map<string, number>();
  for (const r of [...stepLoad, ...taskLoad]) if (r.agentId) load.set(r.agentId, (load.get(r.agentId) ?? 0) + Number(r.n));
  return rows.map((a) => {
    const b = bud.find((x) => x.scopeId === a.id);
    return {
      id: a.id, name: a.name, role: a.role, description: a.description, status: a.status, isManager: a.isManager,
      capabilityTags: caps.filter((c) => c.agentId === a.id).map((c) => c.tag).sort(),
      allowedTools: tools.filter((t) => t.agentId === a.id).map((t) => t.toolName).sort(),
      activeLoad: load.get(a.id) ?? 0, maxConcurrency: a.maxConcurrency,
      budgetRemainingMicro: b ? b.limitMicro - b.reservedMicro - b.settledMicro : null,
    };
  });
}

export async function routeTask(db: DbOrTx, req: RoutingRequest): Promise<RoutingDecision> {
  const profiles = await loadRoutingProfiles(db, req.workspaceId);
  return scoreAgents({
    objective: req.objective, requiredCapabilities: req.requiredCapabilities, requiredTools: req.requiredTools,
    excludeAgentIds: req.excludeAgentIds, estimatedCostMicro: req.estimatedCostMicro, agents: profiles,
  });
}

export interface PersistRoutingInput {
  workspaceId: string; decision: RoutingDecision;
  taskId?: string | null; stepId?: string | null; runId?: string | null;
  /** also set tasks.assigned_agent_id to the chosen agent (only when a task row is given and an agent was chosen) */
  assign?: boolean;
}

/** Stores the decision on the task and/or step row and, when a run is given, appends ROUTING_DECIDED in the same transaction. */
export async function persistRoutingDecision(db: DbOrTx, input: PersistRoutingInput): Promise<void> {
  const { decision } = input;
  await db.transaction(async (tx) => {
    if (input.taskId) {
      const patch: Partial<typeof tasks.$inferInsert> = { routingDecision: decision, updatedAt: new Date() };
      if (input.assign && decision.chosenAgentId) patch.assignedAgentId = decision.chosenAgentId;
      const r = await tx.update(tasks).set(patch).where(and(eq(tasks.id, input.taskId), eq(tasks.workspaceId, input.workspaceId))).returning({ id: tasks.id });
      if (!r.length) throw new Error(`persistRoutingDecision: task ${input.taskId} not found in workspace`);
    }
    if (input.stepId) {
      const r = await tx.update(runSteps).set({ routingDecision: decision, updatedAt: new Date() }).where(eq(runSteps.id, input.stepId)).returning({ id: runSteps.id });
      if (!r.length) throw new Error(`persistRoutingDecision: step ${input.stepId} not found`);
    }
    if (input.runId) {
      await appendEvent(tx, input.workspaceId, {
        runId: input.runId, type: 'ROUTING_DECIDED', agentId: decision.chosenAgentId, taskId: input.taskId ?? null, stepId: input.stepId ?? null,
        payload: {
          chosenAgentId: decision.chosenAgentId, explanation: decision.explanation,
          candidates: decision.candidates.map((c) => ({ agentId: c.agentId, name: c.name, score: c.score, factors: c.factors, ...(c.disqualified ? { disqualified: c.disqualified } : {}) })),
        },
      });
    }
  });
}
