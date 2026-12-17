'use client';
import { AlertTriangle, Database, FileText, Mail, MonitorCheck, Trash2, Wallet } from 'lucide-react';
import { Badge } from '@/components/ui';
import { formatNumber, usd } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { ApprovalDiffEntry, ApprovalDto } from '@/lib/api-types';
import { Markdown } from '../ops/Markdown';
import { JsonBlock } from '../ops/JsonBlock';
import { lineDiff, show } from './diff';

const KIND: Record<string, { icon: typeof FileText; label: string }> = {
  document: { icon: FileText, label: 'Document that will be published' },
  email: { icon: Mail, label: 'Message that will be sent' },
  export: { icon: Database, label: 'Data that will be exported' },
  budget_increase: { icon: Wallet, label: 'Budget change' },
  memory_delete: { icon: Trash2, label: 'Memory that will be deleted' },
  generic: { icon: MonitorCheck, label: 'Proposed action' },
};

function Fields({ fields }: { fields: Array<{ label: string; value: string }> }) {
  if (!fields.length) return null;
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-2 border-b border-border px-5 py-4 text-sm">
      {fields.map((f, i) => <div key={i} className="contents"><dt className="mono-label pt-0.5">{f.label}</dt><dd className="[overflow-wrap:anywhere] text-text/90">{f.value}</dd></div>)}
    </dl>
  );
}

export function PreviewPanel({ a }: { a: ApprovalDto }) {
  const p = a.preview; const meta = KIND[p.kind] ?? KIND.generic!; const Icon = meta.icon;
  return (
    <section aria-label="What will happen if approved" className="relative border border-border-strong bg-surface">
      <span aria-hidden className="absolute -left-px -top-px size-2.5 border-l border-t border-accent" /><span aria-hidden className="absolute -bottom-px -right-px size-2.5 border-b border-r border-accent" />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-5 py-3">
        <Icon aria-hidden size={15} className="text-accent" /><h2 className="mono-label text-text/85">{meta.label}</h2>
        <span className="ml-auto flex items-center gap-2">{p.localOnly && <Badge size="sm" tone="warn" title="The outcome is a local demonstration; nothing leaves this machine.">Local demo only</Badge>}</span>
      </div>
      <div className="border-b border-border px-5 py-4"><h3 className="font-display text-xl font-semibold leading-snug">{p.title}</h3><p className="mt-1.5 max-w-prose text-sm leading-relaxed text-muted">{p.summary}</p></div>
      {p.warnings.length > 0 && <ul className="space-y-1.5 border-b border-warn/30 bg-warn/[0.05] px-5 py-3" aria-label="Warnings">{p.warnings.map((w, i) => <li key={i} className="flex gap-2 text-sm text-warn"><AlertTriangle aria-hidden size={14} className="mt-0.5 shrink-0" /><span>{w}</span></li>)}</ul>}
      <Fields fields={p.fields} />
      {p.kind === 'export' && (
        <div className="grid gap-5 px-5 py-4 sm:grid-cols-[auto_minmax(0,1fr)]">
          <div><p className="mono-label">Records</p><p className="mt-1 font-display text-4xl font-semibold tabular text-warn">{p.recordCount == null ? 'unknown' : formatNumber(p.recordCount)}</p></div>
          <div><p className="mono-label mb-2">Columns · {p.exportFields?.length ?? 0}</p><div className="flex flex-wrap gap-1.5">{(p.exportFields ?? []).map((f) => <span key={f} className="border border-border-strong bg-bg px-2 py-0.5 font-mono text-[11px]">{f}</span>)}</div></div>
        </div>
      )}
      {p.body != null && p.body !== '' && (
        <div className="px-5 py-4">
          {p.kind === 'email'
            ? <div className="max-h-[26rem] overflow-y-auto whitespace-pre-wrap border border-border bg-bg/70 p-4 font-mono text-[13px] leading-relaxed text-text/90 [overflow-wrap:anywhere]">{p.body}</div>
            : <div className="max-h-[32rem] overflow-y-auto border border-border bg-bg/50 p-5"><Markdown source={p.body} /></div>}
        </div>
      )}
      {p.body == null && p.kind !== 'export' && p.fields.length === 0 && <p className="px-5 py-4 text-sm text-muted">The API returned no preview body for this action. Review the exact parameters below.</p>}
    </section>
  );
}

function DiffRow({ e }: { e: ApprovalDiffEntry }) {
  const before = show(e.before), after = show(e.after);
  const micro = /µUSD/.test(e.note ?? "") && typeof e.before === "number" && typeof e.after === "number";
  const fmt = (v: unknown, raw: string) => (micro && typeof v === "number" ? `${usd(v, 6)} (${formatNumber(v)} µUSD)` : raw);
  const multiline = before.includes('\n') || after.includes('\n') || before.length > 90 || after.length > 90;
  const lines = multiline ? lineDiff(before, after) : null;
  return (
    <li className="border-b border-border/70 last:border-0">
      <div className="flex flex-wrap items-baseline gap-x-3 px-4 pt-3"><span className="font-mono text-xs text-text">{e.field}</span>{e.note && <span className="text-xs text-muted">{e.note}</span>}</div>
      {lines ? (
        <pre className="m-3 max-h-80 overflow-auto border border-border bg-bg font-mono text-xs leading-relaxed" aria-label={`Changes to ${e.field}`}>
          {lines.map((l, i) => <div key={i} className={cn('flex gap-2 px-2', l.kind === 'add' && 'bg-ok/10 text-ok', l.kind === 'del' && 'bg-danger/10 text-danger line-through decoration-danger/40', l.kind === 'same' && 'text-muted')}><span aria-hidden className="w-3 shrink-0 select-none">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span><span className="sr-only">{l.kind === 'add' ? 'Added: ' : l.kind === 'del' ? 'Removed: ' : ''}</span><span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text || ' '}</span></div>)}
        </pre>
      ) : (
        <div className="grid gap-px p-3 sm:grid-cols-2">
          <div className="border border-danger/30 bg-danger/[0.06] p-2.5"><p className="mono-label mb-1 text-danger">Before</p><p className="font-mono text-sm [overflow-wrap:anywhere]">{fmt(e.before, before) || <span className="text-muted">empty</span>}</p></div>
          <div className="border border-ok/30 bg-ok/[0.06] p-2.5"><p className="mono-label mb-1 text-ok">After</p><p className="font-mono text-sm [overflow-wrap:anywhere]">{fmt(e.after, after) || <span className="text-muted">empty</span>}</p></div>
        </div>
      )}
    </li>
  );
}

export function DiffPanel({ diff }: { diff: ApprovalDiffEntry[] }) {
  if (!diff.length) return null;
  return (
    <section aria-label="Changes" className="border border-border bg-surface/80">
      <div className="border-b border-border px-4 py-2.5"><h2 className="mono-label text-text/85">Changes this approval applies · {diff.length}</h2></div>
      <ul>{diff.map((e, i) => <DiffRow key={i} e={e} />)}</ul>
    </section>
  );
}

export function ParamsPanel({ a }: { a: ApprovalDto }) {
  return (
    <section aria-label="Exact proposed parameters" className="border border-border bg-surface/80">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5"><h2 className="mono-label text-text/85">Exact proposed parameters</h2><span className="font-mono text-[11px] text-muted">tool {a.proposedTool}</span></div>
      <div className="space-y-3 p-4">
        <JsonBlock value={a.proposedParams} className="max-h-72" />
        <div>
          <p className="mono-label mb-1.5">Action hash (SHA-256)</p>
          <code className="block break-all border border-border bg-bg px-2.5 py-2 font-mono text-[11px] text-accent">{a.actionHash}</code>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">Your decision is bound to this exact hash. If the parameters change after you open this page the server refuses the decision and nothing runs.</p>
        </div>
      </div>
    </section>
  );
}
