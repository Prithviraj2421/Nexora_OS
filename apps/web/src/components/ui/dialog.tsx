'use client';
import * as React from 'react';
import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from './button';
import { Input } from './form';
import { restoreFocusOnClose } from './restore-focus';

const overlay = 'fixed inset-0 z-[60] bg-bg/75 backdrop-blur-[2px] data-[state=open]:animate-fade-in';

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({ title, description, children, className, hideTitle }: { title: string; description?: string; children: React.ReactNode; className?: string; hideTitle?: boolean }) {
  return (
    <D.Portal>
      <D.Overlay className={overlay} />
      <D.Content onCloseAutoFocus={restoreFocusOnClose} className={cn('fixed left-1/2 top-1/2 z-[61] max-h-[88dvh] w-[min(92vw,34rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overflow-x-hidden border border-border-strong bg-surface p-6 shadow-2xl data-[state=open]:animate-pop-in', className)}>
        <span aria-hidden className="absolute left-0 top-0 size-2.5 border-l border-t border-accent" />
        <span aria-hidden className="absolute bottom-0 right-0 size-2.5 border-b border-r border-accent" />
        <D.Title className={cn('font-display text-xl font-semibold', hideTitle && 'sr-only')}>{title}</D.Title>
        {description ? <D.Description className="mt-1.5 text-sm text-muted">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
        <div className="mt-5">{children}</div>
        <D.Close aria-label="Close" className="absolute right-3 top-3 grid size-8 place-items-center rounded-[3px] text-muted hover:bg-white/5 hover:text-text"><X aria-hidden size={16} /></D.Close>
      </D.Content>
    </D.Portal>
  );
}

/** Edge-anchored drawer. */
export function SheetContent({ title, description, children, side = 'right', className }: { title: string; description?: string; children: React.ReactNode; side?: 'left' | 'right'; className?: string }) {
  return (
    <D.Portal>
      <D.Overlay className={overlay} />
      <D.Content onCloseAutoFocus={restoreFocusOnClose} className={cn('fixed inset-y-0 z-[61] flex w-[min(88vw,22rem)] flex-col border-border-strong bg-surface shadow-2xl', side === 'right' ? 'right-0 border-l data-[state=open]:animate-slide-in-right' : 'left-0 border-r data-[state=open]:animate-slide-in-left', className)}>
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <D.Title className="mono-label text-text">{title}</D.Title>
          <D.Close aria-label="Close" className="grid size-8 place-items-center rounded-[3px] text-muted hover:bg-white/5 hover:text-text"><X aria-hidden size={16} /></D.Close>
        </div>
        <D.Description className="sr-only">{description ?? title}</D.Description>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </D.Content>
    </D.Portal>
  );
}
export const Sheet = D.Root;

export function ConfirmDialog({ open, onOpenChange, title, description, confirmLabel = 'Confirm', cancelLabel = 'Cancel', destructive, confirmText, onConfirm, pending }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description: React.ReactNode; confirmLabel?: string; cancelLabel?: string;
  destructive?: boolean; /** type-to-confirm: the user must type this exact string */ confirmText?: string; onConfirm: () => void | Promise<void>; pending?: boolean;
}) {
  const [typed, setTyped] = React.useState('');
  React.useEffect(() => { if (!open) setTyped(''); }, [open]);
  const ok = !confirmText || typed === confirmText;
  const [busy, setBusy] = React.useState(false);
  const run = async () => { setBusy(true); try { await onConfirm(); onOpenChange(false); } finally { setBusy(false); } };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} className={destructive ? 'border-danger/50' : undefined}>
        <div className="text-sm leading-relaxed text-muted">{description}</div>
        {confirmText && (
          <div className="mt-4 space-y-1.5">
            <label htmlFor="confirm-text" className="text-xs text-muted">Type <code className="font-mono text-text">{confirmText}</code> to confirm</label>
            <Input id="confirm-text" value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} aria-invalid={typed.length > 0 && !ok} />
          </div>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{cancelLabel}</Button>
          <Button variant={destructive ? 'danger' : 'primary'} disabled={!ok} loading={busy || pending} onClick={() => void run()}>{confirmLabel}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
