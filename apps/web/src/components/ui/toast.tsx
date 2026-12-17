'use client';
import * as React from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { cn } from '@/lib/cn';

type ToastTone = 'ok' | 'danger' | 'info';
interface ToastItem { id: number; title: string; description?: string; tone: ToastTone }
interface Ctx { toast: (t: { title: string; description?: string; tone?: ToastTone; durationMs?: number }) => void }
const ToastCtx = React.createContext<Ctx | null>(null);

export function useToast(): Ctx {
  const c = React.useContext(ToastCtx);
  if (!c) throw new Error('useToast must be used inside <ToastProvider>');
  return c;
}

const ICON = { ok: CircleCheck, danger: CircleAlert, info: Info } as const;
const COLOR = { ok: 'text-ok border-ok/40', danger: 'text-danger border-danger/50', info: 'text-accent-2 border-accent-2/40' } as const;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<ToastItem[]>([]);
  const seq = React.useRef(0);
  const dismiss = React.useCallback((id: number) => setItems((l) => l.filter((t) => t.id !== id)), []);
  const toast = React.useCallback<Ctx['toast']>(({ title, description, tone = 'info', durationMs = 5000 }) => {
    const id = ++seq.current;
    setItems((l) => [...l.slice(-3), { id, title, description, tone }]);
    if (durationMs > 0) setTimeout(() => dismiss(id), durationMs);
  }, [dismiss]);
  const value = React.useMemo(() => ({ toast }), [toast]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div role="region" aria-label="Notifications" aria-live="polite" className="pointer-events-none fixed bottom-20 right-4 z-[90] flex w-[min(92vw,22rem)] flex-col gap-2 md:bottom-4">
        {items.map((t) => {
          const Icon = ICON[t.tone];
          return (
            <div key={t.id} role={t.tone === 'danger' ? 'alert' : 'status'} className={cn('pointer-events-auto flex items-start gap-3 border bg-elevated p-3 shadow-xl animate-toast-in', COLOR[t.tone])}>
              <Icon aria-hidden size={16} className="mt-0.5 shrink-0" />
              <div className="min-w-0 flex-1"><p className="text-sm font-medium text-text">{t.title}</p>{t.description && <p className="mt-0.5 text-xs text-muted">{t.description}</p>}</div>
              <button type="button" aria-label="Dismiss notification" onClick={() => dismiss(t.id)} className="text-muted hover:text-text"><X aria-hidden size={14} /></button>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}
