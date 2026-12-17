import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';
import { statusMeta, TONE_BG, TONE_BORDER, TONE_TEXT, type StatusDomain, type Tone } from '@/lib/status';

const badge = cva('inline-flex items-center gap-1.5 whitespace-nowrap rounded-[3px] border px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wider', {
  variants: { size: { sm: 'text-[10px] px-1.5 py-px', md: '' } }, defaultVariants: { size: 'md' },
});

export function Badge({ tone = 'muted', icon, children, className, size, ...p }: { tone?: Tone; icon?: React.ReactNode } & VariantProps<typeof badge> & React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn(badge({ size }), TONE_BORDER[tone], TONE_BG[tone], TONE_TEXT[tone], className)} {...p}>{icon && <span aria-hidden className="grid place-items-center">{icon}</span>}{children}</span>;
}

/** Status -> colour + icon + label. Colour is never the only signal. */
export function StatusPill({ domain, status, size, className }: { domain: StatusDomain; status: string; size?: 'sm' | 'md'; className?: string }) {
  const m = statusMeta(domain, status);
  const Icon = m.icon;
  return (
    <Badge tone={m.tone} size={size} className={className} data-status={status}
      icon={<Icon size={size === 'sm' ? 11 : 12} strokeWidth={2.25} className={cn(m.spin && 'animate-spin-slow', m.pulse && 'animate-blink')} />}>
      {m.label}
    </Badge>
  );
}
