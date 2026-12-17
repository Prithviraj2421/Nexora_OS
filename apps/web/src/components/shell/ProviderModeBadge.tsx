'use client';
import { FlaskConical, Zap, CircleHelp } from 'lucide-react';
import { useSettings } from '@/hooks/useSettings';
import { Tooltip } from '@/components/ui';
import { cn } from '@/lib/cn';

/** Prominent provider mode: SIMULATED (amber outline) vs LIVE MODEL (accent). Unknown until /api/settings answers. */
export function ProviderModeBadge({ className }: { className?: string }) {
  const { view, isPending, isError } = useSettings();
  const mode = view.mode;
  const live = mode === 'live';
  const known = mode !== null;
  const Icon = live ? Zap : known ? FlaskConical : CircleHelp;
  const label = live ? 'LIVE MODEL' : known ? 'SIMULATED' : isPending ? 'MODE …' : 'MODE UNKNOWN';
  const tip = live ? 'Agents call a real model provider. Costs are real.' : known ? 'Deterministic simulation. No real model calls; cost shown is simulated.' : isError ? 'Could not read provider mode from /api/settings.' : 'Reading provider mode…';
  return (
    <Tooltip content={tip}>
      <span data-testid="provider-mode" data-mode={mode ?? 'unknown'}
        className={cn('inline-flex h-8 items-center gap-2 whitespace-nowrap border px-2.5 font-mono text-[11px] font-medium tracking-[0.16em]',
          live ? 'border-accent bg-accent/10 text-accent' : known ? 'border-warn text-warn' : 'border-border-strong text-muted', className)}>
        <Icon aria-hidden size={13} strokeWidth={2.25} />
        <span><span className="sr-only">Provider mode: </span>{label}</span>
      </span>
    </Tooltip>
  );
}
