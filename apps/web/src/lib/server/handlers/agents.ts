import { z } from 'zod';
import {
  AgentInputSchema, AgentStatus, type AgentStatus as AgentStatusT,
} from '@nexora/contracts';
import { eq, schema } from '@nexora/database';
import { cloneAgent, createAgent, getAgentWithMetrics, listAgentsWithMetrics, setAgentStatus, updateAgent, TOOL_REGISTRY, toJsonSchema, type AgentWithMetrics } from '@nexora/agents';
import type { ToolDto } from '../../api-types';
import { HttpError, notFound } from '../errors';
import { created, paginateArray, qBool, qCursor, qLimit, uuidParam } from '../http';
import { withApi } from '../with-api';

async function ownedAgent(db: Parameters<typeof getAgentWithMetrics>[0], wsId: string, id: string): Promise<AgentWithMetrics> {
  const [row] = await db.select({ ws: schema.agents.workspaceId }).from(schema.agents).where(eq(schema.agents.id, id));
  if (!row || row.ws !== wsId) throw notFound('agent');
  return getAgentWithMetrics(db, id);
}

const ListQuery = z.object({ status: AgentStatus.optional(), includeArchived: qBool, limit: qLimit(200, 500), cursor: qCursor });

/** GET /api/agents */
export const listAgents = withApi<undefined, z.infer<typeof ListQuery>>(async ({ db, query, workspace }) => {
  const ws = await workspace();
  const rows = await listAgentsWithMetrics(db, ws.id, { status: query.status, includeArchived: query.includeArchived });
  return paginateArray(rows, query.limit, query.cursor);
}, { query: ListQuery });

/** POST /api/agents */
export const postAgent = withApi<z.infer<typeof AgentInputSchema>>(async ({ db, body, workspace }) => {
  const ws = await workspace();
  const a = await createAgent(db, ws.id, body);
  return created(await getAgentWithMetrics(db, a.id));
}, { body: AgentInputSchema });

/** GET /api/agents/:id */
export const getAgent = withApi(async ({ db, params, workspace }) => ownedAgent(db, (await workspace()).id, uuidParam(params)));

const PatchBody = z.record(z.string(), z.unknown()).refine((v) => Object.keys(v).length > 0, 'at least one field is required');

/** PATCH /api/agents/:id — only the fields present change (no defaults are re-applied). */
export const patchAgent = withApi<Record<string, unknown>>(async ({ db, params, body, workspace }) => {
  const id = uuidParam(params);
  await ownedAgent(db, (await workspace()).id, id);
  await updateAgent(db, id, body);
  return getAgentWithMetrics(db, id);
}, { body: PatchBody });

const ACTIONS: Record<string, AgentStatusT | 'clone'> = { clone: 'clone', activate: 'active', disable: 'disabled', archive: 'archived' };

/** POST /api/agents/:id/(clone|activate|disable|archive) */
export const agentAction = withApi(async ({ db, params, workspace }) => {
  const id = uuidParam(params);
  const action = ACTIONS[params.action ?? ''];
  if (!action) throw new HttpError(404, 'NOT_FOUND', `unknown agent action "${params.action}"`);
  await ownedAgent(db, (await workspace()).id, id);
  if (action === 'clone') { const c = await cloneAgent(db, id); return created(await getAgentWithMetrics(db, c.id)); }
  await setAgentStatus(db, id, action);
  return getAgentWithMetrics(db, id);
});

/** GET /api/tools — the tool registry (risk metadata drives the approval UI). */
export const listTools = withApi(async () => {
  const items: ToolDto[] = [...TOOL_REGISTRY.values()].map((t) => ({
    name: t.name, description: t.description, permission: t.permission, risk: t.risk, riskCategory: t.riskCategory, sideEffect: t.sideEffect, costMicro: t.costMicro,
    timeoutMs: t.timeoutMs, requiresApprovalByDefault: t.requiresApprovalByDefault, inputJsonSchema: toJsonSchema(t.inputSchema),
  }));
  return { items, nextCursor: null, total: items.length };
});
