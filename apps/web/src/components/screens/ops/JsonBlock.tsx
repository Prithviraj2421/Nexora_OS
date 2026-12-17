import { cn } from '@/lib/cn';

/** Pretty JSON as escaped text (never HTML), height-capped. */
export function JsonBlock({ value, className, max = 6000 }: { value: unknown; className?: string; max?: number }) {
  let text: string;
  try { text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? 'null'; } catch { text = String(value); }
  const cut = text.length > max;
  return (
    <pre className={cn('max-h-64 overflow-auto whitespace-pre-wrap border border-border bg-bg p-3 font-mono text-[11px] leading-relaxed text-text/85 [overflow-wrap:anywhere]', className)}>
      {cut ? `${text.slice(0, max)}\n… (${(text.length - max).toLocaleString('en-US')} more characters)` : text}
    </pre>
  );
}
