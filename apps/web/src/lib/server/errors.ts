import { ZodError } from 'zod';
import type { ApiError } from '@nexora/contracts';

/** An error whose status/code/message are SAFE to show to the client. Everything else is mapped or becomes a generic 500. */
export class HttpError extends Error {
  constructor(
    public readonly status: number, public readonly code: string, message: string,
    public readonly details?: unknown, public readonly headers?: Record<string, string>,
  ) { super(message); this.name = 'HttpError'; }
}

export const badRequest = (code: string, message: string, details?: unknown) => new HttpError(400, code, message, details);
export const notFound = (what: string) => new HttpError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown) => new HttpError(409, code, message, details);
export const unprocessable = (code: string, message: string, details?: unknown) => new HttpError(422, code, message, details);

export interface MappedError { status: number; body: ApiError; headers?: Record<string, string>; log: 'none' | 'warn' | 'error' }

const named = (e: unknown, name: string): e is Error & { code?: string; details?: unknown } => e instanceof Error && e.name === name;

/** Postgres error code + the whole message chain (drizzle wraps the driver error in `cause`). */
export function pgInfo(e: unknown): { code?: string; text: string; constraint?: string } {
  let code: string | undefined; let text = ''; let constraint: string | undefined;
  let x: unknown = e; let guard = 0;
  while (x && guard++ < 8) {
    const o = x as { code?: unknown; message?: unknown; constraint?: unknown; cause?: unknown };
    if (!code && typeof o.code === 'string' && /^[0-9A-Z]{5}$/.test(o.code)) code = o.code;
    if (!constraint && typeof o.constraint === 'string') constraint = o.constraint;
    if (typeof o.message === 'string') text += ` ${o.message}`;
    x = o.cause;
  }
  return { code, text, constraint };
}

const err = (status: number, code: string, message: string, details?: unknown, log: MappedError['log'] = 'none'): MappedError =>
  ({ status, body: { error: { code, message, ...(details !== undefined ? { details } : {}) } }, log });

const ORCH_STATUS: Record<string, number> = {
  NOT_FOUND: 404, INVALID_INPUT: 400, INVALID_STATE: 409, PREFLIGHT_FAILED: 422, WORKFLOW_INVALID: 422,
  PROVIDER_UNAVAILABLE: 409, RECOVERY_REFUSED: 409, TASK_INVALID: 422, IMPORT_INVALID: 422,
};
const GOV_STATUS: Record<string, number> = {
  APPROVAL_NOT_FOUND: 404, APPROVAL_NOT_PENDING: 409, HASH_MISMATCH: 409, APPROVAL_EXPIRED: 409, APPROVAL_NOT_APPLICABLE: 409,
  INVALID_POLICY: 400, INVALID_INPUT: 400, WORKSPACE_NOT_FOUND: 404,
};
const BUDGET_STATUS: Record<string, number> = {
  UNKNOWN_MODEL_PRICING: 409, NO_APPLICABLE_BUDGET: 409, RESERVATION_NOT_FOUND: 404, RESERVATION_CLOSED: 409,
  BUDGET_NOT_FOUND: 404, INVALID_INCREASE: 422, INVALID_INPUT: 400,
};
const AGENT_STATUS: Record<string, number> = {
  VALIDATION: 400, DUPLICATE_NAME: 409, UNKNOWN_TOOL: 422, NOT_FOUND: 404, INVALID_TRANSITION: 409, ARCHIVED: 409, BUDGET_BELOW_USAGE: 409,
};
const MEMORY_STATUS: Record<string, [number, string]> = {
  not_found: [404, 'NOT_FOUND'], forbidden: [403, 'FORBIDDEN'], version_conflict: [409, 'VERSION_CONFLICT'], invalid: [400, 'INVALID_INPUT'],
};

/** Typed domain errors, DB constraint violations and validation errors -> stable HTTP status + code. Never leaks stacks or SQL. */
export function mapError(e: unknown): MappedError {
  if (e instanceof HttpError) return { status: e.status, body: { error: { code: e.code, message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) } }, headers: e.headers, log: e.status >= 500 ? 'error' : 'none' };
  if (e instanceof ZodError) return err(400, 'VALIDATION_ERROR', 'request validation failed', zodDetails(e));

  if (named(e, 'PreflightFailedError')) return err(422, 'PREFLIGHT_FAILED', e.message, { report: (e as unknown as { report: unknown }).report });
  if (named(e, 'WorkflowValidationError')) return err(422, 'WORKFLOW_INVALID', e.message, { issues: (e as unknown as { issues: unknown }).issues });
  if (named(e, 'OrchestrationError')) return err(ORCH_STATUS[e.code ?? ''] ?? 400, e.code ?? 'ORCHESTRATION_ERROR', e.message, e.details);
  if (named(e, 'GovernanceError')) return err(GOV_STATUS[e.code ?? ''] ?? 400, e.code ?? 'GOVERNANCE_ERROR', e.message, e.details);
  if (named(e, 'BudgetError')) return err(BUDGET_STATUS[e.code ?? ''] ?? 400, e.code ?? 'BUDGET_ERROR', e.message, e.details);
  if (named(e, 'AgentServiceError')) return err(AGENT_STATUS[e.code ?? ''] ?? 400, e.code === 'VALIDATION' ? 'VALIDATION_ERROR' : (e.code ?? 'AGENT_ERROR'), e.message, e.details);
  if (named(e, 'MemoryError')) { const [s, c] = MEMORY_STATUS[e.code ?? ''] ?? [400, 'INVALID_INPUT']; return err(s, c, e.message, e.details); }
  if (named(e, 'ScheduleValidationError')) return err(/not found/i.test(e.message) ? 404 : 400, /not found/i.test(e.message) ? 'NOT_FOUND' : 'INVALID_SCHEDULE', e.message);
  if (named(e, 'CronError')) return err(400, 'INVALID_SCHEDULE', e.message);
  if (named(e, 'DemoResetError')) {
    const c = (e as unknown as { code?: string }).code;
    return err(c === 'NOT_SEEDED' ? 503 : 409, c === 'NOT_SEEDED' ? 'NOT_SEEDED' : c === 'PRIVILEGE_REQUIRED' ? 'DEMO_RESET_PRIVILEGE' : 'DEMO_RESET_FAILED', e.message, undefined, c === 'PRIVILEGE_REQUIRED' ? 'warn' : 'none');
  }
  if (named(e, 'DemoSeedError')) return err(503, 'NOT_SEEDED', e.message);

  const pg = pgInfo(e);
  if (pg.code) {
    const t = pg.text;
    if (/illegal task transition/i.test(t)) return err(409, 'ILLEGAL_TASK_TRANSITION', 'that task status change is not allowed by the task state machine', undefined);
    if (/dependency cycle/i.test(t)) return err(409, 'DEPENDENCY_CYCLE', 'that dependency would create a cycle between tasks');
    if (/already decided|already consumed/i.test(t)) return err(409, 'APPROVAL_NOT_PENDING', 'approval was already decided or consumed');
    if (/append-only|immutable/i.test(t)) return err(409, 'IMMUTABLE_RECORD', 'that record is append-only / immutable');
    if (pg.code === '23505') return err(409, 'CONFLICT', 'a record with these unique values already exists', pg.constraint ? { constraint: pg.constraint } : undefined);
    if (pg.code === '23503') return err(409, 'REFERENCE_CONFLICT', 'the record references (or is referenced by) another record that does not allow this change', pg.constraint ? { constraint: pg.constraint } : undefined);
    if (pg.code === '23514') return err(422, 'CONSTRAINT_VIOLATION', 'a database constraint rejected the change', pg.constraint ? { constraint: pg.constraint } : undefined);
    if (pg.code === '23502') return err(422, 'CONSTRAINT_VIOLATION', 'a required value is missing');
    if (pg.code === '22021' || pg.code === '22P05' || pg.code === '22P06') return err(400, 'INVALID_INPUT', 'the text contains characters the database cannot store (NUL or characters outside the database encoding)');
    if (pg.code === '22001' || pg.code === '22003') return err(400, 'INVALID_INPUT', 'a value is too long or out of range');
    if (pg.code === '22P02' || pg.code === '22007' || pg.code === '22008') return err(400, 'INVALID_INPUT', 'a value has an invalid format');
    if (pg.code === '23000') return err(409, 'CONSTRAINT_VIOLATION', 'a database integrity rule rejected the change');
    if (pg.code === '57014') return err(503, 'DB_TIMEOUT', 'the database did not answer in time', undefined, 'error');
    if (/^(08|53|57P)/.test(pg.code)) return err(503, 'DB_UNAVAILABLE', 'the database is unavailable', undefined, 'error');
  }
  if (e instanceof SyntaxError) return err(400, 'INVALID_JSON', 'request body is not valid JSON');
  return err(500, 'INTERNAL', 'an internal error occurred', undefined, 'error');
}

export function zodDetails(e: ZodError): Array<{ path: string; message: string; code: string }> {
  return e.issues.slice(0, 25).map((i) => ({ path: i.path.map(String).join('.'), message: i.message, code: i.code }));
}
