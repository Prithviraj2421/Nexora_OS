'use client';
import * as React from 'react';
import * as T from '@radix-ui/react-tabs';
import { cn } from '@/lib/cn';

export const Tabs = T.Root;
export function TabsList({ className, ...p }: React.ComponentPropsWithoutRef<typeof T.List>) {
  return <T.List className={cn('no-scrollbar flex gap-1 overflow-x-auto border-b border-border', className)} {...p} />;
}
export function TabsTrigger({ className, ...p }: React.ComponentPropsWithoutRef<typeof T.Trigger>) {
  return <T.Trigger className={cn('relative -mb-px whitespace-nowrap border-b-2 border-transparent px-3 py-2 font-mono text-xs uppercase tracking-wider text-muted transition-colors hover:text-text data-[state=active]:border-accent data-[state=active]:text-accent', className)} {...p} />;
}
export function TabsContent({ className, ...p }: React.ComponentPropsWithoutRef<typeof T.Content>) {
  return <T.Content className={cn('pt-4 focus-visible:outline-none', className)} {...p} />;
}
