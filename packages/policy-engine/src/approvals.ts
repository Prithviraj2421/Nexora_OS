import { and, eq, isNull, lte, isNotNull, sql, schema, appendEvent, type DbOrTx, type ApprovalRequest } from '@nexora/database';
import { sanitizePayload, type EventType, type RiskCategory, type RiskLevel } from '@nexora/contracts';
import { GovernanceError } from './errors';
import { computeActionHash } from './hash';
import { getPolicy } from './policy';

export type ApprovalKind = 'tool_call' | 'budget_increase';
export type DecisionKind = 'approve' | 'reject' | 'request_changes' | 'cancel_run';
export type ApprovalOutcome = 'approved' | 'rejected' | 'changes_requested' | 'cancelled';

const DECISIONS: Record<DecisionKind, { status: ApprovalOutcome; event: EventType }> = {
  approve: { status: 'approved', event: 'APPROVAL_GRANTED' },
  reject: { status: 'rejected', event: 'APPROVAL_REJECTED' },
  request_changes: { status: 'changes_requested', event: 'APPROVAL_CHANGES_REQUESTED' },
  // contracts has no APPROVAL_CANCELLED event type: cancel_run is recorded as APPROVAL_REJECTED with payload.cancelRun = true
  cancel_run: { status: 'cancelled', event: 'APPROVAL_REJECTED' },
};

export interface CreateApprovalInput {
  workspaceId: string; kind?: ApprovalKind;
  runId?: string | null; stepId?: string | null; taskId?: string | null; requestingAgentId?: string | null;
  title: string; tool: string; params: Record<string, unknown>;
  riskLevel: RiskLevel; riskCategory: RiskCategory;
  context?: Record<string, unknown>; affectedResources?: string[]; estimatedCostMicro?: number;
  /** explicit expiry; otherwise now + workspace policy approvalTtlMinutes */
  expiresAt?: Date; now?: Date;
}

/**
 * Creates a pending approval (hash computed server-side). Idempotent: if an identical pending approval already exists for
 * (workspace, run, step, hash) it is returned unchanged and no second event is appended.
 */
export async function createApproval(db: DbOrTx, input: CreateApprovalInput): Promise<ApprovalRequest> {
  if (!input.title.trim()) throw new GovernanceError('INVALID_INPUT', 'title is required');
  if (!input.tool) throw new GovernanceError('INVALID_INPUT', 'tool is required');
  const est = input.estimatedCostMicro ?? 0;
  if (!Number.isSafeInteger(est) || est < 0) throw new GovernanceError('INVALID_INPUT', 'estimatedCostMicro must be a non-negative integer');
  const kind = input.kind ?? 'tool_call';
  const runId = input.runId ?? null; const stepId = input.stepId ?? null;
  const actionHash = computeActionHash({ kind, runId, stepId, tool: input.tool, params: input.params });

  return db.transaction(async (tx) => {
    // serialises identical requests (also covers run/step = NULL where the partial unique index cannot help)
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`approval:${input.workspaceId}:${actionHash}:${runId ?? ''}:${stepId ?? ''}`})::bigint)`);
    const [existing] = await tx.select().from(schema.approvalRequests).where(and(
      eq(schema.approvalRequests.workspaceId, input.workspaceId), eq(schema.approvalRequests.status, 'pending'),
      eq(schema.approvalRequests.actionHash, actionHash),
      runId ? eq(schema.approvalRequests.runId, runId) : isNull(schema.approvalRequests.runId),
      stepId ? eq(schema.approvalRequests.stepId, stepId) : isNull(schema.approvalRequests.stepId)));
    if (existing) return existing;

    const now = input.now ?? new Date();
    const expiresAt = input.expiresAt ?? new Date(now.getTime() + (await getPolicy(tx, input.workspaceId)).approvalTtlMinutes * 60_000);
    const [row] = await tx.insert(schema.approvalRequests).values({
      workspaceId: input.workspaceId, kind, runId, stepId, taskId: input.taskId ?? null, requestingAgentId: input.requestingAgentId ?? null,
      title: input.title, proposedTool: input.tool, proposedParams: input.params, actionHash,
      context: sanitizePayload(input.context ?? {}), riskLevel: input.riskLevel, riskCategory: input.riskCategory,
      estimatedCostMicro: est, affectedResources: input.affectedResources ?? [], expiresAt,
    }).returning();
    await appendEvent(tx, input.workspaceId, {
      type: 'APPROVAL_REQUESTED', runId, stepId, taskId: input.taskId ?? null, agentId: input.requestingAgentId ?? null,
      payload: { approvalId: row!.id, tool: input.tool, title: input.title, riskLevel: input.riskLevel, riskCategory: input.riskCategory, actionHash, kind, expiresAt: expiresAt.toISOString() },
    }, { simulated: false });
    return row!;
  });
}

export interface DecideInput { approvalId: string; decision: DecisionKind; actionHash: string; decidedBy: string; comment?: string; now?: Date }

/**
 * Guarded decision in ONE transaction: row locked FOR UPDATE; must be pending, unexpired, and the supplied hash must equal the
 * stored hash. Any failure throws a GovernanceError and leaves the database untouched (an approval found past its expiry is
 * transitioned to 'expired' + APPROVAL_EXPIRED before APPROVAL_EXPIRED is thrown).
 */
export async function decideApproval(db: DbOrTx, i: DecideInput): Promise<{ approval: ApprovalRequest; outcome: ApprovalOutcome }> {
  const map = DECISIONS[i.decision];
  if (!map) throw new GovernanceError('INVALID_INPUT', `unknown decision "${String(i.decision)}"`);
  if (!i.decidedBy?.trim()) throw new GovernanceError('INVALID_INPUT', 'decidedBy is required');
  const now = i.now ?? new Date();

  const result = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, i.approvalId)).for('update');
    if (!a) return { error: new GovernanceError('APPROVAL_NOT_FOUND', `approval ${i.approvalId} not found`) };
    if (a.status !== 'pending') return { error: new GovernanceError('APPROVAL_NOT_PENDING', `approval is already ${a.status}`, { status: a.status }) };
    if (typeof i.actionHash !== 'string' || i.actionHash !== a.actionHash)
      return { error: new GovernanceError('HASH_MISMATCH', 'supplied action hash does not match the proposed operation; nothing was changed') };

    const envelope = { runId: a.runId, stepId: a.stepId, taskId: a.taskId, agentId: a.requestingAgentId };
    if (a.expiresAt && a.expiresAt.getTime() <= now.getTime()) {
      const [x] = await tx.update(schema.approvalRequests).set({ status: 'expired', decidedBy: 'system', decidedAt: now, decisionComment: 'expired before a decision was made' })
        .where(eq(schema.approvalRequests.id, a.id)).returning();
      await appendEvent(tx, a.workspaceId, { type: 'APPROVAL_EXPIRED', ...envelope, payload: { approvalId: a.id, decidedBy: 'system' } }, { simulated: false });
      return { error: new GovernanceError('APPROVAL_EXPIRED', 'approval expired before it was decided', { expiresAt: x!.expiresAt?.toISOString() }) };
    }

    const [row] = await tx.update(schema.approvalRequests)
      .set({ status: map.status, decidedBy: i.decidedBy, decisionComment: i.comment ?? null, decidedAt: now })
      .where(and(eq(schema.approvalRequests.id, a.id), eq(schema.approvalRequests.status, 'pending'))).returning();
    if (!row) return { error: new GovernanceError('APPROVAL_NOT_PENDING', 'approval was decided concurrently') };
    await appendEvent(tx, a.workspaceId, {
      type: map.event, ...envelope,
      payload: { approvalId: a.id, decidedBy: i.decidedBy, decision: i.decision, ...(i.comment ? { comment: i.comment } : {}), ...(i.decision === 'cancel_run' ? { cancelRun: true } : {}) },
    }, { simulated: false });
    return { ok: { approval: row, outcome: map.status } };
  });
  if ('error' in result) throw result.error;
  return result.ok;
}

/**
 * Replay guard: atomically marks an approved approval as consumed. Returns true for exactly one caller; false when it was
 * already consumed, not approved, or the hash differs (i.e. the operation about to run is not the one that was approved).
 */
export async function consumeApproval(db: DbOrTx, approvalId: string, expectedHash: string): Promise<boolean> {
  const rows = await db.update(schema.approvalRequests).set({ consumedAt: sql`now()` })
    .where(and(eq(schema.approvalRequests.id, approvalId), eq(schema.approvalRequests.status, 'approved'),
      isNull(schema.approvalRequests.consumedAt), eq(schema.approvalRequests.actionHash, expectedHash)))
    .returning({ id: schema.approvalRequests.id });
  return rows.length === 1;
}

/** Marks every pending approval whose expiry has passed as expired (+ APPROVAL_EXPIRED events). Returns the count. */
export async function expirePending(db: DbOrTx, now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx.update(schema.approvalRequests)
      .set({ status: 'expired', decidedBy: 'system', decidedAt: now, decisionComment: 'expired before a decision was made' })
      .where(and(eq(schema.approvalRequests.status, 'pending'), isNotNull(schema.approvalRequests.expiresAt), lte(schema.approvalRequests.expiresAt, now)))
      .returning();
    for (const a of rows) {
      await appendEvent(tx, a.workspaceId, { type: 'APPROVAL_EXPIRED', runId: a.runId, stepId: a.stepId, taskId: a.taskId, agentId: a.requestingAgentId,
        payload: { approvalId: a.id, decidedBy: 'system' } }, { simulated: false });
    }
    return rows.length;
  });
}
