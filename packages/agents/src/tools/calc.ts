import { z } from 'zod';

/**
 * Deterministic arithmetic/statistics over supplied numbers. There is NO expression parsing and NO eval: the input is a
 * closed, strict schema (an `op` tag + numeric fields), so strings such as "1+1", "process.exit()" or extra keys such as
 * `expression` are rejected by validation before any code runs.
 */
const num = z.number().finite().min(-1e15).max(1e15);
const OPS = ['sum', 'mean', 'median', 'percentile', 'growth_pct', 'ratio'] as const;

export type CalculateInput =
  | { op: 'sum' | 'mean' | 'median'; values: number[] }
  | { op: 'percentile'; values: number[]; p: number }
  | { op: 'growth_pct'; from: number; to: number }
  | { op: 'ratio'; numerator: number; denominator: number };

/** Needed fields per op. Kept as ONE flat object schema (top-level JSON schema type "object", which every tool-calling API accepts). */
const NEEDS: Record<(typeof OPS)[number], readonly string[]> = {
  sum: ['values'], mean: ['values'], median: ['values'], percentile: ['values', 'p'], growth_pct: ['from', 'to'], ratio: ['numerator', 'denominator'],
};
const FLAT = z.object({
  op: z.enum(OPS).describe('sum|mean|median need values; percentile needs values and p; growth_pct needs from,to; ratio needs numerator,denominator'),
  values: z.array(num).min(1).max(10_000).optional(),
  p: z.number().finite().min(0).max(100).optional().describe('percentile, 0-100'),
  from: num.optional(), to: num.optional(), numerator: num.optional(), denominator: num.optional(),
}).strict();

export const CalculateInputSchema = FLAT.superRefine((v, ctx) => {
  const need = NEEDS[v.op];
  for (const k of need) if ((v as Record<string, unknown>)[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: `${k} is required for op "${v.op}"` });
  for (const k of ['values', 'p', 'from', 'to', 'numerator', 'denominator'])
    if ((v as Record<string, unknown>)[k] !== undefined && !need.includes(k)) ctx.addIssue({ code: 'custom', path: [k], message: `${k} is not allowed for op "${v.op}"` });
  if (v.op === 'growth_pct' && v.from === 0) ctx.addIssue({ code: 'custom', path: ['from'], message: 'from must not be 0' });
  if (v.op === 'ratio' && v.denominator === 0) ctx.addIssue({ code: 'custom', path: ['denominator'], message: 'denominator must not be 0' });
}).transform((v): CalculateInput => {
  switch (v.op) {
    case 'sum': case 'mean': case 'median': return { op: v.op, values: v.values! };
    case 'percentile': return { op: 'percentile', values: v.values!, p: v.p! };
    case 'growth_pct': return { op: 'growth_pct', from: v.from!, to: v.to! };
    case 'ratio': return { op: 'ratio', numerator: v.numerator!, denominator: v.denominator! };
  }
});

export const CalculateOutputSchema = z.object({
  op: z.string(), result: z.number().finite(), n: z.number().int().optional(), formula: z.string(),
});
export type CalculateOutput = z.infer<typeof CalculateOutputSchema>;

const round = (x: number) => { const r = Number(x.toFixed(9)); return Object.is(r, -0) ? 0 : r; };

/** Neumaier compensated summation: accurate and order-stable. */
export function sumOf(xs: readonly number[]): number {
  let s = 0, c = 0;
  for (const x of xs) { const t = s + x; c += Math.abs(s) >= Math.abs(x) ? (s - t) + x : (x - t) + s; s = t; }
  return s + c;
}
const sorted = (xs: readonly number[]) => [...xs].sort((a, b) => a - b);
/** linear-interpolation percentile (R-7 / Excel PERCENTILE.INC) */
export function percentileOf(xs: readonly number[], p: number): number {
  const s = sorted(xs); const h = ((s.length - 1) * p) / 100; const lo = Math.floor(h); const hi = Math.ceil(h);
  return s[lo]! + (s[hi]! - s[lo]!) * (h - lo);
}

export function calculate(i: CalculateInput): CalculateOutput {
  let result: number; let n: number | undefined; let formula: string;
  switch (i.op) {
    case 'sum': result = sumOf(i.values); n = i.values.length; formula = 'sum(values)'; break;
    case 'mean': result = sumOf(i.values) / i.values.length; n = i.values.length; formula = 'sum(values) / n'; break;
    case 'median': result = percentileOf(i.values, 50); n = i.values.length; formula = 'percentile(values, 50)'; break;
    case 'percentile': result = percentileOf(i.values, i.p); n = i.values.length; formula = `linear-interpolated percentile p=${i.p}`; break;
    case 'growth_pct': result = ((i.to - i.from) / Math.abs(i.from)) * 100; formula = '(to - from) / |from| * 100'; break;
    case 'ratio': result = i.numerator / i.denominator; formula = 'numerator / denominator'; break;
  }
  if (!Number.isFinite(result)) throw new RangeError('result is not a finite number');
  return { op: i.op, result: round(result), ...(n !== undefined ? { n } : {}), formula };
}
