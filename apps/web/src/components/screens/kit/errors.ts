import { isApiError } from '@/lib/api';

/** Maps an API VALIDATION_ERROR (details = [{path,message}]) to per-field messages. Returns the unmapped remainder as `form`. */
export function fieldErrorsOf(err: unknown, aliases: Record<string, string> = {}): { fields: Record<string, string>; form: string | null } {
  if (!isApiError(err)) return { fields: {}, form: err instanceof Error ? err.message : 'Unexpected error.' };
  const fields: Record<string, string> = {};
  if (err.code === 'VALIDATION_ERROR' && Array.isArray(err.details)) {
    for (const d of err.details as Array<{ path?: string | Array<string | number>; message?: string }>) {
      const raw = Array.isArray(d.path) ? String(d.path[0] ?? '') : String(d.path ?? '').split('.')[0] ?? '';
      const key = aliases[raw] ?? raw;
      if (key && !fields[key]) fields[key] = d.message ?? 'Invalid value';
    }
    if (Object.keys(fields).length) return { fields, form: null };
  }
  return { fields, form: err.message };
}

/** "1.25" -> 1_250_000 µUSD (integer, no float drift); null when not a valid non-negative decimal with <= 6 places. */
export function usdToMicro(input: string): number | null {
  const s = input.trim().replace(/^\$/, '');
  if (!/^\d+(\.\d{0,6})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  return Number(w) * 1_000_000 + Number(f.padEnd(6, '0'));
}
export const microToUsdInput = (micro: number): string => {
  const w = Math.floor(micro / 1_000_000), f = String(micro % 1_000_000).padStart(6, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : String(w);
};

/** Deep link to a run. The runs screen is owned elsewhere; it reads `?run=`. */
export const runHref = (id: string): string => `/runs/${id}`;
