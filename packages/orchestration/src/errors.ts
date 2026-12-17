import type { GraphIssue } from '@nexora/contracts';
import type { PreflightReport } from './preflight';

export type OrchestrationErrorCode =
  | 'NOT_FOUND' | 'INVALID_INPUT' | 'INVALID_STATE' | 'PREFLIGHT_FAILED' | 'WORKFLOW_INVALID' | 'PROVIDER_UNAVAILABLE'
  | 'RECOVERY_REFUSED' | 'TASK_INVALID' | 'IMPORT_INVALID';

/** Typed error with a stable machine-readable `code` (safe to map to HTTP statuses / UI messages). */
export class OrchestrationError extends Error {
  constructor(public readonly code: OrchestrationErrorCode, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'OrchestrationError';
  }
}

/** Thrown by startRun when preflight has blocking failures. Carries the full report. */
export class PreflightFailedError extends OrchestrationError {
  constructor(public readonly report: PreflightReport) {
    super('PREFLIGHT_FAILED', `preflight failed: ${report.blocking.map((b) => b.detail).slice(0, 5).join(' | ')}`, { blocking: report.blocking.length });
    this.name = 'PreflightFailedError';
  }
}

/** Thrown by workflow create/update/import when the graph is structurally invalid. */
export class WorkflowValidationError extends OrchestrationError {
  constructor(public readonly issues: GraphIssue[], message = 'workflow graph is invalid') {
    super('WORKFLOW_INVALID', `${message}: ${issues.filter((i) => i.severity === 'error').map((i) => i.message).slice(0, 5).join('; ')}`, { issues });
    this.name = 'WorkflowValidationError';
  }
}

export const isOrchestrationError = (e: unknown, code?: OrchestrationErrorCode): e is OrchestrationError =>
  e instanceof OrchestrationError && (code === undefined || e.code === code);
