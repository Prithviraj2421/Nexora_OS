import { eq, schema } from '@nexora/database';
import { TEAM_TEMPLATES, installTemplate, listTemplates, templateScenarioKey } from '@nexora/agents';
import type { TemplateDto, TemplateInstallResponse } from '../../api-types';
import { notFound } from '../errors';
import { created } from '../http';
import { withApi } from '../with-api';

/** GET /api/templates — team templates; `installed` = all of the template's workflows already exist in this workspace */
export const listTemplatesRoute = withApi(async ({ db, workspace }) => {
  const ws = await workspace();
  const keys = new Set((await db.select({ k: schema.workflows.scenarioKey }).from(schema.workflows).where(eq(schema.workflows.workspaceId, ws.id))).map((r) => r.k));
  const items: TemplateDto[] = listTemplates().map((t) => ({ ...t, installed: t.workflows.length > 0 && t.workflows.every((w) => keys.has(templateScenarioKey(t.key, w.key))) }));
  return { items, nextCursor: null, total: items.length };
});

/** POST /api/templates/:key/install — idempotent (re-installing creates nothing new: created=false) */
export const installTemplateRoute = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace();
  const key = params.key ?? '';
  if (!Object.prototype.hasOwnProperty.call(TEAM_TEMPLATES, key)) throw notFound('template');
  const r = await installTemplate(db, ws.id, key);
  const out: TemplateInstallResponse = { ...r };
  return r.created ? created(out) : out;
});
