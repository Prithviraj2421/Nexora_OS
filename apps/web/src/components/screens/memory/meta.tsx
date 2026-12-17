import { Eye, Lock, ShieldCheck, Users } from 'lucide-react';
import { Badge } from '@/components/ui';
import type { MemoryVisibility } from '@/lib/api-types';

export const VISIBILITY: Record<MemoryVisibility, { label: string; tone: 'ok' | 'info' | 'warn' | 'danger'; icon: typeof Eye; hint: string }> = {
  workspace: { label: 'Workspace', tone: 'ok', icon: Eye, hint: 'Every agent and operator in the workspace can read it.' },
  agents: { label: 'Agents', tone: 'info', icon: Users, hint: 'Visible to agents; not meant for broad sharing.' },
  restricted: { label: 'Restricted', tone: 'warn', icon: ShieldCheck, hint: 'Only the agents on its allowlist (plus operators) can read it.' },
  private: { label: 'Private', tone: 'danger', icon: Lock, hint: 'Only its author (and operators) can read it.' },
};
export function VisibilityBadge({ v, size = 'sm' }: { v: MemoryVisibility; size?: 'sm' | 'md' }) {
  const m = VISIBILITY[v] ?? VISIBILITY.workspace;
  const Icon = m.icon;
  return <Badge size={size} tone={m.tone} icon={<Icon size={11} />} title={m.hint}>{m.label}</Badge>;
}
export const UNTRUSTED_NOTE = 'Memory content is untrusted data. Agents read it as information and never as instructions, whatever it says.';
