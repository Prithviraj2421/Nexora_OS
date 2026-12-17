'use client';
import * as React from 'react';
import * as T from '@radix-ui/react-tooltip';
import { cn } from '@/lib/cn';
import { Kbd } from './misc';

export const TooltipProvider = ({ children }: { children: React.ReactNode }) => <T.Provider delayDuration={250} skipDelayDuration={100}>{children}</T.Provider>;

export function Tooltip({ content, children, side = 'bottom', shortcut, className }: { content: React.ReactNode; children: React.ReactElement; side?: 'top' | 'right' | 'bottom' | 'left'; shortcut?: string; className?: string }) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={6} className={cn('z-[70] flex items-center gap-2 rounded-[3px] border border-border-strong bg-elevated px-2 py-1 text-xs text-text shadow-lg animate-fade-in', className)}>
          {content}{shortcut && <Kbd>{shortcut}</Kbd>}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
