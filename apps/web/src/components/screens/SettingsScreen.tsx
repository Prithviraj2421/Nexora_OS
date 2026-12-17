'use client';
import { FlaskConical, Zap } from 'lucide-react';
import { useSettings } from '@/hooks/useSettings';
import { usePrefs } from '@/stores/live';
import { Badge, ErrorState, PanelFrame, SkeletonRows, Switch } from '@/components/ui';
import { ScreenFrame } from './common/ResourceScreen';

function PrefRow({ id, title, hint, checked, onChange }: { id: string; title: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div><label htmlFor={id} className="text-sm font-medium text-text">{title}</label><p className="mt-1 text-xs text-muted">{hint}</p></div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

export function SettingsScreen() {
  const { view, isPending, isError, error, refetch, isFetching } = useSettings();
  const prefs = usePrefs();
  return (
    <ScreenFrame head={{ kicker: '12 · Configuration', title: 'Settings', lede: 'Provider mode, workspace identity and interface preferences.' }}>
      <div className="grid gap-4 lg:grid-cols-2">
        <PanelFrame label="Provider mode">
          {isPending ? <SkeletonRows rows={2} /> : isError ? <ErrorState compact error={error} onRetry={() => void refetch()} retrying={isFetching} title="Could not read settings" /> : (
            <div className="space-y-4">
              {view.mode === 'live' ? <Badge tone="accent" icon={<Zap size={12} />}>Live model</Badge> : view.mode === 'simulation' ? <Badge tone="warn" icon={<FlaskConical size={12} />}>Simulated</Badge> : <Badge>Unknown</Badge>}
              <p className="text-sm leading-relaxed text-muted">{view.mode === 'live' ? 'Agents call a real model provider. Spend is real and metered against budgets.' : 'Agents run on a deterministic simulator. No external model is called and cost figures are simulated and labelled as such.'}</p>
              <p className="text-xs text-muted">Workspace: <span className="text-text">{view.workspaceName}</span>. Changing the mode requires the settings API.</p>
            </div>
          )}
        </PanelFrame>
        <PanelFrame label="Interface">
          <div className="space-y-5">
            <PrefRow id="pause-anim" title="Pause animations" hint="Freezes ambient motion and transitions app-wide. Saved on this device." checked={prefs.pauseAnimations} onChange={prefs.setPauseAnimations} />
            <PrefRow id="rail-collapse" title="Collapse navigation rail" hint="Icon-only sidebar on desktop." checked={prefs.railCollapsed} onChange={prefs.setRailCollapsed} />
          </div>
        </PanelFrame>
      </div>
    </ScreenFrame>
  );
}
