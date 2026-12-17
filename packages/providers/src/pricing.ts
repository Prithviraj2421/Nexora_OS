import type { PriceTable } from '@nexora/contracts';

/** Simulated price table. Cost computed with it is ALWAYS labelled simulated; it is not a real vendor price. */
export const SIM_MODEL = 'sim-1';
export const SIM_PRICING: Readonly<Record<string, PriceTable>> = Object.freeze({
  [SIM_MODEL]: { inputPerMTokMicro: 1_000_000, outputPerMTokMicro: 3_000_000 },
});

/**
 * ILLUSTRATIVE live prices (µUSD per 1M tokens) for gpt-4o-mini-style models. These are editable defaults used for
 * budget ESTIMATION only; real provider billing may differ. Edit via the model_pricing table (versioned) in production.
 */
export const DEFAULT_LIVE_PRICING: Readonly<Record<string, PriceTable>> = Object.freeze({
  'gpt-4o-mini': { inputPerMTokMicro: 150_000, outputPerMTokMicro: 600_000 },
});

export interface PricingSeedRow {
  provider: string; model: string; version: number;
  inputPerMTokMicro: number; outputPerMTokMicro: number; simulated: boolean; notes: string;
}

/** Rows for the `model_pricing` table seed (provider/model/version unique). */
export function pricingSeedRows(): PricingSeedRow[] {
  const rows: PricingSeedRow[] = [];
  for (const [model, p] of Object.entries(SIM_PRICING)) {
    rows.push({ provider: 'simulation', model, version: 1, ...p, simulated: true,
      notes: 'Simulated pricing for the deterministic simulation provider. Not a real vendor price.' });
  }
  for (const [model, p] of Object.entries(DEFAULT_LIVE_PRICING)) {
    rows.push({ provider: 'openai', model, version: 1, ...p, simulated: false,
      notes: 'ILLUSTRATIVE default for budget estimation only; live billing may differ. Edit to match your contract.' });
  }
  return rows;
}
