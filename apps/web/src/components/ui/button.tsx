'use client';
import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/cn';
import { Spinner } from './feedback';
import { Tooltip } from './tooltip';

export const buttonVariants = cva(
  'inline-flex shrink-0 select-none items-center justify-center gap-2 whitespace-nowrap rounded-[3px] font-sans font-medium transition-[background-color,border-color,color,transform] duration-150 active:translate-y-px disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-bg hover:bg-accent/90 font-semibold',
        secondary: 'border border-border-strong bg-elevated text-text hover:border-accent/50 hover:bg-[#1a2536]',
        outline: 'border border-accent/50 text-accent hover:bg-accent/10',
        ghost: 'text-muted hover:bg-white/5 hover:text-text',
        danger: 'border border-danger/50 bg-danger/10 text-danger hover:bg-danger/20',
      },
      size: { sm: 'h-8 px-3 text-xs', md: 'h-9 px-4 text-sm', lg: 'h-11 px-5 text-sm' },
    },
    defaultVariants: { variant: 'secondary', size: 'md' },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean; loading?: boolean;
}
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button({ className, variant, size, asChild, loading, disabled, children, type, ...p }, ref) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp ref={ref} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || loading} aria-busy={loading || undefined} type={asChild ? undefined : (type ?? 'button')} {...p}>
      {asChild ? children : (<>{loading && <Spinner size={14} />}{children}</>)}
    </Comp>
  );
});

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'aria-label'> {
  label: string; icon: React.ReactNode; tooltip?: boolean; shortcut?: string;
}
/** Icon-only button. `label` is mandatory: it becomes aria-label and the tooltip text. */
export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, icon, tooltip = true, shortcut, className, size = 'md', variant = 'ghost', ...p }, ref) {
  const dim = size === 'sm' ? 'size-8' : size === 'lg' ? 'size-11' : 'size-9';
  const btn = (
    <Button ref={ref} variant={variant} size={size} aria-label={label} className={cn(dim, 'px-0', className)} {...p}>
      <span aria-hidden className="grid place-items-center">{icon}</span>
    </Button>
  );
  return tooltip ? <Tooltip content={label} shortcut={shortcut}>{btn}</Tooltip> : btn;
});
