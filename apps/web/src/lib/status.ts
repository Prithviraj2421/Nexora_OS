import {
  Archive, Ban, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleX, Clock, Hand, Hourglass, LoaderCircle,
  Pause, Power, ShieldAlert, SkipForward, Wallet, type LucideIcon,
} from 'lucide-react';

/** Status colour is NEVER the only signal: every status carries an icon and a text label. */
export type Tone = 'ok' | 'warn' | 'danger' | 'accent' | 'info' | 'muted';
export interface StatusMeta { label: string; tone: Tone; icon: LucideIcon; spin?: boolean; pulse?: boolean }
export type StatusDomain = 'task' | 'run' | 'step' | 'approval' | 'agent' | 'risk';

const M = (label: string, tone: Tone, icon: LucideIcon, extra: Partial<StatusMeta> = {}): StatusMeta => ({ label, tone, icon, ...extra });

export const STATUS_MAP: Record<StatusDomain, Record<string, StatusMeta>> = {
  task: {
    draft: M('Draft', 'muted', CircleDashed), queued: M('Queued', 'info', Clock), running: M('Running', 'accent', LoaderCircle, { spin: true }),
    waiting_dependency: M('Waiting on dependency', 'muted', Hourglass), awaiting_approval: M('Awaiting approval', 'warn', ShieldAlert, { pulse: true }),
    budget_blocked: M('Budget blocked', 'danger', Wallet), completed: M('Completed', 'ok', CircleCheck), failed: M('Failed', 'danger', CircleX), cancelled: M('Cancelled', 'muted', Ban),
  },
  run: {
    created: M('Created', 'muted', CircleDashed), running: M('Running', 'accent', LoaderCircle, { spin: true }),
    paused_approval: M('Paused · approval', 'warn', ShieldAlert, { pulse: true }), paused_budget: M('Paused · budget', 'danger', Wallet),
    completed: M('Completed', 'ok', CircleCheck), failed: M('Failed', 'danger', CircleX), cancelled: M('Cancelled', 'muted', Ban),
  },
  step: {
    pending: M('Pending', 'muted', CircleDashed), ready: M('Ready', 'info', CircleDot), running: M('Running', 'accent', LoaderCircle, { spin: true }),
    awaiting_approval: M('Awaiting approval', 'warn', ShieldAlert, { pulse: true }), budget_blocked: M('Budget blocked', 'danger', Wallet),
    completed: M('Completed', 'ok', CircleCheck), failed: M('Failed', 'danger', CircleX), skipped: M('Skipped', 'muted', SkipForward), cancelled: M('Cancelled', 'muted', Ban),
  },
  approval: {
    pending: M('Pending', 'warn', Hand, { pulse: true }), approved: M('Approved', 'ok', CircleCheck), rejected: M('Rejected', 'danger', CircleX),
    changes_requested: M('Changes requested', 'info', CircleAlert), cancelled: M('Cancelled', 'muted', Ban), expired: M('Expired', 'muted', Clock),
  },
  agent: { active: M('Active', 'ok', Power), disabled: M('Disabled', 'muted', Pause), archived: M('Archived', 'muted', Archive) },
  risk: { low: M('Low risk', 'ok', CircleCheck), medium: M('Medium risk', 'info', CircleAlert), high: M('High risk', 'warn', ShieldAlert), critical: M('Critical risk', 'danger', ShieldAlert) },
};

export function statusMeta(domain: StatusDomain, status: string): StatusMeta {
  return STATUS_MAP[domain][status] ?? M(status.replace(/_/g, ' '), 'muted', CircleDashed);
}

export const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', accent: 'text-accent', info: 'text-accent-2', muted: 'text-muted',
};
export const TONE_BORDER: Record<Tone, string> = {
  ok: 'border-ok/40', warn: 'border-warn/50', danger: 'border-danger/50', accent: 'border-accent/50', info: 'border-accent-2/45', muted: 'border-border-strong',
};
export const TONE_BG: Record<Tone, string> = {
  ok: 'bg-ok/10', warn: 'bg-warn/10', danger: 'bg-danger/10', accent: 'bg-accent/10', info: 'bg-accent-2/10', muted: 'bg-white/[0.03]',
};
