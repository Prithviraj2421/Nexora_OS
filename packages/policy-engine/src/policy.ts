import { sql, eq, schema, type DbOrTx } from '@nexora/database';
import { RISK_CATEGORIES, type PolicyDecision, type RiskCategory, type ToolDefinition } from '@nexora/contracts';
import { GovernanceError } from './errors';

export type GatedCategory = Exclude<RiskCategory, 'none'>;
export const GATED_CATEGORIES = RISK_CATEGORIES.filter((c): c is GatedCategory => c !== 'none');

export interface WorkspacePolicy {
  /** risk category -> a human must approve every tool call in that category */
  requireApproval: Record<GatedCategory, boolean>;
  approvalTtlMinutes: number;
}
export const MAX_APPROVAL_TTL_MINUTES = 60 * 24 * 14;

export function defaultPolicy(): WorkspacePolicy {
  return {
    requireApproval: Object.fromEntries(GATED_CATEGORIES.map((c) => [c, true])) as Record<GatedCategory, boolean>,
    approvalTtlMinutes: 24 * 60,
  };
}

/** Lenient read: any missing/invalid stored field falls back to the (safe, approval-requiring) default. */
export function normalizePolicy(raw: unknown): WorkspacePolicy {
  const d = defaultPolicy();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const ra = r.requireApproval && typeof r.requireApproval === 'object' ? (r.requireApproval as Record<string, unknown>) : {};
  for (const c of GATED_CATEGORIES) if (typeof ra[c] === 'boolean') d.requireApproval[c] = ra[c] as boolean;
  const ttl = r.approvalTtlMinutes;
  if (typeof ttl === 'number' && Number.isInteger(ttl) && ttl >= 1 && ttl <= MAX_APPROVAL_TTL_MINUTES) d.approvalTtlMinutes = ttl;
  return d;
}

export type PolicyPatch = { requireApproval?: Partial<Record<GatedCategory, boolean>>; approvalTtlMinutes?: number };

/** Strict validation for writes (unknown categories / bad TTL are rejected, never silently dropped). */
function validatePatch(p: PolicyPatch): void {
  if (p.approvalTtlMinutes !== undefined && !(Number.isInteger(p.approvalTtlMinutes) && p.approvalTtlMinutes >= 1 && p.approvalTtlMinutes <= MAX_APPROVAL_TTL_MINUTES))
    throw new GovernanceError('INVALID_POLICY', `approvalTtlMinutes must be an integer between 1 and ${MAX_APPROVAL_TTL_MINUTES}`);
  for (const [k, v] of Object.entries(p.requireApproval ?? {})) {
    if (!(GATED_CATEGORIES as readonly string[]).includes(k)) throw new GovernanceError('INVALID_POLICY', `unknown risk category "${k}"`);
    if (typeof v !== 'boolean') throw new GovernanceError('INVALID_POLICY', `requireApproval.${k} must be boolean`);
  }
}

export async function getPolicy(db: DbOrTx, workspaceId: string): Promise<WorkspacePolicy> {
  const [w] = await db.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  if (!w) throw new GovernanceError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
  return normalizePolicy((w.settings as Record<string, unknown> | null)?.policy);
}

/** Merge-patch the policy. Row-locked read-modify-write; other keys in `settings` are preserved. */
export async function updatePolicy(db: DbOrTx, workspaceId: string, patch: PolicyPatch): Promise<WorkspacePolicy> {
  validatePatch(patch);
  return db.transaction(async (tx) => {
    const [w] = await tx.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)).for('update');
    if (!w) throw new GovernanceError('WORKSPACE_NOT_FOUND', `workspace ${workspaceId} not found`);
    const cur = normalizePolicy((w.settings as Record<string, unknown> | null)?.policy);
    const next: WorkspacePolicy = {
      requireApproval: { ...cur.requireApproval, ...(patch.requireApproval as Partial<Record<GatedCategory, boolean>> | undefined) },
      approvalTtlMinutes: patch.approvalTtlMinutes ?? cur.approvalTtlMinutes,
    };
    await tx.update(schema.workspaces).set({ settings: sql`jsonb_set(coalesce(${schema.workspaces.settings}, '{}'::jsonb), '{policy}', ${JSON.stringify(next)}::jsonb, true)` })
      .where(eq(schema.workspaces.id, workspaceId));
    return next;
  });
}

export interface EvaluateInput {
  workspaceId: string;
  agent: { id: string; status: string; allowedTools: Set<string> };
  tool: ToolDefinition;
  input?: unknown;
  runId?: string | null; stepId?: string | null;
}

/**
 * Deterministic decision. Order: deny (agent not active / tool not allowlisted) > require_approval > allow.
 * Reasons are short, verifiable facts (never model reasoning). `input` is accepted for audit symmetry but never trusted.
 */
export async function evaluate(db: DbOrTx, i: EvaluateInput): Promise<PolicyDecision> {
  if (i.agent.status !== 'active') return { decision: 'deny', reasons: [`agent ${i.agent.id} is ${i.agent.status}, not active`] };
  if (!i.agent.allowedTools.has(i.tool.name)) return { decision: 'deny', reasons: [`tool "${i.tool.name}" is not in the agent's allowlist`] };

  const reasons: string[] = [];
  if (i.tool.requiresApprovalByDefault) reasons.push(`tool "${i.tool.name}" requires approval by default`);
  if (i.tool.riskCategory !== 'none') {
    const policy = await getPolicy(db, i.workspaceId);
    if (policy.requireApproval[i.tool.riskCategory]) reasons.push(`workspace policy requires approval for risk category "${i.tool.riskCategory}"`);
  }
  if (reasons.length) return { decision: 'require_approval', reasons, riskLevel: i.tool.risk, riskCategory: i.tool.riskCategory };
  return { decision: 'allow', reasons: [`tool "${i.tool.name}" is allowlisted, risk ${i.tool.risk}/${i.tool.riskCategory}, no approval required`] };
}
