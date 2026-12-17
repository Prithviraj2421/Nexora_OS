'use client';
import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@/lib/api';

/** Redirects to /login as soon as any query or mutation fails with ApiError 401. */
export function AuthGuard() {
  const qc = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    const go = (e: unknown) => {
      if (isApiError(e) && e.status === 401 && !window.location.pathname.startsWith('/login')) {
        const next = pathname && pathname !== '/' ? `?next=${encodeURIComponent(pathname)}` : '';
        router.replace(`/login${next}`);
      }
    };
    const unsubQ = qc.getQueryCache().subscribe((ev) => { if (ev.type === 'updated' && ev.action.type === 'error') go(ev.action.error); });
    const unsubM = qc.getMutationCache().subscribe((ev) => { if (ev.type === 'updated' && ev.action.type === 'error') go(ev.action.error); });
    return () => { unsubQ(); unsubM(); };
  }, [qc, router, pathname]);
  return null;
}
