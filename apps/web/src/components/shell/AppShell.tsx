'use client';
import { usePathname } from 'next/navigation';
import { useEventStream } from '@/hooks/useEventStream';
import { Rail } from './Rail';
import { TopBar } from './TopBar';
import { MobileTabBar } from './MobileNav';
import { CommandPalette } from './CommandPalette';
import { AuthGuard } from './AuthGuard';

const BARE_ROUTES = ['/login'];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const bare = BARE_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));
  return bare ? <><AuthGuard />{children}</> : <ShellFrame>{children}</ShellFrame>;
}

function ShellFrame({ children }: { children: React.ReactNode }) {
  useEventStream(true);
  return (
    <>
      <AuthGuard />
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:bg-accent focus:px-4 focus:py-2 focus:font-medium focus:text-bg">Skip to main content</a>
      <div className="flex min-h-dvh">
        <Rail />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar />
          <main id="main-content" tabIndex={-1} className="page-enter mx-auto w-full max-w-[1680px] flex-1 px-4 pb-28 pt-6 outline-none md:px-8 md:pb-12 md:pt-8">{children}</main>
        </div>
      </div>
      <MobileTabBar />
      <CommandPalette />
    </>
  );
}
