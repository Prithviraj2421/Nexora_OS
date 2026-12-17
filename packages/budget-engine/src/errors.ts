export type BudgetErrorCode =
  | 'UNKNOWN_MODEL_PRICING' | 'NO_APPLICABLE_BUDGET' | 'RESERVATION_NOT_FOUND' | 'RESERVATION_CLOSED'
  | 'BUDGET_NOT_FOUND' | 'INVALID_INCREASE' | 'INVALID_INPUT';

/** Typed error with a stable machine-readable `code`. */
export class BudgetError extends Error {
  constructor(public readonly code: BudgetErrorCode, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'BudgetError';
  }
}
