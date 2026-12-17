import { appendEvent, outputArtifacts, type DbOrTx } from '@nexora/database';
import type { ToolContext } from '@nexora/contracts';

export const ARTIFACT_KINDS = ['report', 'draft_notification', 'outbox_email', 'published_report', 'export'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export interface NewArtifact { kind: ArtifactKind; title: string; content: string; mimeType?: string; metadata?: Record<string, unknown> }
export interface CreatedArtifact { id: string; kind: ArtifactKind; title: string; simulated: boolean }

/**
 * Insert an output_artifacts row and append ARTIFACT_CREATED in the SAME transaction. `simulated` is stamped from ctx.simulated
 * (never from tool input), so a simulated run can never produce an artifact that claims to be real.
 * If the tool call was aborted (timeout/cancel) before we reach the write, nothing is written.
 */
export async function createArtifact(
  db: DbOrTx,
  ctx: Pick<ToolContext, 'workspaceId' | 'runId' | 'stepId' | 'taskId' | 'agentId' | 'simulated' | 'signal'>,
  a: NewArtifact,
): Promise<CreatedArtifact> {
  return db.transaction(async (tx) => {
    ctx.signal?.throwIfAborted();
    const [row] = await tx.insert(outputArtifacts).values({
      workspaceId: ctx.workspaceId, runId: ctx.runId, stepId: ctx.stepId, taskId: ctx.taskId, agentId: ctx.agentId,
      kind: a.kind, title: a.title, mimeType: a.mimeType ?? 'text/markdown', content: a.content,
      metadata: { ...(a.metadata ?? {}), simulated: ctx.simulated }, simulated: ctx.simulated,
    }).returning({ id: outputArtifacts.id });
    await appendEvent(tx, ctx.workspaceId, {
      type: 'ARTIFACT_CREATED', runId: ctx.runId, agentId: ctx.agentId, taskId: ctx.taskId, stepId: ctx.stepId,
      payload: { artifactId: row!.id, kind: a.kind, title: a.title },
    }, { simulated: ctx.simulated });
    return { id: row!.id, kind: a.kind, title: a.title, simulated: ctx.simulated };
  });
}
