/**
 * Money is ALWAYS an integer number of micro-USD (1 USD = 1_000_000 µUSD). Never floats.
 * Token prices are stored as µUSD per 1,000,000 tokens, so cost = ceil(tokens * price / 1e6).
 */
export type MicroUsd = number;
export const MICRO = 1_000_000;

export interface PriceTable { inputPerMTokMicro: number; outputPerMTokMicro: number }

function assertInt(n: number, label: string) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${label} must be a non-negative safe integer, got ${n}`);
}

/** Ceil division on safe integers via BigInt to avoid float rounding on large values. */
export function ceilDiv(a: number, b: number): number {
  return Number((BigInt(a) + BigInt(b) - 1n) / BigInt(b));
}

export function tokenCostMicro(tokens: number, pricePerMTokMicro: number): MicroUsd {
  assertInt(tokens, 'tokens'); assertInt(pricePerMTokMicro, 'price');
  return Number((BigInt(tokens) * BigInt(pricePerMTokMicro) + 999_999n) / 1_000_000n);
}

export function usageCostMicro(inputTokens: number, outputTokens: number, p: PriceTable): MicroUsd {
  return tokenCostMicro(inputTokens, p.inputPerMTokMicro) + tokenCostMicro(outputTokens, p.outputPerMTokMicro);
}

/** Worst-case cost used for reservation: all input tokens estimated + full output allowance. */
export function maxCostMicro(estInputTokens: number, maxOutputTokens: number, p: PriceTable): MicroUsd {
  return usageCostMicro(estInputTokens, maxOutputTokens, p);
}

export function formatUsd(micro: MicroUsd, digits = 4): string {
  const sign = micro < 0 ? '-' : '';
  const abs = Math.abs(micro);
  const whole = Math.floor(abs / MICRO);
  const frac = String(abs % MICRO).padStart(6, '0').slice(0, digits);
  return `${sign}$${whole.toLocaleString('en-US')}.${frac}`;
}
export const usdToMicro = (usd: string | number): MicroUsd => {
  const [w = '0', f = ''] = String(usd).split('.');
  return Number(w) * MICRO + Number((f + '000000').slice(0, 6));
};
