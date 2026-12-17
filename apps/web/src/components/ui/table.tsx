'use client';
import * as React from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface Column<T> {
  key: string; header: string; cell: (row: T) => React.ReactNode;
  sortValue?: (row: T) => string | number | null; align?: 'left' | 'right'; className?: string; hideBelow?: 'md' | 'lg';
}

export function DataTable<T>({ columns, rows, getRowId, caption, onRowClick, className, initialSort, emptyLabel = 'No rows' }: {
  columns: Column<T>[]; rows: T[]; getRowId: (r: T) => string; caption: string; onRowClick?: (r: T) => void; className?: string;
  initialSort?: { key: string; dir: 'asc' | 'desc' }; emptyLabel?: string;
}) {
  const [sort, setSort] = React.useState(initialSort ?? null);
  const sorted = React.useMemo(() => {
    const col = columns.find((c) => c.key === sort?.key);
    if (!sort || !col?.sortValue) return rows;
    const f = col.sortValue, m = sort.dir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = f(a), y = f(b);
      if (x == null) return 1; if (y == null) return -1;
      return (x < y ? -1 : x > y ? 1 : 0) * m;
    });
  }, [rows, columns, sort]);
  const hide = (h?: 'md' | 'lg') => (h === 'md' ? 'max-md:hidden' : h === 'lg' ? 'max-lg:hidden' : '');
  return (
    <div className={cn('overflow-x-auto border border-border bg-surface/70', className)}>
      <table className="w-full border-collapse text-left text-[13px]">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border bg-bg/60">
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th key={c.key} scope="col" aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : c.sortValue ? 'none' : undefined}
                  className={cn('h-9 px-3 font-normal', c.align === 'right' && 'text-right', hide(c.hideBelow), c.className)}>
                  {c.sortValue ? (
                    <button type="button" className={cn('mono-label inline-flex items-center gap-1.5 hover:text-text', active && 'text-accent')}
                      onClick={() => setSort((s) => (s?.key === c.key ? (s.dir === 'asc' ? { key: c.key, dir: 'desc' } : null) : { key: c.key, dir: 'asc' }))}>
                      {c.header}
                      {active ? (sort!.dir === 'asc' ? <ArrowUp aria-hidden size={11} /> : <ArrowDown aria-hidden size={11} />) : <ChevronsUpDown aria-hidden size={11} className="opacity-40" />}
                    </button>
                  ) : <span className="mono-label">{c.header}</span>}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && <tr><td colSpan={columns.length} className="px-3 py-8 text-center text-muted">{emptyLabel}</td></tr>}
          {sorted.map((r) => (
            <tr key={getRowId(r)} onClick={onRowClick ? () => onRowClick(r) : undefined}
              className={cn('border-b border-border/60 last:border-0 hover:bg-white/[0.025]', onRowClick && 'cursor-pointer')}>
              {columns.map((c) => <td key={c.key} className={cn('h-10 px-3 align-middle', c.align === 'right' && 'text-right tabular', hide(c.hideBelow), c.className)}>{c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
