export type GovernanceErrorCode =
  | 'APPROVAL_NOT_FOUND' | 'APPROVAL_NOT_PENDING' | 'HASH_MISMATCH' | 'APPROVAL_EXPIRED'
  | 'APPROVAL_NOT_APPLICABLE' | 'INVALID_POLICY' | 'INVALID_INPUT' | 'WORKSPACE_NOT_FOUND';

/** Typed error with a stable machine-readable `code` (safe to map to HTTP statuses / UI messages). */
export class GovernanceError extends Error {
  constructor(public readonly code: GovernanceErrorCode, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'GovernanceError';
  }
}
export const isGovernanceError = (e: unknown, code?: GovernanceErrorCode): e is GovernanceError =>
  e instanceof GovernanceError && (code === undefined || e.code === code);
