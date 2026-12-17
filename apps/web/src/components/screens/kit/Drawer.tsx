'use client';
import * as React from 'react';
import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { restoreFocusOnClose } from '@/components/ui/restore-focus';

/** Wide right-anchored inspector. Full-width on mobile. Radix gives the focus trap, Esc and labelled title. */
export function Drawer({ open, onOpenChange, title, kicker, description, children, width = 'lg', footer }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: React.ReactNode; kicker?: string; description?: string; children: React.ReactNode; width?: 'md' | 'lg' | 'xl'; footer?: React.ReactNode;
}) {
  const w = width === 'xl' ? 'md:w-[min(56rem,92vw)]' : width === 'lg' ? 'md:w-[min(40rem,92vw)]' : 'md:w-[min(30rem,92vw)]';
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[60] bg-bg/70 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <D.Content onCloseAutoFocus={restoreFocusOnClose} className={cn('fixed inset-y-0 right-0 z-[61] flex w-full flex-col border-l border-border-strong bg-surface shadow-2xl data-[state=open]:animate-slide-in-right', w)}>
          <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div className="min-w-0">
              {kicker && <p className="mono-label mb-2 flex items-center gap-2"><span aria-hidden className="h-px w-5 bg-accent" />{kicker}</p>}
              <D.Title className="font-display text-xl font-semibold leading-tight tracking-tight text-text">{title}</D.Title>
              <D.Description className={description ? 'mt-1 text-sm text-muted' : 'sr-only'}>{description ?? 'Details'}</D.Description>
            </div>
            <D.Close aria-label="Close panel" className="grid size-9 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-white/5 hover:text-text"><X aria-hidden size={16} /></D.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          {footer && <footer className="border-t border-border bg-bg/60 px-5 py-3">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** Centered modal for forms that need more room than the stock DialogContent. */
export function Modal({ open, onOpenChange, title, description, children, footer, wide }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[60] bg-bg/75 backdrop-blur-[2px] data-[state=open]:animate-fade-in" />
        <D.Content onCloseAutoFocus={restoreFocusOnClose} className={cn('fixed inset-0 z-[61] m-auto flex h-fit max-h-[92dvh] w-[min(96vw,var(--w))] flex-col border border-border-strong bg-surface shadow-2xl data-[state=open]:animate-fade-in')} style={{ ['--w' as string]: wide ? '52rem' : '36rem' }}>
          <span aria-hidden className="absolute -left-px -top-px size-2.5 border-l border-t border-accent" />
          <span aria-hidden className="absolute -bottom-px -right-px size-2.5 border-b border-r border-accent" />
          <header className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div>
              <D.Title className="font-display text-xl font-semibold tracking-tight">{title}</D.Title>
              <D.Description className={description ? 'mt-1 text-sm text-muted' : 'sr-only'}>{description ?? title}</D.Description>
            </div>
            <D.Close aria-label="Close dialog" className="grid size-9 shrink-0 place-items-center rounded-[3px] text-muted hover:bg-white/5 hover:text-text"><X aria-hidden size={16} /></D.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">{children}</div>
          {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border bg-bg/60 px-5 py-3">{footer}</footer>}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
