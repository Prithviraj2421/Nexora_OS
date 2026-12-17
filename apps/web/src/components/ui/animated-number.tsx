'use client';
import { useEffect, useRef } from 'react';
import { animate, useReducedMotion } from 'motion/react';
import { formatUsd } from '@nexora/contracts';
import { usePrefs } from '@/stores/live';
import { formatCompact, formatNumber } from '@/lib/format';

export type NumberKind = 'usd' | 'int' | 'compact';
const fmt = (kind: NumberKind, v: number, digits: number) => (kind === 'usd' ? formatUsd(Math.round(v), digits) : kind === 'compact' ? formatCompact(Math.round(v)) : formatNumber(Math.round(v)));

/** Number that eases to its new value. µUSD values are formatted with formatUsd. Honors reduced motion + pause pref. */
export function AnimatedNumber({ value, kind = 'int', digits = 4, className }: { value: number; kind?: NumberKind; digits?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(value);
  const reduce = useReducedMotion();
  const paused = usePrefs((s) => s.pauseAnimations);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const from = prev.current; prev.current = value;
    if (reduce || paused || from === value) { el.textContent = fmt(kind, value, digits); return; }
    const c = animate(from, value, { duration: 0.6, ease: [0.22, 1, 0.36, 1], onUpdate: (v) => { el.textContent = fmt(kind, v, digits); } });
    return () => c.stop();
  }, [value, kind, digits, reduce, paused]);
  return <span ref={ref} className={className ? `tabular ${className}` : 'tabular'}>{fmt(kind, value, digits)}</span>;
}
