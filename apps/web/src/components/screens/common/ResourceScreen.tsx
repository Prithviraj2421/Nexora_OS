'use client';
import * as React from 'react';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { DataTable, EmptyState, ErrorState, SectionHeader, SkeletonRows, type Column } from '@/components/ui';
import type { QueryKey } from '@tanstack/react-query';

export interface ScreenHead { kicker: string; title: string; lede: string; actions?: React.ReactNode }
export interface EmptySpec { title: string; description: string; action?: React.ReactNode; icon?: React.ReactNode }

/** Page chrome shared by all section screens: editorial header + body. */
export function ScreenFrame({ head, children, toolbar }: { head: ScreenHead; children: React.ReactNode; toolbar?: React.ReactNode }) {
  return (
    <div className="space-y-8">
      <SectionHeader kicker={head.kicker} title={head.title} lede={head.lede} actions={head.actions} />
      {toolbar}
      {children}
    </div>
  );
}

/** Loading -> error(with retry) -> empty -> table. The standard list screen; never renders placeholder data. */
export function ResourceList<T>({ queryKey, path, query, columns, getRowId, caption, empty, onRowClick, initialSort }: {
  queryKey: QueryKey; path: string; query?: Record<string, string | number | boolean | null | undefined>;
  columns: Column<T>[]; getRowId: (r: T) => string; caption: string; empty: EmptySpec; onRowClick?: (r: T) => void; initialSort?: { key: string; dir: 'asc' | 'desc' };
}) {
  const q = useApiQuery<ListResponse<T> | T[]>(queryKey, path, query);
  if (q.isPending) return <SkeletonRows rows={6} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  const rows = itemsOf(q.data);
  if (rows.length === 0) return <EmptyState {...empty} />;
  return <DataTable columns={columns} rows={rows} getRowId={getRowId} caption={caption} onRowClick={onRowClick} initialSort={initialSort} />;
}
