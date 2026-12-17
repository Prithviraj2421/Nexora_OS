'use client';
import * as React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button, ErrorState, Skeleton } from '@/components/ui';
import { useApiQuery } from '@/hooks/useApi';
import type { PrintableReport } from '@/lib/api-types';

/** Printable weekly report: the server's print JSON rendered as plain HTML tables; the app shell is hidden by the print stylesheet. */
export function PrintReport() {
  const sp = useSearchParams();
  const weekStart = sp.get('weekStart') ?? undefined;
  const q = useApiQuery<PrintableReport>(['reports', 'print'], '/reports/weekly/print', weekStart ? { weekStart } : undefined);
  const back = `/reports${weekStart ? `?weekStart=${weekStart}` : ''}`;
  return (
    <div className="print-sheet mx-auto max-w-4xl space-y-8">
      <style>{`
        @media print {
          @page { margin: 16mm; }
          html, body { background: #fff !important; color: #111 !important; }
          body { background-image: none !important; }
          aside, header.sticky, nav, [role="region"][aria-label="Notifications"], .no-print, [data-nextjs-toast], nextjs-portal { display: none !important; }
          main { padding: 0 !important; max-width: none !important; }
          .print-sheet, .print-sheet * { color: #111 !important; border-color: #999 !important; background: transparent !important; }
          .print-sheet table { font-size: 10pt; } .print-sheet tr { break-inside: avoid; }
        }
      `}</style>
      <div className="no-print flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm"><Link href={back}><ArrowLeft aria-hidden size={14} />Back to report</Link></Button>
        <Button variant="primary" size="sm" disabled={!q.data} onClick={() => window.print()}><Printer aria-hidden size={14} />Print</Button>
      </div>
      {q.isPending && <Skeleton className="h-96" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && (
        <article>
          <header className="border-b-2 border-border-strong pb-4">
            <h1 className="font-display text-3xl font-semibold tracking-tight">{q.data.title}</h1>
            <p className="mt-1 text-sm text-muted">{q.data.subtitle}</p>
            <p className="mt-3 flex flex-wrap gap-2">{q.data.labels.map((l) => <span key={l} className="border border-border-strong px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider">{l}</span>)}</p>
          </header>
          {q.data.sections.map((s) => (
            <section key={s.id} className="mt-8 break-inside-avoid">
              <h2 className="font-display text-lg font-semibold">{s.heading}</h2>
              {s.rows.length === 0 ? <p className="mt-2 text-sm text-muted">No data in this window.</p> : (
                <table className="mt-2 w-full border-collapse text-left text-[13px]">
                  <thead><tr className="border-b border-border-strong">{s.columns.map((c) => <th key={c} scope="col" className="py-1.5 pr-4 font-mono text-[11px] font-medium uppercase tracking-wider text-muted">{c}</th>)}</tr></thead>
                  <tbody>{s.rows.map((row, i) => <tr key={i} className="border-b border-border/60">{row.map((c, j) => <td key={j} className="py-1.5 pr-4 tabular">{c}</td>)}</tr>)}</tbody>
                </table>
              )}
              {s.note && <p className="mt-2 text-xs text-muted">{s.note}</p>}
            </section>
          ))}
          <footer className="mt-10 border-t border-border pt-3 text-xs text-muted">{q.data.footer}</footer>
        </article>
      )}
    </div>
  );
}
