import { and, desc, eq, schema, type DbOrTx } from '@nexora/database';
import type { ToolDefinition } from '@nexora/contracts';
import { isObj } from './util';

/**
 * Tool input preparation: ONE place that turns raw (untrusted / template-produced) input into the exact, schema-validated
 * parameters that will be hashed into an approval and executed.
 *
 * Compatibility layer (documented deviation): the deterministic SimulationProvider and the seeded team templates were written
 * against slightly different tool input shapes than the tools package finally exposed. For SIMULATED runs (and for workflow
 * nodes, which are operator-authored) we map the known shapes onto the real schema BEFORE validation:
 *   generate_report   {content}            -> {markdown}
 *   calculate         {operation, values}  -> {op, ...}   (growth_pct with values[a,b] -> from/to)
 *   publish_report    no reportArtifactId  -> the most recent 'report' artifact of THIS run
 * A live model never gets these aliases: it must satisfy the published JSON schema.
 */

export type PreparedInput = { ok: true; input: Record<string, unknown> } | { ok: false; error: string };

/** Fields of a tool input that the platform fills in at run time, so static validation (preflight) must not demand them. */
export const RUNTIME_RESOLVED_FIELDS: Record<string, string[]> = { publish_report: ['reportArtifactId'] };

function fmtIssues(e: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  return e.issues.slice(0, 6).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ');
}

export function applyAliases(tool: string, input: Record<string, unknown>): Record<string, unknown> {
  const o = { ...input };
  if (tool === 'generate_report' && o.markdown === undefined && typeof o.content === 'string') { o.markdown = o.content; delete o.content; delete o.format; }
  if (tool === 'calculate' && o.op === undefined && typeof o.operation === 'string') {
    const op = o.operation; const values = Array.isArray(o.values) ? o.values : undefined;
    for (const k of Object.keys(o)) delete o[k];
    o.op = op;
    if (op === 'growth_pct' && values && values.length >= 2) { o.from = values[0]; o.to = values[values.length - 1]; }
    else if (values) o.values = values;
  }
  return o;
}

export async function latestRunReportId(db: DbOrTx, runId: string): Promise<string | null> {
  const [a] = await db.select({ id: schema.outputArtifacts.id }).from(schema.outputArtifacts)
    .where(and(eq(schema.outputArtifacts.runId, runId), eq(schema.outputArtifacts.kind, 'report')))
    .orderBy(desc(schema.outputArtifacts.createdAt), desc(schema.outputArtifacts.id)).limit(1);
  return a?.id ?? null;
}

export interface PrepareOptions { runId: string; /** apply compatibility aliases + run-level reference defaults */ lenient: boolean }

export async function prepareToolInput(db: DbOrTx, def: ToolDefinition, raw: unknown, o: PrepareOptions): Promise<PreparedInput> {
  if (!isObj(raw)) return { ok: false, error: `tool input for ${def.name} must be a JSON object` };
  let input: Record<string, unknown> = raw;
  if (o.lenient) {
    input = applyAliases(def.name, input);
    if (def.name === 'publish_report' && input.reportArtifactId === undefined) {
      const id = await latestRunReportId(db, o.runId);
      if (!id) return { ok: false, error: 'publish_report needs a report: no report artifact exists in this run yet (run generate_report first)' };
      input = { ...input, reportArtifactId: id };
    }
  }
  const parsed = def.inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: `invalid input for ${def.name}: ${fmtIssues(parsed.error)}` };
  return { ok: true, input: parsed.data as Record<string, unknown> };
}
