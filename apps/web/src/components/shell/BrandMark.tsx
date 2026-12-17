import { cn } from '@/lib/cn';

/**
 * NEXORA mark: an open orbital ring (governed boundary) holding a rotated square core (the OS)
 * with two satellite nodes joined by a hairline (orchestrated agents). Original artwork.
 */
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" role="img" aria-label="NEXORA OS" className={className}>
      <path d="M26.2 9.6A12.5 12.5 0 1 0 28.5 16" stroke="#5EEAD4" strokeWidth="1.75" strokeLinecap="round" />
      <path d="M16 10.2 21.8 16 16 21.8 10.2 16Z" fill="#5EEAD4" />
      <path d="M16 13.4 18.6 16 16 18.6 13.4 16Z" fill="#090C12" />
      <path d="M26.2 9.6 21.8 16" stroke="#60A5FA" strokeWidth="1" />
      <circle cx="26.2" cy="9.6" r="2.1" fill="#60A5FA" />
      <circle cx="28.5" cy="16" r="1.5" fill="#090C12" stroke="#60A5FA" strokeWidth="1.25" />
    </svg>
  );
}

export function Wordmark({ className, withTagline }: { className?: string; withTagline?: boolean }) {
  return (
    <div className={cn('leading-none', className)}>
      <div className="font-display text-[15px] font-bold tracking-[0.28em] text-text">NEXORA <span className="text-accent">OS</span></div>
      {withTagline && <div className="mt-1.5 text-[11px] tracking-wide text-muted">Orchestrate intelligence. Govern autonomy.</div>}
    </div>
  );
}
