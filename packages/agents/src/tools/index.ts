import type { ToolContext, ToolDefinition, ToolSpec } from '@nexora/contracts';
import { sql, toolDefinitions, type DbOrTx } from '@nexora/database';
import {
  calculateTool, createDraftNotificationTool, deleteMemoryTool, exportConfidentialRecordsTool, generateReportTool, publishReportTool,
  readDocumentTool, requestApprovalTool, searchCompanyDataTool, sendExternalEmailTool, writeMemoryTool,
} from './definitions';
import { toJsonSchema } from './json-schema';

export { toJsonSchema } from './json-schema';
export { createArtifact, ARTIFACT_KINDS, type ArtifactKind, type NewArtifact, type CreatedArtifact } from './artifacts';
export { calculate, CalculateInputSchema, CalculateOutputSchema, type CalculateInput, type CalculateOutput } from './calc';
export { searchCompanyData, DATASETS, type Dataset, type SearchResult } from './company-search';

/** Mutable on purpose (tests register fake tools); production code only reads it. */
export const TOOL_REGISTRY = new Map<string, ToolDefinition>(
  [
    searchCompanyDataTool, readDocumentTool, writeMemoryTool, calculateTool, generateReportTool, createDraftNotificationTool,
    requestApprovalTool, publishReportTool, sendExternalEmailTool, exportConfidentialRecordsTool, deleteMemoryTool,
  ].map((t) => [t.name, t]),
);

export const getTool = (name: string): ToolDefinition | undefined => TOOL_REGISTRY.get(name);

/** accepts plain names or "tool:<name>" permission strings */
const normalise = (s: string) => (s.startsWith('tool:') ? s.slice(5) : s);

/** Specs for the model: only tools in `allowed`, in registry order. Unknown names are ignored (never invented). */
export function listToolSpecs(allowed: string[]): ToolSpec[] {
  const set = new Set(allowed.map(normalise));
  const out: ToolSpec[] = [];
  for (const t of TOOL_REGISTRY.values()) {
    if (!set.has(t.name)) continue;
    out.push({
      name: t.name,
      description: t.requiresApprovalByDefault ? `${t.description} [Needs human approval before it runs.]` : t.description,
      inputJsonSchema: toJsonSchema(t.inputSchema),
    });
  }
  return out;
}

export type ToolErrorCode = 'unknown_tool' | 'invalid_input' | 'invalid_output' | 'timeout' | 'aborted' | 'handler_error';
export type ToolResult =
  | { ok: true; output: unknown; durationMs: number }
  | { ok: false; error: string; code: ToolErrorCode; durationMs: number };

export interface ExecuteToolInput {
  tool: string; input: unknown;
  /** `db` is injected from the first argument of executeTool; callers may omit it */
  ctx: Omit<ToolContext, 'db'> & { db?: unknown };
}

const fmtIssues = (e: { issues: Array<{ path: PropertyKey[]; message: string }> }) =>
  e.issues.slice(0, 8).map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`).join('; ');

/**
 * Validate -> run with timeout -> validate output. NEVER throws. Performs NO authorisation or approval check: the orchestrator must
 * have called the policy engine (and consumed any approval) first.
 *
 * Timeout semantics: the handler's AbortSignal is aborted and the caller gets `code:'timeout'` immediately. Handlers that write
 * check the signal inside their transaction before committing (see createArtifact), so a timed-out call does not commit late;
 * a handler that ignores the signal may still finish in the background, which is why side-effecting tools are kept short.
 */
export async function executeTool(db: DbOrTx, req: ExecuteToolInput): Promise<ToolResult> {
  const started = Date.now();
  const fail = (code: ToolErrorCode, error: string): ToolResult => ({ ok: false, code, error, durationMs: Date.now() - started });
  try {
    const def = TOOL_REGISTRY.get(req.tool);
    if (!def) return fail('unknown_tool', `unknown tool: ${String(req.tool).slice(0, 80)}`);
    const parsed = def.inputSchema.safeParse(req.input);
    if (!parsed.success) return fail('invalid_input', `invalid input for ${def.name}: ${fmtIssues(parsed.error)}`);
    if (req.ctx.signal?.aborted) return fail('aborted', 'aborted before start');

    const ac = new AbortController();
    const signal = req.ctx.signal ? AbortSignal.any([req.ctx.signal, ac.signal]) : ac.signal;
    let timer: ReturnType<typeof setTimeout> | undefined; let onAbort: (() => void) | undefined;
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ac.abort(new Error('tool timeout')); reject(Object.assign(new Error(`tool ${def.name} timed out after ${def.timeoutMs}ms`), { toolCode: 'timeout' })); }, def.timeoutMs);
      onAbort = () => reject(Object.assign(new Error('aborted by caller'), { toolCode: 'aborted' }));
      req.ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
    guard.catch(() => undefined);
    const run = (async () => def.handler(parsed.data, { ...req.ctx, db, signal }))();
    run.catch(() => undefined); // a handler that loses the race must not become an unhandled rejection
    let raw: unknown;
    try { raw = await Promise.race([run, guard]); }
    catch (e) {
      const code = (e as { toolCode?: ToolErrorCode }).toolCode;
      if (code) return fail(code, (e as Error).message);
      return fail('handler_error', `${def.name} failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { if (timer) clearTimeout(timer); if (onAbort) req.ctx.signal?.removeEventListener('abort', onAbort); }

    const out = def.outputSchema.safeParse(raw);
    if (!out.success) return fail('invalid_output', `${def.name} produced invalid output: ${fmtIssues(out.error)}`);
    return { ok: true, output: out.data, durationMs: Date.now() - started };
  } catch (e) {
    return fail('handler_error', e instanceof Error ? e.message : String(e));
  }
}

/** Upsert tool_definitions rows (the DB mirror used by the UI and agent_tool_permissions FK). Idempotent. */
export async function syncToolDefinitions(db: DbOrTx): Promise<void> {
  const rows = [...TOOL_REGISTRY.values()].map((t) => ({
    name: t.name, description: t.description, permission: t.permission, risk: t.risk, riskCategory: t.riskCategory, sideEffect: t.sideEffect,
    timeoutMs: t.timeoutMs, costMicro: t.costMicro, requiresApprovalByDefault: t.requiresApprovalByDefault, inputJsonSchema: toJsonSchema(t.inputSchema),
  }));
  await db.insert(toolDefinitions).values(rows).onConflictDoUpdate({
    target: toolDefinitions.name,
    set: {
      description: sql`excluded.description`, permission: sql`excluded.permission`, risk: sql`excluded.risk`, riskCategory: sql`excluded.risk_category`,
      sideEffect: sql`excluded.side_effect`, timeoutMs: sql`excluded.timeout_ms`, costMicro: sql`excluded.cost_micro`,
      requiresApprovalByDefault: sql`excluded.requires_approval_by_default`, inputJsonSchema: sql`excluded.input_json_schema`,
    },
  });
}
