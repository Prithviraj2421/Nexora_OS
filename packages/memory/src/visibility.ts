import { and, eq, or, sql } from '@nexora/database';
import { memoryEntries as m } from '@nexora/database';
import type { MemoryCtx, MemoryEntryRow } from './types';

/**
 * Read rules (also enforced in SQL by `visibleTo`; the two MUST agree — covered by tests):
 *  - operator (no ctx.agentId): everything in the workspace
 *  - workspace: everyone          - agents: any agent            - private: the author agent only
 *  - restricted: the author agent + agents listed in allowedAgentIds
 */
export function canRead(e: Pick<MemoryEntryRow, 'workspaceId' | 'visibility' | 'authorAgentId' | 'allowedAgentIds'>, ctx: MemoryCtx): boolean {
  if (e.workspaceId !== ctx.workspaceId) return false;
  if (!ctx.agentId) return true;
  switch (e.visibility) {
    case 'workspace': case 'agents': return true;
    case 'private': return e.authorAgentId === ctx.agentId;
    case 'restricted': return e.authorAgentId === ctx.agentId || (e.allowedAgentIds ?? []).includes(ctx.agentId);
    default: return false;
  }
}

/** Write rule: operators any entry; the author; any agent for shared (workspace/agents) entries; allowed agents of restricted entries. */
export function canWrite(e: Pick<MemoryEntryRow, 'workspaceId' | 'visibility' | 'authorAgentId' | 'allowedAgentIds'>, ctx: MemoryCtx): boolean {
  return canRead(e, ctx);
}
/** Delete rule: operators or the author agent only (shared entries cannot be deleted by arbitrary agents). */
export function canDelete(e: Pick<MemoryEntryRow, 'workspaceId' | 'authorAgentId'>, ctx: MemoryCtx): boolean {
  if (e.workspaceId !== ctx.workspaceId) return false;
  return !ctx.agentId || e.authorAgentId === ctx.agentId;
}

type SQL = ReturnType<typeof sql>;
export function visibleTo(ctx: MemoryCtx): SQL {
  const ws = eq(m.workspaceId, ctx.workspaceId);
  if (!ctx.agentId) return ws;
  const me = JSON.stringify([ctx.agentId]);
  return and(ws, or(
    eq(m.visibility, 'workspace'),
    eq(m.visibility, 'agents'),
    and(eq(m.visibility, 'private'), eq(m.authorAgentId, ctx.agentId)),
    and(eq(m.visibility, 'restricted'), or(eq(m.authorAgentId, ctx.agentId), sql`${m.allowedAgentIds} @> ${me}::jsonb`)),
  ))!;
}
