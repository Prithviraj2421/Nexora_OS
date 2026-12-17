import { formatUsd, type MicroUsd } from '@nexora/contracts';

export const usd = (micro: MicroUsd | null | undefined, digits = 4): string => (micro == null ? '—' : formatUsd(micro, digits));

const nf = new Intl.NumberFormat('en-US');
export const formatNumber = (n: number | null | undefined): string => (n == null ? '—' : nf.format(n));

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
export const formatCompact = (n: number): string => compact.format(n);

/** 12_400 -> "12.4k tok" */
export function formatTokens(n: number | null | undefined): string {
  if (n == null) return '—';
  return n < 1000 ? `${n} tok` : `${compact.format(n).toLowerCase()} tok`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60), rs = Math.round(s % 60);
  if (m < 60) return `${m}m ${rs.toString().padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${(m % 60).toString().padStart(2, '0')}m`;
}

export function relativeTime(iso: string | number | Date | null | undefined, now: number = Date.now()): string {
  if (iso == null) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const diff = Math.round((t - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 5) return 'just now';
  const ladder: Array<[number, number, string]> = [[60, 1, 'second'], [3600, 60, 'minute'], [86400, 3600, 'hour'], [604800, 86400, 'day'], [2629800, 604800, 'week'], [31557600, 2629800, 'month'], [Infinity, 31557600, 'year']];
  const [, div, unit] = ladder.find(([limit]) => abs < limit) ?? ladder[ladder.length - 1]!;
  const n = Math.max(1, Math.round(abs / div));
  const label = `${n} ${unit}${n === 1 ? '' : 's'}`;
  return diff < 0 ? `${label} ago` : `in ${label}`;
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

export const formatDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
};

export const percent = (part: number, whole: number): number => (whole <= 0 ? 0 : Math.min(100, Math.max(0, (part / whole) * 100)));
export const shortId = (id: string | null | undefined): string => (id ? id.slice(0, 8) : '—');
export const humanize = (s: string): string => s.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
