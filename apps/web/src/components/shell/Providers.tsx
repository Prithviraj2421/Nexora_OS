'use client';
import { useEffect, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { MotionConfig } from 'motion/react';
import { makeQueryClient } from '@/lib/query';
import { usePrefs } from '@/stores/live';
import { TooltipProvider, ToastProvider } from '@/components/ui';
import { AppShell } from './AppShell';

export function Providers({ children }: { children: React.ReactNode }) {
  const [qc] = useState(makeQueryClient);
  const paused = usePrefs((s) => s.pauseAnimations);
  useEffect(() => { void usePrefs.persist.rehydrate(); }, []);
  useEffect(() => { document.documentElement.dataset.motion = paused ? 'paused' : 'running'; }, [paused]);
  return (
    <QueryClientProvider client={qc}>
      <MotionConfig reducedMotion={paused ? 'always' : 'user'}>
        <TooltipProvider>
          <ToastProvider><AppShell>{children}</AppShell></ToastProvider>
        </TooltipProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
