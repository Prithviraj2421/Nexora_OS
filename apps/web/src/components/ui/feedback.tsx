'use client';
import * as React from 'react';
import { LoaderCircle, TriangleAlert, RotateCw } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from './button';
import type { ApiError } from '@/lib/api';

export function Spinner({ size = 16, className, label }: { size?: number; className?: string; label?: string }) {
  return <span role={label ? 'status' : undefined} aria-label={label} className={cn('inline-grid place-items-center text-accent', className)}><LoaderCircle aria-hidden size={size} className="animate-spin-slow" /></span>;
}

export function Skeleton({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div aria-hidden className={cn('skeleton-sweep rounded-[2px] bg-elevated/70', className)} {...p} />;
}

export function SkeletonRows({ rows = 5, className }: { rows?: number; className?: string }) {
  return (
    <div role="status" aria-label="Loading" className={cn('space-y-2', className)}>
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-9" style={{ opacity: 1 - i * 0.14 }} />)}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function Progress({ value, label, className, tone = 'accent' }: { value: number; label: string; className?: string; tone?: 'accent' | 'warn' | 'danger' }) {
  const v = Math.max(0, Math.min(100, value));
  const color = tone === 'warn' ? 'bg-warn' : tone === 'danger' ? 'bg-danger' : 'bg-accent';
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v)} className={cn('h-1.5 w-full overflow-hidden bg-border', className)}>
      <div className={cn('h-full transition-[width] duration-500 ease-[var(--ease-instrument)]', color)} style={{ width: `${v}%` }} />
    </div>
  );
}

/** Honest empty state: says what is missing, why, and what to do. */
export function EmptyState({ title, description, action, icon, className, compact }: {
  title: string; description?: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode; className?: string; compact?: boolean;
}) {
  return (
    <div className={cn('relative flex flex-col items-start gap-3 border border-dashed border-border-strong/70 bg-bg/40', compact ? 'p-5' : 'p-8 md:p-10', className)}>
      <div aria-hidden className="grid size-10 place-items-center border border-border-strong text-accent">
        {icon ?? <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 12h4m8 0h4M12 4v4m0 8v4" /><circle cx="12" cy="12" r="2.5" /></svg>}
      </div>
      <div>
        <h3 className="font-display text-lg font-medium text-text">{title}</h3>
        {description && <p className="mt-1 max-w-md text-sm leading-relaxed text-muted">{description}</p>}
      </div>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = 'Could not load this data', retrying, className, compact }: {
  error?: unknown; onRetry?: () => void; title?: string; retrying?: boolean; className?: string; compact?: boolean;
}) {
  const e = error as Partial<ApiError> | undefined;
  const msg = e?.message ?? 'Something went wrong.';
  const code = e?.code ?? (e?.status != null ? `HTTP_${e.status}` : undefined);
  return (
    <div role="alert" className={cn('flex flex-col items-start gap-3 border border-danger/40 bg-danger/[0.04]', compact ? 'p-4' : 'p-6 md:p-8', className)}>
      <div className="flex items-center gap-2 text-danger"><TriangleAlert aria-hidden size={16} /><span className="mono-label text-danger">Error{code ? ` · ${code}` : ''}</span></div>
      <div>
        <h3 className="font-display text-lg font-medium text-text">{title}</h3>
        <p className="mt-1 max-w-lg text-sm text-muted">{msg}</p>
      </div>
      {onRetry && <Button size="sm" variant="secondary" onClick={onRetry} loading={retrying}><RotateCw aria-hidden size={14} />Retry</Button>}
    </div>
  );
}
