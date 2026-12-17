import { cn } from '@/lib/cn';
import type { DiffLine } from './diff';

/** Unified line diff. Added/removed lines carry a +/- gutter marker so colour is never the only signal. */
export function DiffView({ lines }: { lines: DiffLine[] }) {
  const changed = lines.filter((l) => l.kind !== 'same').length;
  if (changed === 0) return <p className="border border-dashed border-border-strong/70 px-3 py-4 text-sm text-muted">The two versions have identical content.</p>;
  return (
    <pre className="overflow-x-auto border border-border bg-bg/70 py-1 font-mono text-[12px] leading-relaxed" aria-label={`Line diff, ${changed} changed lines`}>
      {lines.map((l, i) => (
        <div key={i} className={cn('flex whitespace-pre-wrap break-words px-2', l.kind === 'add' && 'bg-ok/10 text-ok', l.kind === 'del' && 'bg-danger/10 text-danger', l.kind === 'same' && 'text-muted')}>
          <span aria-hidden className="w-4 shrink-0 select-none">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
          <span className="sr-only">{l.kind === 'add' ? 'added: ' : l.kind === 'del' ? 'removed: ' : ''}</span>
          <span className="min-w-0">{l.text || ' '}</span>
        </div>
      ))}
    </pre>
  );
}
