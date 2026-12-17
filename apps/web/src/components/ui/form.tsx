'use client';
import * as React from 'react';
import * as S from '@radix-ui/react-select';
import * as SW from '@radix-ui/react-switch';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

const field = 'w-full rounded-[3px] border border-border-strong bg-bg/70 px-3 text-sm text-text placeholder:text-muted/60 transition-colors hover:border-muted/50 focus-visible:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50 aria-[invalid=true]:border-danger';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(field, 'h-9', className)} {...p} />;
});
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, rows = 4, ...p }, ref) {
  return <textarea ref={ref} rows={rows} className={cn(field, 'resize-y py-2 leading-relaxed', className)} {...p} />;
});

export function Field({ label, htmlFor, hint, error, children, className }: { label: string; htmlFor: string; hint?: string; error?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('space-y-1.5', className)}>
      <label htmlFor={htmlFor} className="mono-label block">{label}</label>
      {error && React.isValidElement(children) ? React.cloneElement(children as React.ReactElement<Record<string, unknown>>, { 'aria-invalid': true }) : children}
      {error ? <p role="alert" className="text-xs text-danger">{error}</p> : hint ? <p className="text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export interface SelectOption { value: string; label: string; disabled?: boolean }
export function Select({ value, onValueChange, options, placeholder = 'Select…', id, className, disabled, ...aria }: {
  value?: string; onValueChange: (v: string) => void; options: SelectOption[]; placeholder?: string; id?: string; className?: string; disabled?: boolean; 'aria-label'?: string;
}) {
  return (
    <S.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <S.Trigger id={id} {...aria} className={cn(field, 'inline-flex h-9 items-center justify-between gap-2 text-left data-[placeholder]:text-muted/70', className)}>
        <S.Value placeholder={placeholder} />
        <S.Icon><ChevronDown aria-hidden size={14} className="text-muted" /></S.Icon>
      </S.Trigger>
      <S.Portal>
        <S.Content position="popper" sideOffset={4} className="z-[80] max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-[3px] border border-border-strong bg-elevated shadow-xl animate-fade-in">
          <S.Viewport className="p-1">
            {options.map((o) => (
              <S.Item key={o.value} value={o.value} disabled={o.disabled} className="relative flex cursor-default select-none items-center rounded-[2px] py-1.5 pl-7 pr-3 text-sm text-text outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-accent/10 data-[highlighted]:text-accent">
                <S.ItemIndicator className="absolute left-2"><Check aria-hidden size={12} /></S.ItemIndicator>
                <S.ItemText>{o.label}</S.ItemText>
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  );
}

export function Switch({ className, ...p }: React.ComponentPropsWithoutRef<typeof SW.Root>) {
  return (
    <SW.Root className={cn('relative h-5 w-9 shrink-0 rounded-[3px] border border-border-strong bg-bg transition-colors data-[state=checked]:border-accent data-[state=checked]:bg-accent/20 disabled:opacity-50', className)} {...p}>
      <SW.Thumb className="block size-3.5 translate-x-[3px] rounded-[2px] bg-muted transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-accent" />
    </SW.Root>
  );
}
