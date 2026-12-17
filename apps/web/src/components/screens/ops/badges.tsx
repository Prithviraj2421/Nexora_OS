import * as React from 'react';
import { Ban, Database, FileText, FlaskConical, Mail, Radio, ShieldAlert, Trash2, Wallet, KeyRound, type LucideIcon } from 'lucide-react';
import { Badge, StatusPill } from '@/components/ui';
import { humanize } from '@/lib/format';
import { cn } from '@/lib/cn';

/** LIVE vs SIMULATED is always spelled out (icon + text), never colour-only. */
export function ModeBadge({ simulated, size = 'md', className }: { simulated: boolean; size?: 'sm' | 'md'; className?: string }) {
  return simulated
    ? <Badge size={size} tone="warn" className={className} icon={<FlaskConical size={size === 'sm' ? 11 : 12} />} title="Produced by the deterministic simulation provider. Nothing was billed.">Simulated</Badge>
    : <Badge size={size} tone="accent" className={className} icon={<Radio size={size === 'sm' ? 11 : 12} />} title="Produced by a live model provider.">Live</Badge>;
}

const CATEGORY: Record<string, { icon: LucideIcon; label: string }> = {
  external_communication: { icon: Mail, label: 'External communication' },
  publication: { icon: FileText, label: 'Publication' },
  destructive_change: { icon: Trash2, label: 'Destructive change' },
  data_export: { icon: Database, label: 'Data export' },
  budget_change: { icon: Wallet, label: 'Budget change' },
  restricted_access: { icon: KeyRound, label: 'Restricted access' },
  none: { icon: Ban, label: 'No category' },
};
export function categoryMeta(c: string) { return CATEGORY[c] ?? { icon: ShieldAlert, label: humanize(c) }; }

export function RiskIndicator({ level, category, size = 'sm', className }: { level: string; category: string; size?: 'sm' | 'md'; className?: string }) {
  const m = categoryMeta(category); const Icon = m.icon;
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-1', className)}>
      <StatusPill domain="risk" status={level} size={size} />
      {category !== 'none' && <span className="inline-flex items-center gap-1 text-[11px] text-muted"><Icon aria-hidden size={12} />{m.label}</span>}
    </span>
  );
}

export const RISK_RANK: Record<string, number> = { low: 0, medium: 1, high: 2, critical: 3 };
export const RISK_STRIPE: Record<string, string> = { low: 'bg-ok', medium: 'bg-accent-2', high: 'bg-warn', critical: 'bg-danger' };

/** "2h 05m" style countdown for an ISO expiry; negative values read "expired". */
export function formatCountdown(expiresAt: string | null, now: number): { text: string; expired: boolean; urgent: boolean } {
  if (!expiresAt) return { text: 'no expiry', expired: false, urgent: false };
  const ms = new Date(expiresAt).getTime() - now;
  if (ms <= 0) return { text: 'expired', expired: true, urgent: true };
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const text = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : m > 0 ? `${m}m ${String(sec).padStart(2, '0')}s` : `${sec}s`;
  return { text, expired: false, urgent: ms < 10 * 60_000 };
}
