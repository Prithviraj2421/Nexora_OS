'use client';
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Download, Layers } from 'lucide-react';
import { Badge, Button, EmptyState, ErrorState, Skeleton, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import { usd } from '@/lib/format';
import type { TemplateDto, TemplateInstallResponse } from '@/lib/api-types';

export function TemplatesPanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const q = useApiQuery<{ items: TemplateDto[] }>(['templates'], '/templates');
  const [busy, setBusy] = React.useState<string | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});

  const install = async (t: TemplateDto) => {
    setBusy(t.key); setErrors((e) => { const { [t.key]: _x, ...r } = e; return r; });
    try {
      const r = await api<TemplateInstallResponse>(`/templates/${t.key}/install`, { method: 'POST', body: {} });
      void qc.invalidateQueries({ queryKey: ['templates'] }); void qc.invalidateQueries({ queryKey: qk.agents }); void qc.invalidateQueries({ queryKey: qk.workflows }); void qc.invalidateQueries({ queryKey: qk.overview });
      const made = r.agents.filter((a) => a.created).length;
      toast({ tone: 'ok', title: r.created ? `${t.name} installed` : `${t.name} was already installed`, description: r.created ? `${made} agent${made === 1 ? '' : 's'} and ${r.workflows.filter((w) => w.created).length} workflow(s) added.` : 'Nothing new was created.' });
    } catch (e) {
      const msg = isApiError(e) && e.code === 'DUPLICATE_NAME'
        ? `Installation stopped. ${e.message} Rename or archive that agent, then install again. Nothing was created.`
        : isApiError(e) ? e.message : 'Unexpected error';
      setErrors((x) => ({ ...x, [t.key]: msg }));
    } finally { setBusy(null); }
  };

  if (q.isPending) return <div className="grid gap-4 lg:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-72" />)}</div>;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!q.data.items.length) return <EmptyState icon={<Layers size={18} />} title="No team templates" description="The server did not list any templates." />;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {q.data.items.map((t) => (
        <article key={t.key} className="relative flex flex-col border border-border bg-surface/80" aria-labelledby={`tpl-${t.key}`}>
          <span aria-hidden className="absolute -left-px -top-px size-2 border-l border-t border-accent/70" />
          <header className="flex items-start justify-between gap-4 border-b border-border p-5">
            <div>
              <h3 id={`tpl-${t.key}`} className="font-display text-xl font-semibold tracking-tight">{t.name}</h3>
              <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-muted">{t.description}</p>
            </div>
            {t.installed ? <Badge tone="ok" icon={<CircleCheck size={12} />}>Installed</Badge> : <Badge tone="muted">Not installed</Badge>}
          </header>
          <div className="grid flex-1 gap-5 p-5 sm:grid-cols-[1.4fr_1fr]">
            <div>
              <h4 className="mono-label mb-2">Agents ({t.agents.length})</h4>
              <ul className="divide-y divide-border border border-border">
                {t.agents.map((a) => (
                  <li key={a.key} className="px-3 py-2">
                    <div className="flex items-baseline justify-between gap-2"><span className="font-medium text-text">{a.name}</span><span className="font-mono text-[11px] text-muted">{usd(a.budgetLimitMicro, 2)}</span></div>
                    <p className="text-xs text-muted">{a.role} · {a.allowedTools.length} tools</p>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="mono-label mb-2">Workflows ({t.workflows.length})</h4>
              <ul className="space-y-2">{t.workflows.map((w) => <li key={w.key} className="border-l-2 border-accent-2/60 pl-3"><p className="text-sm text-text">{w.name}</p><p className="text-xs leading-snug text-muted">{w.description}</p></li>)}</ul>
            </div>
          </div>
          <footer className="border-t border-border px-5 py-3">
            {errors[t.key] && <p role="alert" className="mb-3 border border-danger/40 bg-danger/[0.06] px-3 py-2 text-sm text-danger">{errors[t.key]}</p>}
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs text-muted">{t.installed ? 'Installing again is safe: it creates nothing new.' : 'Adds the agents and workflows to this workspace.'}</p>
              <Button variant={t.installed ? 'secondary' : 'primary'} size="sm" loading={busy === t.key} onClick={() => void install(t)}><Download aria-hidden size={13} />{t.installed ? 'Reinstall' : 'Install team'}</Button>
            </div>
          </footer>
        </article>
      ))}
    </div>
  );
}
