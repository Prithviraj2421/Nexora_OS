'use client';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { Search, ShieldCheck } from 'lucide-react';
import { NAV, isActive } from '@/lib/nav';
import { useLiveStore } from '@/stores/live';
import { useSettings } from '@/hooks/useSettings';
import { usePendingApprovals } from '@/hooks/usePendingApprovals';
import { ProviderModeBadge } from './ProviderModeBadge';
import { ConnectionIndicator } from './ConnectionIndicator';
import { CountBadge } from './Rail';
import { BrandMark } from './BrandMark';
import { Kbd, Tooltip } from '@/components/ui';

export function TopBar() {
  const pathname = usePathname();
  const setPalette = useLiveStore((s) => s.setPaletteOpen);
  const { view } = useSettings();
  const { count } = usePendingApprovals();
  const section = NAV.find((n) => isActive(pathname, n.href))?.label ?? 'NEXORA OS';
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-bg/85 px-3 backdrop-blur md:px-5">
      <BrandMark size={24} className="md:hidden" />
      <div className="min-w-0">
        <p className="mono-label max-sm:hidden">Workspace</p>
        <p className="truncate font-display text-sm font-semibold leading-tight text-text" title={view.workspaceName}>{view.workspaceName}<span className="text-muted max-md:hidden"> / {section}</span></p>
      </div>
      <div className="ml-auto flex items-center gap-1.5 md:gap-3">
        <button type="button" onClick={() => setPalette(true)} aria-label="Open command palette" aria-keyshortcuts="Control+K Meta+K"
          className="hidden h-8 items-center gap-3 border border-border-strong bg-surface px-3 text-xs text-muted hover:border-accent/50 hover:text-text md:inline-flex lg:min-w-56">
          <Search aria-hidden size={14} /><span className="flex-1 text-left">Search or jump…</span><Kbd>Ctrl K</Kbd>
        </button>
        <button type="button" onClick={() => setPalette(true)} aria-label="Open command palette" className="grid size-8 place-items-center text-muted hover:text-text md:hidden"><Search aria-hidden size={18} /></button>
        <Tooltip content={count > 0 ? `${count} approval${count === 1 ? '' : 's'} waiting for a decision` : 'No approvals pending'}>
          <Link href="/approvals" aria-label={`Approvals: ${count} pending`} className="relative inline-flex h-8 items-center gap-2 border border-border-strong px-2.5 text-muted hover:border-warn/60 hover:text-text">
            <ShieldCheck aria-hidden size={15} /><span className="font-mono text-[11px] uppercase tracking-wider max-xl:sr-only">Pending</span>
            <span className={count > 0 ? '' : 'text-muted'}>{count > 0 ? <CountBadge count={count} /> : <span className="font-mono text-[11px]">0</span>}</span>
          </Link>
        </Tooltip>
        <ConnectionIndicator />
        <ProviderModeBadge />
      </div>
    </header>
  );
}
