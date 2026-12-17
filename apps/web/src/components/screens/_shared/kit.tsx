'use client';
import * as React from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/cn';
import { isApiError } from '@/lib/api';

/** Small helpers shared by the Workflows / Audit / Reports / Settings / Demo screens. */

export const errMsg = (e: unknown): string => (isApiError(e) ? e.message : e instanceof Error ? e.message : 'Unexpected error');

/** Honest provenance chip: simulated output is always labelled. Hatch pattern + text, never colour alone. */
export function SimTag({ simulated, className, liveLabel = 'Live' }: { simulated: boolean; className?: string; liveLabel?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 whitespace-nowrap border px-1.5 py-px font-mono text-[10px] font-medium uppercase tracking-wider',
      simulated ? 'border-warn/50 text-warn' : 'border-accent/50 text-accent', className)}
      style={simulated ? { backgroundImage: 'repeating-linear-gradient(135deg, rgba(251,191,36,0.14) 0 3px, transparent 3px 7px)' } : undefined}>
      {simulated ? 'Simulated' : liveLabel}
    </span>
  );
}

/** A figure with a small caption; display font numerals. */
export function Figure({ label, value, sub, tone, className, big }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'ok' | 'warn' | 'danger' | 'accent'; className?: string; big?: boolean }) {
  const t = tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'danger' ? 'text-danger' : tone === 'accent' ? 'text-accent' : 'text-text';
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="mono-label">{label}</dt>
      <dd className={cn('mt-2 font-display font-semibold tabular leading-none tracking-tight', big ? 'text-5xl md:text-6xl' : 'text-2xl', t)}>{value}</dd>
      {sub && <p className="mt-1.5 text-xs leading-snug text-muted">{sub}</p>}
    </div>
  );
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = React.useState(value);
  React.useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function safeJson(v: unknown, max = 6000): string {
  try { const s = JSON.stringify(v, null, 2); return s.length > max ? `${s.slice(0, max)}\n…[truncated in view]` : s; } catch { return '[unserializable]'; }
}

/** Mono, syntax-tinted JSON viewer (already-sanitised payloads only). */
export function JsonView({ value, className, label }: { value: unknown; className?: string; label: string }) {
  const [copied, setCopied] = React.useState(false);
  const text = React.useMemo(() => safeJson(value), [value]);
  const html = React.useMemo(() => tint(text), [text]);
  return (
    <div className={cn('relative border border-border bg-bg/80', className)}>
      <button type="button" aria-label={`Copy ${label}`} onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); }); }}
        className="absolute right-1.5 top-1.5 inline-flex h-6 items-center gap-1 border border-border px-1.5 font-mono text-[10px] text-muted hover:border-accent/50 hover:text-text">
        {copied ? <Check aria-hidden size={11} /> : <Copy aria-hidden size={11} />}{copied ? 'Copied' : 'Copy'}
      </button>
      <pre aria-label={label} tabIndex={0} className="max-h-72 overflow-auto p-3 pr-16 font-mono text-[11px] leading-relaxed text-muted" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function tint(json: string): string {
  return esc(json).replace(/("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?)/g, (m, str, colon, kw, num) => {
    if (str) return colon ? `<span style="color:#60A5FA">${str}</span>${colon}` : `<span style="color:#E8EEF5">${str}</span>`;
    if (kw) return `<span style="color:#FBBF24">${kw}</span>`;
    if (num) return `<span style="color:#5EEAD4">${num}</span>`;
    return m;
  });
}

/** Mono definition row used in dense spec lists. */
export function Spec({ k, children, className }: { k: string; children: React.ReactNode; className?: string }) {
  return <div className={cn('flex items-baseline justify-between gap-4 border-b border-border/60 py-1.5 last:border-0', className)}><dt className="font-mono text-[11px] text-muted">{k}</dt><dd className="min-w-0 text-right text-[13px] text-text">{children}</dd></div>;
}

/** Page-level Suspense wrapper for components that use useSearchParams. */
export function PageSuspense({ children }: { children: React.ReactNode }) {
  return <React.Suspense fallback={<div className="h-40" aria-hidden />}>{children}</React.Suspense>;
}

export const MONDAY_RE = /^\d{4}-\d{2}-\d{2}$/;
