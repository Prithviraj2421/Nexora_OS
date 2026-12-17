import { cn } from '@/lib/cn';
import { formatUsd } from '@nexora/contracts';

/**
 * Stacked budget bar: consumed | reserved | available (all integer µUSD).
 * Exposed as an image with a complete textual description; segments are also distinguishable by pattern, not colour alone.
 */
export function MeterBar({ limitMicro, consumedMicro, reservedMicro, label, className, showLegend = true, warnPercent = 80 }: {
  limitMicro: number; consumedMicro: number; reservedMicro: number; label: string; className?: string; showLegend?: boolean; warnPercent?: number;
}) {
  const limit = Math.max(0, limitMicro);
  const used = consumedMicro + reservedMicro;
  const available = Math.max(0, limit - used);
  const pct = (n: number) => (limit > 0 ? Math.min(100, (n / limit) * 100) : 0);
  const usedPct = pct(used);
  const hot = usedPct >= 100 ? 'danger' : usedPct >= warnPercent ? 'warn' : 'accent';
  const desc = `${label}: ${formatUsd(consumedMicro)} consumed, ${formatUsd(reservedMicro)} reserved, ${formatUsd(available)} available of ${formatUsd(limit)} limit (${usedPct.toFixed(1)}% committed)`;
  return (
    <div className={cn('space-y-2', className)}>
      <div role="img" aria-label={desc} className="flex h-3 w-full overflow-hidden border border-border-strong bg-bg">
        <div className={cn('h-full transition-[width] duration-500', hot === 'danger' ? 'bg-danger' : hot === 'warn' ? 'bg-warn' : 'bg-accent')} style={{ width: `${pct(consumedMicro)}%` }} />
        <div className="h-full border-l border-bg opacity-70 transition-[width] duration-500" style={{ width: `${pct(reservedMicro)}%`, backgroundImage: 'repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 5px)', color: hot === 'danger' ? '#f87171' : hot === 'warn' ? '#fbbf24' : '#5eead4' }} />
      </div>
      {showLegend && (
        <dl className="grid grid-cols-3 gap-2 font-mono text-[11px] text-muted">
          <div><dt className="mono-label mb-1 flex items-center gap-1.5"><span aria-hidden className="size-2 bg-accent" />Consumed</dt><dd className="tabular text-text">{formatUsd(consumedMicro)}</dd></div>
          <div><dt className="mono-label mb-1 flex items-center gap-1.5"><span aria-hidden className="size-2 border border-accent" style={{ backgroundImage: 'repeating-linear-gradient(135deg, #5eead4 0 1px, transparent 1px 3px)' }} />Reserved</dt><dd className="tabular text-text">{formatUsd(reservedMicro)}</dd></div>
          <div><dt className="mono-label mb-1 flex items-center gap-1.5"><span aria-hidden className="size-2 border border-border-strong" />Available</dt><dd className="tabular text-text">{formatUsd(available)}</dd></div>
        </dl>
      )}
    </div>
  );
}
