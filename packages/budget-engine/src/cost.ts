import { maxCostMicro, usageCostMicro, type PriceTable } from '@nexora/contracts';
import { BudgetError } from './errors';

export function assertMicro(n: unknown, label: string): asserts n is number {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new BudgetError('INVALID_INPUT', `${label} must be a non-negative safe integer, got ${String(n)}`);
}

/** Worst-case amount held by a reservation (integer µUSD): ceil costs of estimated input + full output allowance + fixed extra. */
export function reservationAmountMicro(estInputTokens: number, maxOutputTokens: number, price: PriceTable, extraMicro = 0): number {
  assertMicro(estInputTokens, 'estInputTokens'); assertMicro(maxOutputTokens, 'maxOutputTokens'); assertMicro(extraMicro, 'extraMicro');
  return maxCostMicro(estInputTokens, maxOutputTokens, price) + extraMicro;
}

export function actualCostMicro(inputTokens: number, outputTokens: number, price: PriceTable, extraMicro = 0): number {
  assertMicro(inputTokens, 'inputTokens'); assertMicro(outputTokens, 'outputTokens'); assertMicro(extraMicro, 'extraMicro');
  return usageCostMicro(inputTokens, outputTokens, price) + extraMicro;
}

export interface SettlementPlan {
  settledMicro: number; releasedMicro: number;
  /** max(0, actual - reserved): spend beyond what was reserved */
  overageMicro: number;
  /** part of the actual cost that no budget had room for (never recorded as settled; stays visible in the memo) */
  unbilledMicro: number;
}

/**
 * Pure settlement arithmetic.
 * @param slackMicro per applicable budget: limit - reserved - settled right now (this reservation still counted in `reserved`).
 * Settled may exceed the reservation only by the smallest slack across budgets, so reserved+settled <= limit holds everywhere.
 */
export function planSettlement(actualMicro: number, reservedMicro: number, slackMicro: readonly number[]): SettlementPlan {
  assertMicro(actualMicro, 'actualMicro'); assertMicro(reservedMicro, 'reservedMicro');
  const minSlack = slackMicro.length ? Math.max(0, Math.min(...slackMicro)) : 0;
  const ceiling = reservedMicro + minSlack;
  const settledMicro = Math.min(actualMicro, ceiling);
  return {
    settledMicro,
    releasedMicro: Math.max(0, reservedMicro - settledMicro),
    overageMicro: Math.max(0, actualMicro - reservedMicro),
    unbilledMicro: actualMicro - settledMicro,
  };
}

/** Integer percent used, floor; 0 when limit is 0. */
export function percentUsed(usedMicro: number, limitMicro: number): number {
  return limitMicro > 0 ? Number((BigInt(usedMicro) * 100n) / BigInt(limitMicro)) : 0;
}

/** used/limit >= warn% using exact integer math. */
export function crossesWarn(usedMicro: number, limitMicro: number, warnPercent: number): boolean {
  return limitMicro > 0 && BigInt(usedMicro) * 100n >= BigInt(limitMicro) * BigInt(warnPercent);
}
