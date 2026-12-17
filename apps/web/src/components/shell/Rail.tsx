'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { motion } from 'motion/react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { NAV, isActive } from '@/lib/nav';
import { usePrefs } from '@/stores/live';
import { usePendingApprovals } from '@/hooks/usePendingApprovals';
import { BrandMark, Wordmark } from './BrandMark';
import { IconButton, Tooltip } from '@/components/ui';
import { cn } from '@/lib/cn';

export function CountBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return <span aria-label={`${count} pending`} className={cn('inline-flex h-4 min-w-4 items-center justify-center bg-warn px-1 font-mono text-[10px] font-bold text-bg', className)}>{count > 99 ? '99+' : count}</span>;
}

/** NavList is shared by the desktop rail and the mobile drawer. */
export function NavList({ collapsed, onNavigate, layoutId = 'rail-active' }: { collapsed: boolean; onNavigate?: () => void; layoutId?: string }) {
  const pathname = usePathname();
  const { count } = usePendingApprovals();
  return (
    <nav aria-label="Primary" className="flex flex-col gap-0.5 px-2 py-3">
      {NAV.map((n) => {
        const active = isActive(pathname, n.href);
        const badge = n.badge === 'approvals' ? count : 0;
        const link = (
          <Link href={n.href} aria-current={active ? 'page' : undefined} onClick={onNavigate}
            className={cn('group relative flex h-10 items-center gap-3 px-3 text-sm transition-colors', active ? 'text-accent' : 'text-muted hover:bg-white/[0.04] hover:text-text', collapsed && 'justify-center px-0')}>
            {active && <motion.span layoutId={layoutId} aria-hidden className="absolute inset-0 border-l-2 border-accent bg-accent/[0.07]" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
            <span className="relative grid shrink-0 place-items-center"><n.icon aria-hidden size={18} strokeWidth={1.75} />{collapsed && badge > 0 && <span aria-hidden className="absolute -right-1 -top-1 size-2 bg-warn" />}</span>
            {!collapsed && <span className={cn('relative flex-1 truncate', layoutId === 'rail-active' && 'max-lg:hidden')}>{n.label}</span>}
            {!collapsed && badge > 0 && <CountBadge count={badge} className={cn('relative', layoutId === 'rail-active' && 'max-lg:hidden')} />}
            {collapsed && badge > 0 && <span className="sr-only">{badge} pending</span>}
          </Link>
        );
        return collapsed ? <Tooltip key={n.href} side="right" content={n.label}>{link}</Tooltip> : <div key={n.href}>{link}</div>;
      })}
    </nav>
  );
}

export function Rail() {
  const prefsCollapsed = usePrefs((s) => s.railCollapsed);
  const setCollapsed = usePrefs((s) => s.setRailCollapsed);
  // md (tablet): always icon-only via CSS. lg+: follows the preference.
  return (
    <aside aria-label="Sidebar" className={cn('sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-border bg-surface/90 md:flex', 'w-[var(--rail-w-collapsed)]', !prefsCollapsed && 'lg:w-[var(--rail-w)]')}>
      <div className={cn('flex h-14 items-center gap-3 border-b border-border px-4', prefsCollapsed && 'lg:justify-center lg:px-0', 'max-lg:justify-center max-lg:px-0')}>
        <BrandMark size={28} />
        {!prefsCollapsed && <Wordmark className="max-lg:hidden" />}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Two renderings so tablet is icon-only regardless of preference */}
        <div className="lg:hidden"><NavList collapsed layoutId="rail-active-t" /></div>
        <div className="max-lg:hidden"><NavList collapsed={prefsCollapsed} /></div>
      </div>
      <div className="hidden border-t border-border p-2 lg:block">
        <div className={cn('flex', prefsCollapsed ? 'justify-center' : 'justify-between items-center pl-2')}>
          {!prefsCollapsed && <span className="mono-label">v0.1 · operational</span>}
          <IconButton size="sm" label={prefsCollapsed ? 'Expand navigation' : 'Collapse navigation'} aria-expanded={!prefsCollapsed} onClick={() => setCollapsed(!prefsCollapsed)}
            icon={prefsCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />} />
        </div>
      </div>
    </aside>
  );
}
