'use client';
import { useLiveStore } from '@/stores/live';
import { Tooltip } from '@/components/ui';
import { cn } from '@/lib/cn';

const META = {
  open: { label: 'Live', dot: 'bg-ok', text: 'text-ok', shape: 'rounded-full' },
  connecting: { label: 'Connecting', dot: 'bg-accent-2 animate-blink', text: 'text-accent-2', shape: 'rounded-full' },
  reconnecting: { label: 'Reconnecting', dot: 'bg-warn animate-blink', text: 'text-warn', shape: 'rotate-45' },
  idle: { label: 'Offline', dot: 'bg-muted', text: 'text-muted', shape: 'rotate-45' },
  closed: { label: 'Offline', dot: 'bg-muted', text: 'text-muted', shape: 'rotate-45' },
} as const;

/** SSE connection state: dot shape + text label, never colour alone. */
export function ConnectionIndicator({ className }: { className?: string }) {
  const conn = useLiveStore((s) => s.connection);
  const retry = useLiveStore((s) => s.retryInMs);
  const m = META[conn];
  const tip = conn === 'open' ? 'Event stream connected' : conn === 'reconnecting' && retry ? `Event stream lost. Retrying in ${Math.ceil(retry / 1000)}s` : `Event stream: ${m.label.toLowerCase()}`;
  return (
    <Tooltip content={tip}>
      <span role="status" aria-label={`Event stream ${m.label}`} className={cn('inline-flex h-8 items-center gap-2 px-2 font-mono text-[11px] uppercase tracking-wider', m.text, className)}>
        <span aria-hidden className={cn('size-2', m.dot, m.shape)} />
        <span className="max-sm:sr-only">{m.label}</span>
      </span>
    </Tooltip>
  );
}
