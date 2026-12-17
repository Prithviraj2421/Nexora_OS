'use client';
import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { motion } from 'motion/react';
import { Menu } from 'lucide-react';
import { MOBILE_PRIMARY, NAV, isActive } from '@/lib/nav';
import { usePendingApprovals } from '@/hooks/usePendingApprovals';
import { Sheet, SheetContent } from '@/components/ui';
import { NavList, CountBadge } from './Rail';
import { Wordmark } from './BrandMark';
import { cn } from '@/lib/cn';

export function MobileTabBar() {
  const pathname = usePathname();
  const { count } = usePendingApprovals();
  const [open, setOpen] = useState(false);
  const primary = NAV.filter((n) => MOBILE_PRIMARY.includes(n.href));
  return (
    <>
      <nav aria-label="Primary mobile" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        {primary.map((n) => {
          const active = isActive(pathname, n.href);
          return (
            <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined} className={cn('relative flex h-14 flex-col items-center justify-center gap-1 text-[10px] font-medium uppercase tracking-wider', active ? 'text-accent' : 'text-muted')}>
              {active && <motion.span layoutId="tab-active" aria-hidden className="absolute inset-x-3 top-0 h-0.5 bg-accent" />}
              <span className="relative"><n.icon aria-hidden size={19} strokeWidth={1.75} />{n.badge === 'approvals' && count > 0 && <CountBadge count={count} className="absolute -right-3 -top-2" />}</span>
              {n.short}
            </Link>
          );
        })}
        <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} className="flex h-14 flex-col items-center justify-center gap-1 text-[10px] font-medium uppercase tracking-wider text-muted">
          <Menu aria-hidden size={19} strokeWidth={1.75} />More
        </button>
      </nav>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent title="All sections" side="left">
          <div className="border-b border-border px-4 py-4"><Wordmark withTagline /></div>
          <NavList collapsed={false} layoutId="drawer-active" onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
