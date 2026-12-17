'use client';
import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';

/** Segmented single-choice control (radio semantics). */
export function Segmented<T extends string>({ value, onChange, options, label, className, size = 'md' }: {
  value: T; onChange: (v: T) => void; options: Array<{ value: T; label: React.ReactNode; count?: number; ariaLabel?: string }>; label: string; className?: string; size?: 'sm' | 'md';
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex border border-border-strong bg-bg/60 p-0.5', className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} aria-label={o.ariaLabel} onClick={() => onChange(o.value)}
            className={cn('inline-flex items-center gap-1.5 rounded-[2px] font-mono uppercase tracking-wider transition-colors', size === 'sm' ? 'h-7 px-2.5 text-[10px]' : 'h-8 px-3 text-[11px]', on ? 'bg-accent/15 text-accent' : 'text-muted hover:text-text')}>
            {o.label}{o.count != null && <span className={cn('tabular text-[10px]', on ? 'text-accent/80' : 'text-muted/70')}>{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** Toggle chip (aria-pressed). */
export function Chip({ on, onClick, children, className, title }: { on?: boolean; onClick?: () => void; children: React.ReactNode; className?: string; title?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={title}
      className={cn('inline-flex h-7 items-center gap-1.5 rounded-[3px] border px-2.5 font-mono text-[11px] tracking-tight transition-colors', on ? 'border-accent/60 bg-accent/10 text-accent' : 'border-border-strong text-muted hover:border-muted/60 hover:text-text', className)}>
      {children}
    </button>
  );
}

/** Free-text tag editor: Enter or comma commits, Backspace on empty removes the last tag. */
export function TagInput({ id, value, onChange, placeholder, max = 20, maxLen = 40, suggestions, invalid, normalize }: {
  id: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; max?: number; maxLen?: number; suggestions?: string[]; invalid?: boolean; normalize?: (s: string) => string;
}) {
  const [draft, setDraft] = React.useState('');
  const commit = (raw: string) => {
    const parts = raw.split(',').map((s) => (normalize ? normalize(s.trim()) : s.trim())).filter(Boolean).map((s) => s.slice(0, maxLen));
    if (!parts.length) { setDraft(''); return; }
    onChange([...new Set([...value, ...parts])].slice(0, max));
    setDraft('');
  };
  const sugg = (suggestions ?? []).filter((s) => !value.includes(s) && (!draft || s.includes(draft.toLowerCase()))).slice(0, 8);
  return (
    <div>
      <div className={cn('flex min-h-9 flex-wrap items-center gap-1.5 rounded-[3px] border bg-bg/70 px-2 py-1.5 focus-within:border-accent', invalid ? 'border-danger/60' : 'border-border-strong')}>
        {value.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-[2px] border border-border-strong bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-text">
            {t}<button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="text-muted hover:text-danger"><X aria-hidden size={11} /></button>
          </span>
        ))}
        <input id={id} value={draft} placeholder={value.length ? '' : placeholder} aria-invalid={invalid || undefined}
          onChange={(e) => (e.target.value.includes(',') ? commit(e.target.value) : setDraft(e.target.value))}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(draft); } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1)); }}
          onBlur={() => commit(draft)}
          className="min-w-24 flex-1 bg-transparent px-1 text-sm text-text outline-none placeholder:text-muted/60" />
      </div>
      {sugg.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1" aria-label="Suggestions">
          {sugg.map((s) => <button key={s} type="button" onClick={() => onChange([...value, s].slice(0, max))} className="rounded-[2px] border border-dashed border-border-strong px-1.5 py-0.5 font-mono text-[10px] text-muted hover:border-accent/50 hover:text-accent">+ {s}</button>)}
        </div>
      )}
    </div>
  );
}

/** Label + value cell used by instrument readouts. */
export function Readout({ label, value, sub, className, title }: { label: string; value: React.ReactNode; sub?: React.ReactNode; className?: string; title?: string }) {
  return (
    <div className={cn('min-w-0', className)} title={title}>
      <dt className="mono-label mb-1.5">{label}</dt>
      <dd className="font-display text-2xl font-medium leading-none tracking-tight text-text tabular">{value}</dd>
      {sub && <p className="mt-1.5 text-[11px] leading-snug text-muted">{sub}</p>}
    </div>
  );
}

export function FormBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return <div role="alert" className="mb-4 border border-danger/40 bg-danger/[0.06] px-3 py-2 text-sm text-danger">{message}</div>;
}
