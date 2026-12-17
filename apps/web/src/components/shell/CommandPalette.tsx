'use client';
import { useCallback } from 'react';
import { Command } from 'cmdk';
import { useRouter } from 'next/navigation';
import { Bot, ListPlus, PanelLeft, PauseCircle, Play, Search } from 'lucide-react';
import * as D from '@radix-ui/react-dialog';
import { NAV } from '@/lib/nav';
import { useLiveStore, usePrefs } from '@/stores/live';
import { useModHotkey } from '@/hooks/useHotkey';
import { Kbd } from '@/components/ui';

const item = 'flex cursor-default items-center gap-3 rounded-[3px] px-3 py-2 text-sm text-text outline-none data-[selected=true]:bg-accent/10 data-[selected=true]:text-accent';
const group = '[&_[cmdk-group-heading]]:mono-label [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2';

export function CommandPalette() {
  const router = useRouter();
  const open = useLiveStore((s) => s.paletteOpen);
  const setOpen = useLiveStore((s) => s.setPaletteOpen);
  const prefs = usePrefs();
  const toggle = useCallback(() => setOpen(!useLiveStore.getState().paletteOpen), [setOpen]);
  useModHotkey('k', toggle);
  const go = (href: string) => { setOpen(false); router.push(href); };
  const act = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <Command.Dialog open={open} onOpenChange={setOpen} label="Command palette" overlayClassName="fixed inset-0 z-[60] bg-bg/75 backdrop-blur-[2px]"
      contentClassName="fixed left-1/2 top-[16vh] z-[61] w-[min(94vw,36rem)] -translate-x-1/2 border border-border-strong bg-surface shadow-2xl animate-fade-in" loop>
      <D.Title className="sr-only">Command palette</D.Title>
      <D.Description className="sr-only">Search sections and quick actions. Use arrow keys and Enter.</D.Description>
      <div className="flex items-center gap-3 border-b border-border px-4">
        <Search aria-hidden size={16} className="text-muted" />
        <Command.Input placeholder="Jump to a section or run an action…" className="h-12 flex-1 bg-transparent text-sm text-text outline-none placeholder:text-muted/70" />
        <Kbd>Esc</Kbd>
      </div>
      <Command.List className="max-h-[52vh] overflow-y-auto p-2">
        <Command.Empty className="px-3 py-8 text-center text-sm text-muted">No matching command.</Command.Empty>
        <Command.Group heading="Navigate" className={group}>
          {NAV.map((n) => (
            <Command.Item key={n.href} value={`${n.label} ${n.keywords}`} onSelect={() => go(n.href)} className={item}>
              <n.icon aria-hidden size={16} /><span className="flex-1">{n.label}</span><span className="font-mono text-[11px] text-muted">{n.href}</span>
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Quick actions" className={group}>
          <Command.Item value="launch a mission from a workflow run start" onSelect={() => go('/workflows')} className={item}><Play aria-hidden size={16} />Launch a mission from a workflow</Command.Item>
          <Command.Item value="create task new add" onSelect={() => go('/tasks?new=1')} className={item}><ListPlus aria-hidden size={16} />Create task</Command.Item>
          <Command.Item value="create agent new add" onSelect={() => go('/agents?new=1')} className={item}><Bot aria-hidden size={16} />Create agent</Command.Item>
          <Command.Item value="pause resume animations motion toggle" onSelect={act(() => prefs.setPauseAnimations(!prefs.pauseAnimations))} className={item}><PauseCircle aria-hidden size={16} />{prefs.pauseAnimations ? 'Resume animations' : 'Pause animations'}</Command.Item>
          <Command.Item value="collapse expand navigation sidebar rail toggle" onSelect={act(() => prefs.setRailCollapsed(!prefs.railCollapsed))} className={item}><PanelLeft aria-hidden size={16} />{prefs.railCollapsed ? 'Expand navigation' : 'Collapse navigation'}</Command.Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
