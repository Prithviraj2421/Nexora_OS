import * as React from 'react';
import { cn } from '@/lib/cn';

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cn('inline-flex h-5 min-w-5 items-center justify-center rounded-[3px] border border-border-strong bg-bg px-1 font-mono text-[10px] text-muted', className)}>{children}</kbd>;
}

/** Editorial section heading: mono kicker, display-font title, optional lede and actions. */
export function SectionHeader({ kicker, title, lede, actions, as: As = 'h1', className }: {
  kicker?: string; title: React.ReactNode; lede?: React.ReactNode; actions?: React.ReactNode; as?: 'h1' | 'h2' | 'h3'; className?: string;
}) {
  const size = As === 'h1' ? 'text-3xl md:text-[2.6rem] leading-[1.05]' : As === 'h2' ? 'text-xl' : 'text-base';
  return (
    <header className={cn('flex flex-wrap items-end justify-between gap-x-8 gap-y-4', className)}>
      <div className="min-w-0 max-w-2xl">
        {kicker && <p className="mono-label mb-3 flex items-center gap-2"><span aria-hidden className="inline-block h-px w-6 bg-accent" />{kicker}</p>}
        <As className={cn('font-display font-semibold tracking-tight text-text', size)}>{title}</As>
        {lede && <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted">{lede}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** Signature panel: hairline border, four corner ticks, mono label strip. */
export function PanelFrame({ label, meta, actions, children, className, bodyClassName, as: As = 'section', ...rest }: {
  label: string; meta?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; bodyClassName?: string; as?: 'section' | 'div' | 'aside';
} & Omit<React.HTMLAttributes<HTMLElement>, 'children'>) {
  const tick = 'pointer-events-none absolute size-2 border-accent/70';
  return (
    <As className={cn('relative flex min-h-0 flex-col border border-border bg-surface/85', className)} aria-label={label} {...rest}>
      <span aria-hidden className={cn(tick, '-left-px -top-px border-l border-t')} />
      <span aria-hidden className={cn(tick, '-right-px -top-px border-r border-t')} />
      <span aria-hidden className={cn(tick, '-bottom-px -left-px border-b border-l')} />
      <span aria-hidden className={cn(tick, '-bottom-px -right-px border-b border-r')} />
      <div className="flex min-h-10 items-center justify-between gap-3 border-b border-border px-4">
        <span className="mono-label flex items-center gap-2 text-text/80"><span aria-hidden className="size-1 bg-accent" />{label}</span>
        <div className="flex items-center gap-3 text-xs text-muted">{meta}{actions}</div>
      </div>
      <div className={cn('min-h-0 flex-1 p-4', bodyClassName)}>{children}</div>
    </As>
  );
}

export function Mono({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn('font-mono text-[0.8em] tracking-tight text-muted', className)}>{children}</span>;
}

export function VisuallyHidden({ children }: { children: React.ReactNode }) { return <span className="sr-only">{children}</span>; }
