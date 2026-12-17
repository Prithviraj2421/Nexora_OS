import { describe, it, expect } from 'vitest';
import { actualCostMicro, crossesWarn, percentUsed, planSettlement, reservationAmountMicro } from './cost';
import { BudgetError } from './errors';

const price = { inputPerMTokMicro: 3_000_000, outputPerMTokMicro: 15_000_000 };

describe('cost arithmetic', () => {
  it('rounds each side up (ceil) so a reservation never under-covers', () => {
    // 1 token at 3_000_000 µUSD / 1M tokens = 3 µUSD exactly; 1 token at 1 µUSD/Mtok = ceil(0.000001) = 1
    expect(actualCostMicro(1, 0, price)).toBe(3);
    expect(actualCostMicro(1, 1, { inputPerMTokMicro: 1, outputPerMTokMicro: 1 })).toBe(2);
    expect(actualCostMicro(0, 0, price)).toBe(0);
  });
  it('reservation = worst case input + full output + extra', () => {
    expect(reservationAmountMicro(1000, 500, price, 25)).toBe(3_000 + 7_500 + 25);
  });
  it('is exact for huge token counts (no float drift)', () => {
    const big = 9_000_000_000; // 9e9 tokens
    expect(actualCostMicro(big, 0, { inputPerMTokMicro: 123_457, outputPerMTokMicro: 0 })).toBe(Number((BigInt(big) * 123_457n + 999_999n) / 1_000_000n));
  });
  it('rejects negative, fractional and unsafe values', () => {
    for (const bad of [-1, 1.5, Number.NaN, 2 ** 60]) {
      expect(() => actualCostMicro(bad, 0, price)).toThrow(BudgetError);
      expect(() => reservationAmountMicro(0, bad, price)).toThrow(BudgetError);
    }
    expect(() => actualCostMicro(1, 1, price, -5)).toThrow(/extraMicro/);
  });
  it('percent / warn threshold use exact integer math', () => {
    expect(percentUsed(799_999, 1_000_000)).toBe(79);
    expect(percentUsed(800_000, 1_000_000)).toBe(80);
    expect(percentUsed(5, 0)).toBe(0);
    expect(crossesWarn(799_999, 1_000_000, 80)).toBe(false);
    expect(crossesWarn(800_000, 1_000_000, 80)).toBe(true);
    expect(crossesWarn(1, 0, 80)).toBe(false);
  });
});

describe('planSettlement', () => {
  it('lower actual: releases the remainder', () => {
    expect(planSettlement(300, 1000, [0, 50])).toEqual({ settledMicro: 300, releasedMicro: 700, overageMicro: 0, unbilledMicro: 0 });
  });
  it('exact actual: nothing released', () => {
    expect(planSettlement(1000, 1000, [0])).toEqual({ settledMicro: 1000, releasedMicro: 0, overageMicro: 0, unbilledMicro: 0 });
  });
  it('higher actual with headroom everywhere: settles in full', () => {
    expect(planSettlement(1200, 1000, [500, 300])).toEqual({ settledMicro: 1200, releasedMicro: 0, overageMicro: 200, unbilledMicro: 0 });
  });
  it('higher actual clamps to the tightest budget headroom', () => {
    expect(planSettlement(1500, 1000, [500, 100, 900])).toEqual({ settledMicro: 1100, releasedMicro: 0, overageMicro: 500, unbilledMicro: 400 });
  });
  it('no headroom: settles exactly the reservation, rest is unbilled', () => {
    expect(planSettlement(1500, 1000, [0])).toEqual({ settledMicro: 1000, releasedMicro: 0, overageMicro: 500, unbilledMicro: 500 });
  });
  it('zero actual releases everything', () => {
    expect(planSettlement(0, 1000, [0])).toEqual({ settledMicro: 0, releasedMicro: 1000, overageMicro: 0, unbilledMicro: 0 });
  });
});
