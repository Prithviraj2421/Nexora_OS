import { z } from 'zod';
import { APPROVAL_STATUSES, ApprovalDecisionSchema, RISK_LEVELS, formatUsd, type ApprovalStatus, type RiskCategory, type RiskLevel } from '@nexora/contracts';
import { and, asc, desc, eq, inArray, sql, schema, type Db, type DbOrTx } from '@nexora/database';
import { COMPANY } from '@nexora/agents';
import { applyApprovedIncrease } from '@nexora/budget-engine';
import { decideApproval } from '@nexora/policy-engine';
import { handleApprovalDecision, resumeBudgetBlocked } from '@nexora/orchestration';
import type { ApprovalDecisionResponse, ApprovalDiffEntry, ApprovalDto, ApprovalPreview } from '../../api-types';
import { notFound } from '../errors';
import { decodeOffset, encodeOffset, iso, likeEscape, qCursor, qLimit, qText, uuidParam, UUID } from '../http';
import { withApi } from '../with-api';
import { sanitizePayload } from '../sanitize';

type ApprovalRow = typeof schema.approvalRequests.$inferSelect;
const A = schema.approvalRequests;
const BODY_CAP = 30_000;
const EXPORT_DEFAULT_FIELDS = ['id', 'name', 'plan', 'segment', 'region'];

interface Lookups {
  runs: Map<string, string>; agents: Map<string, string>;
  artifacts: Map<string, typeof schema.outputArtifacts.$inferSelect>;
  memory: Map<string, typeof schema.memoryEntries.$inferSelect>;
  budgets: Map<string, typeof schema.budgets.$inferSelect>;
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const cap = (s: string): { text: string; truncated: boolean } => (s.length > BODY_CAP ? { text: s.slice(0, BODY_CAP), truncated: true } : { text: s, truncated: false });

/** What would this exact operation produce? Computed ONLY from the stored (hash-bound) params and the records they reference. */
function buildPreview(a: ApprovalRow, L: Lookups): { preview: ApprovalPreview; diff: ApprovalDiffEntry[] } {
  const p = (a.proposedParams ?? {}) as Record<string, unknown>;
  const warnings: string[] = [];
  const fields: ApprovalPreview['fields'] = [];
  const diff: ApprovalDiffEntry[] = [];
  const base = { body: null as string | null, recordCount: null as number | null, exportFields: null as string[] | null, localOnly: true };

  if (a.kind === 'budget_increase') {
    const b = L.budgets.get(str(p.budgetId) ?? '');
    const next = typeof p.newLimitMicro === 'number' ? p.newLimitMicro : null;
    const ctx = a.context as Record<string, unknown>;
    if (b && next !== null) {
      fields.push({ label: 'Budget', value: `${b.name} (${b.scope})` }, { label: 'Current limit', value: `${formatUsd(b.limitMicro, 6)} (${b.limitMicro} µUSD)` },
        { label: 'Requested limit', value: `${formatUsd(next, 6)} (${next} µUSD)` }, { label: 'Increase', value: `${formatUsd(next - b.limitMicro, 6)} (${next - b.limitMicro} µUSD)` });
      diff.push({ field: 'limitMicro', before: b.limitMicro, after: next, note: 'integer µUSD' });
      if (next <= b.limitMicro) warnings.push('The current limit already meets or exceeds the requested limit; applying this approval will be refused.');
    } else warnings.push('The referenced budget could not be found.');
    if (str(ctx.reason)) fields.push({ label: 'Reason', value: str(ctx.reason)! });
    if (str(ctx.requestedBy)) fields.push({ label: 'Requested by', value: str(ctx.requestedBy)! });
    return { diff, preview: { kind: 'budget_increase', title: a.title, summary: `Raises the spending cap of "${b?.name ?? 'budget'}". Money is simulated unless a live provider is used.`, fields, ...base, localOnly: false, warnings } };
  }

  switch (a.proposedTool) {
    case 'publish_report': {
      const art = L.artifacts.get(str(p.reportArtifactId) ?? '');
      const audience = str(p.audience) ?? 'internal demo portal';
      if (!art) warnings.push('The referenced report artifact was not found; the tool call would fail.');
      const body = art ? cap(art.content) : null;
      if (body?.truncated) warnings.push(`Preview truncated to ${BODY_CAP} characters.`);
      warnings.push('Local demonstration: publication writes a "published_report" artifact; nothing is transmitted outside this system.');
      fields.push({ label: 'Audience', value: audience }, { label: 'Source report', value: art ? `${art.title} (${art.id})` : String(p.reportArtifactId ?? 'unknown') });
      if (str(p.note)) fields.push({ label: 'Note', value: str(p.note)! });
      diff.push({ field: 'publication state', before: 'internal report (not published)', after: `published to "${audience}" (local demonstration)` },
        { field: 'artifact kind', before: 'report', after: 'published_report' });
      return { diff, preview: { kind: 'document', title: art ? `PUBLISHED (demo): ${art.title}` : 'Report publication', summary: `Publishes the report${art ? ` "${art.title}"` : ''} to "${audience}".`, fields, ...base, body: body?.text ?? null, warnings } };
    }
    case 'send_external_email': {
      const to = str(p.to) ?? '(missing)'; const cc = strArr(p.cc); const subject = str(p.subject) ?? '(no subject)';
      const msg = cap(str(p.body) ?? '');
      warnings.push('External communication: in a real deployment this message would leave the organisation. In this build it is written to a local outbox only and never delivered.');
      if (msg.truncated) warnings.push(`Preview truncated to ${BODY_CAP} characters.`);
      fields.push({ label: 'To', value: to }, { label: 'Cc', value: cc.join(', ') || '(none)' }, { label: 'Subject', value: subject });
      diff.push({ field: 'outbox', before: null, after: { to, cc, subject } });
      return { diff, preview: { kind: 'email', title: `Email to ${to}`, summary: `Sends "${subject}" to ${to}${cc.length ? ` (cc ${cc.length})` : ''}.`, fields, ...base, body: msg.text, warnings } };
    }
    case 'export_confidential_records': {
      const cols = strArr(p.fields).length ? strArr(p.fields) : EXPORT_DEFAULT_FIELDS;
      const plan = str(p.plan);
      const count = COMPANY.customers.filter((c) => !plan || c.plan === plan).length;
      warnings.push('Classification: confidential. The export is stored locally as a CSV artifact and not transmitted.');
      if (cols.includes('contactEmail')) warnings.push('The export would include contact e-mail addresses (personal data).');
      fields.push({ label: 'Records', value: String(count) }, { label: 'Fields', value: cols.join(', ') }, { label: 'Plan filter', value: plan ?? 'all plans' }, { label: 'Business reason', value: str(p.reason) ?? '(missing)' });
      diff.push({ field: 'exported columns', before: [], after: cols }, { field: 'rows', before: 0, after: count });
      return { diff, preview: { kind: 'export', title: 'Confidential records export', summary: `Exports ${count} customer record(s) with ${cols.length} field(s).`, fields, ...base, recordCount: count, exportFields: cols, warnings } };
    }
    case 'delete_memory': {
      const m = L.memory.get(str(p.memoryId) ?? '');
      if (!m) warnings.push('The memory entry was not found (it may already be deleted).');
      warnings.push('Soft delete: revisions are kept; the entry disappears from search and the knowledge graph.');
      fields.push({ label: 'Memory entry', value: m ? `${m.title} (v${m.version})` : String(p.memoryId ?? 'unknown') });
      if (str(p.reason)) fields.push({ label: 'Reason', value: str(p.reason)! });
      diff.push({ field: 'memory entry', before: m ? { title: m.title, version: m.version, visibility: m.visibility } : null, after: 'deleted (soft)' });
      return { diff, preview: { kind: 'memory_delete', title: `Delete memory${m ? ` "${m.title}"` : ''}`, summary: 'Soft-deletes one shared-memory entry.', fields, ...base, body: m ? cap(m.content).text : null, warnings } };
    }
    default: {
      const ctx = a.context as Record<string, unknown>;
      if (str(ctx.toolDescription)) fields.push({ label: 'Tool', value: str(ctx.toolDescription)! });
      return { diff, preview: { kind: 'generic', title: a.title, summary: `Runs tool "${a.proposedTool}" with the parameters shown.`, fields, ...base, body: JSON.stringify(sanitizePayload(p), null, 2), warnings } };
    }
  }
}

/** Approval rows -> DTOs with run/agent names, preview and diff (batched lookups). */
export async function toApprovalDtos(db: DbOrTx, rows: ApprovalRow[]): Promise<ApprovalDto[]> {
  if (!rows.length) return [];
  const runIds = [...new Set(rows.map((r) => r.runId).filter((x): x is string => !!x))];
  const agentIds = [...new Set(rows.map((r) => r.requestingAgentId).filter((x): x is string => !!x))];
  const params = rows.map((r) => (r.proposedParams ?? {}) as Record<string, unknown>);
  const uuidOnly = (xs: Array<string | null>) => [...new Set(xs.filter((x): x is string => !!x && UUID.safeParse(x).success))];
  const artifactIds = uuidOnly(rows.map((r, i) => (r.proposedTool === 'publish_report' ? str(params[i]!.reportArtifactId) : null)));
  const memoryIds = uuidOnly(rows.map((r, i) => (r.proposedTool === 'delete_memory' ? str(params[i]!.memoryId) : null)));
  const budgetIds = uuidOnly(rows.map((r, i) => (r.kind === 'budget_increase' ? str(params[i]!.budgetId) : null)));
  const L: Lookups = { runs: new Map(), agents: new Map(), artifacts: new Map(), memory: new Map(), budgets: new Map() };
  if (runIds.length) for (const r of await db.select({ id: schema.workflowRuns.id, name: schema.workflowRuns.name }).from(schema.workflowRuns).where(inArray(schema.workflowRuns.id, runIds))) L.runs.set(r.id, r.name);
  if (agentIds.length) for (const r of await db.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(inArray(schema.agents.id, agentIds))) L.agents.set(r.id, r.name);
  if (artifactIds.length) for (const r of await db.select().from(schema.outputArtifacts).where(and(inArray(schema.outputArtifacts.id, artifactIds), eq(schema.outputArtifacts.kind, 'report')))) L.artifacts.set(r.id, r);
  if (memoryIds.length) for (const r of await db.select().from(schema.memoryEntries).where(inArray(schema.memoryEntries.id, memoryIds))) L.memory.set(r.id, r);
  if (budgetIds.length) for (const r of await db.select().from(schema.budgets).where(inArray(schema.budgets.id, budgetIds))) L.budgets.set(r.id, r);

  const now = Date.now();
  return rows.map((a) => {
    const { preview, diff } = buildPreview(a, L);
    return {
      id: a.id, kind: a.kind === 'budget_increase' ? 'budget_increase' : 'tool_call', status: a.status as ApprovalStatus, title: a.title, proposedTool: a.proposedTool,
      proposedParams: sanitizePayload(a.proposedParams), actionHash: a.actionHash, context: sanitizePayload(a.context), riskLevel: a.riskLevel as RiskLevel, riskCategory: a.riskCategory as RiskCategory,
      estimatedCostMicro: a.estimatedCostMicro, affectedResources: a.affectedResources, runId: a.runId, runName: a.runId ? L.runs.get(a.runId) ?? null : null, stepId: a.stepId, taskId: a.taskId,
      requestingAgentId: a.requestingAgentId, requestingAgentName: a.requestingAgentId ? L.agents.get(a.requestingAgentId) ?? null : null,
      decidedBy: a.decidedBy, decisionComment: a.decisionComment, decidedAt: iso(a.decidedAt), consumedAt: iso(a.consumedAt), expiresAt: iso(a.expiresAt), createdAt: a.createdAt.toISOString(),
      waitingMs: Math.max(0, (a.decidedAt ? a.decidedAt.getTime() : now) - a.createdAt.getTime()), preview, diff,
    };
  });
}

const ListQuery = z.object({
  status: z.union([z.enum(['pending', 'history', 'all']), z.enum(APPROVAL_STATUSES)]).default('pending'),
  kind: z.enum(['tool_call', 'budget_increase']).optional(), runId: UUID.optional(), riskLevel: z.enum(RISK_LEVELS).optional(), q: qText, limit: qLimit(50, 200), cursor: qCursor,
});

/** GET /api/approvals?status=pending|history|all|<status>&kind=&runId=&riskLevel=&q= — pending: oldest first; otherwise newest decision first */
export const listApprovals = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const conds = [eq(A.workspaceId, ws.id)];
  if (query.status === 'pending') conds.push(eq(A.status, 'pending'));
  else if (query.status === 'history') conds.push(sql`${A.status} <> 'pending'`);
  else if (query.status !== 'all') conds.push(eq(A.status, query.status));
  if (query.kind) conds.push(eq(A.kind, query.kind));
  if (query.runId) conds.push(eq(A.runId, query.runId));
  if (query.riskLevel) conds.push(eq(A.riskLevel, query.riskLevel));
  if (query.q) conds.push(sql`${A.title} ilike ${`%${likeEscape(query.q)}%`}`);
  const off = decodeOffset(query.cursor);
  const order = query.status === 'pending' ? [asc(A.createdAt), asc(A.id)] : [desc(sql`coalesce(${A.decidedAt}, ${A.createdAt})`), desc(A.id)];
  const rows = await db.select().from(A).where(and(...conds)).orderBy(...order).limit(query.limit + 1).offset(off);
  const [tot] = await db.select({ n: sql<number>`count(*)::int` }).from(A).where(and(...conds));
  return { items: await toApprovalDtos(db, rows.slice(0, query.limit)), nextCursor: rows.length > query.limit ? encodeOffset(off + query.limit) : null, total: Number(tot?.n ?? 0) };
}, { query: ListQuery });

async function approvalRow(db: DbOrTx, wsId: string, id: string): Promise<ApprovalRow> {
  const [a] = await db.select().from(A).where(and(eq(A.id, id), eq(A.workspaceId, wsId)));
  if (!a) throw notFound('approval');
  return a;
}

/** GET /api/approvals/:id */
export const getApproval = withApi(async ({ db, params, workspace }) => {
  const [dto] = await toApprovalDtos(db, [await approvalRow(db, (await workspace()).id, uuidParam(params))]);
  return dto!;
});

/** Runs held in paused_budget by a breach of this budget (their blocked steps are re-queued after an approved increase). */
async function runsBlockedBy(db: Db, budget: { id: string; scope: string; scopeId: string | null }): Promise<string[]> {
  const res = await db.execute(sql`select distinct i.run_id as id from budget_incidents i join workflow_runs r on r.id = i.run_id
    where i.budget_id = ${budget.id} and i.kind = 'breach' and r.status = 'paused_budget'`);
  const ids = new Set((res.rows as Array<{ id: string }>).map((r) => r.id));
  if (budget.scope === 'run' && budget.scopeId) {
    const [r] = await db.select({ s: schema.workflowRuns.status }).from(schema.workflowRuns).where(eq(schema.workflowRuns.id, budget.scopeId));
    if (r?.s === 'paused_budget') ids.add(budget.scopeId);
  }
  return [...ids];
}

/**
 * POST /api/approvals/:id/decision { decision, actionHash, comment? }
 * policy-engine decideApproval (guarded: pending, unexpired, hash must match -> else 409 HASH_MISMATCH) then the engine hand-off:
 * tool_call -> handleApprovalDecision (enqueue the resume job / cancel the run); budget_increase approved -> applyApprovedIncrease
 * + resumeBudgetBlocked for the runs that this budget had paused. Execution of an approved tool happens in the WORKER.
 */
export const decideApprovalRoute = withApi<z.infer<typeof ApprovalDecisionSchema>>(async ({ db, params, body, workspace, principal, log }) => {
  const ws = await workspace(); const id = uuidParam(params);
  await approvalRow(db, ws.id, id);
  const { approval, outcome } = await decideApproval(db, { approvalId: id, decision: body.decision, actionHash: body.actionHash, decidedBy: principal?.label ?? 'operator', comment: body.comment });
  const res: Omit<ApprovalDecisionResponse, 'approval'> = { outcome, action: 'noop' };
  if (approval.kind === 'tool_call') {
    res.action = (await handleApprovalDecision(db, id)).action;
  } else if (approval.kind === 'budget_increase' && outcome === 'approved') {
    try {
      const b = await applyApprovedIncrease(db, id);
      res.action = 'budget_increase_applied'; res.budget = { id: b.id, name: b.name, limitMicro: b.limitMicro };
      res.resumedRuns = [];
      for (const runId of await runsBlockedBy(db, b)) {
        try { res.resumedRuns.push({ runId, ...(await resumeBudgetBlocked(db, runId)) }); }
        catch (e) { log.warn('resume after budget increase failed', { runId, err: e instanceof Error ? e : new Error(String(e)) }); }
      }
    } catch (e) {
      const m = e as { code?: string; message?: string };
      res.applyError = { code: m.code ?? 'APPLY_FAILED', message: m.message ?? 'the approved increase could not be applied' };
      log.warn('approved budget increase could not be applied', { approvalId: id, code: res.applyError.code });
    }
  }
  const [dto] = await toApprovalDtos(db, [await approvalRow(db, ws.id, id)]);
  return { approval: dto!, ...res } satisfies ApprovalDecisionResponse;
}, { body: ApprovalDecisionSchema });
