'use client';

import { useId, useState, type ReactNode } from 'react';

export const inputCls = 'w-full rounded-sm border border-border bg-bg/70 px-2 py-1.5 text-xs text-text placeholder:text-muted/60 focus-visible:border-accent focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent disabled:opacity-60';

export function Field({ label, hint, children, htmlFor, error }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string; error?: string | null }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="font-mono text-[10px] uppercase tracking-wider text-muted">{label}</label>
      {children}
      {hint && <p className="text-[11px] leading-snug text-muted">{hint}</p>}
      {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
    </div>
  );
}

export function TextField({ label, value, onChange, placeholder, hint, maxLength }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: ReactNode; maxLength?: number }) {
  const id = useId();
  return <Field label={label} htmlFor={id} hint={hint}><input id={id} className={inputCls} value={value} maxLength={maxLength} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /></Field>;
}

export function NumberField({ label, value, onChange, min, max, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; min?: number; max?: number; hint?: ReactNode }) {
  const id = useId();
  return <Field label={label} htmlFor={id} hint={hint}><input id={id} type="number" className={inputCls} value={value ?? ''} min={min} max={max} onChange={(e) => onChange(e.target.value === '' ? undefined : Math.round(Number(e.target.value)))} /></Field>;
}

export function TextArea({ label, value, onChange, rows = 5, hint, placeholder, maxLength }: { label: string; value: string; onChange: (v: string) => void; rows?: number; hint?: ReactNode; placeholder?: string; maxLength?: number }) {
  const id = useId();
  return <Field label={label} htmlFor={id} hint={hint}><textarea id={id} className={inputCls + ' resize-y font-mono leading-snug'} rows={rows} value={value} maxLength={maxLength} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /></Field>;
}

export function SelectField({ label, value, onChange, options, hint }: { label: string; value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string; disabled?: boolean }>; hint?: ReactNode }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <select id={id} className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </Field>
  );
}

/** Comma/Enter separated tag input with optional suggestions. */
export function TagField({ label, value, onChange, suggestions = [], hint }: { label: string; value: string[]; onChange: (v: string[]) => void; suggestions?: string[]; hint?: ReactNode }) {
  const id = useId(); const [draft, setDraft] = useState('');
  const add = (t: string) => { const v = t.trim(); if (v && !value.includes(v)) onChange([...value, v]); setDraft(''); };
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <div className="flex flex-wrap gap-1">
        {value.map((t) => (
          <span key={t} className="inline-flex items-center gap-1 rounded-sm border border-border bg-bg/70 px-1.5 py-0.5 font-mono text-[11px] text-text">
            {t}<button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="text-muted hover:text-danger">×</button>
          </span>
        ))}
      </div>
      <input id={id} className={inputCls} value={draft} placeholder="Type and press Enter" list={`${id}-s`} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft); } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1)); }} onBlur={() => draft && add(draft)} />
      <datalist id={`${id}-s`}>{suggestions.filter((s) => !value.includes(s)).map((s) => <option key={s} value={s} />)}</datalist>
    </Field>
  );
}

/** JSON object editor: commits only valid JSON objects, otherwise shows the parse error and keeps the last good value. */
export function JsonField({ label, value, onChange, hint, rows = 4 }: { label: string; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; hint?: ReactNode; rows?: number }) {
  const id = useId();
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [err, setErr] = useState<string | null>(null);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={err}>
      <textarea id={id} rows={rows} spellCheck={false} className={inputCls + ' resize-y font-mono leading-snug'} value={text} aria-invalid={!!err}
        onChange={(e) => {
          const t = e.target.value; setText(t);
          try { const p: unknown = JSON.parse(t || '{}'); if (p && typeof p === 'object' && !Array.isArray(p)) { setErr(null); onChange(p as Record<string, unknown>); } else setErr('Must be a JSON object'); }
          catch (ex) { setErr(ex instanceof Error ? ex.message : 'Invalid JSON'); }
        }} />
    </Field>
  );
}
