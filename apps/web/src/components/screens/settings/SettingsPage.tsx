'use client';
import * as React from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { AlertOctagon, ArrowUpRight, CircleAlert, CircleCheck, CircleX, Info, KeyRound, ShieldAlert, TriangleAlert } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, ErrorState, Field, Input, SectionHeader, Skeleton, Switch, useToast } from '@/components/ui';
import { useApiQuery, itemsOf, type ListResponse } from '@/hooks/useApi';
import { api } from '@/lib/api';
import { qk } from '@/lib/query';
import { formatDateTime } from '@/lib/format';
import { formatUsd } from '@nexora/contracts';
import { usePrefs } from '@/stores/live';
import { cn } from '@/lib/cn';
import type { DemoResetResponse, SettingsPatch, SettingsResponse, TemplateDto } from '@/lib/api-types';
import { Spec, errMsg } from '../_shared/kit';

const RISK_LABEL: Record<string, { label: string; hint: string }> = {
  external_communication: { label: 'External communication', hint: 'E-mail or messages that leave the company.' },
  publication: { label: 'Publication', hint: 'Publishing a report or document.' },
  destructive_change: { label: 'Destructive change', hint: 'Deleting or overwriting records.' },
  data_export: { label: 'Data export', hint: 'Exporting confidential or personal records.' },
  budget_change: { label: 'Budget change', hint: 'Raising a spending limit.' },
  restricted_access: { label: 'Restricted access', hint: 'Reading data outside the agent allowlist.' },
};

const SECTIONS = [
  ['provider', 'Provider'], ['policy', 'Approval policy'], ['pricing', 'Pricing'], ['workspace', 'Workspace'], ['security', 'Security'], ['templates', 'Team templates'], ['danger', 'Danger zone'],
] as const;

export function SettingsPage() {
  const q = useApiQuery<SettingsResponse>(qk.settings, '/settings');
  return (
    <div className="space-y-10">
      <SectionHeader kicker="Configuration" title="Settings" lede="How this workspace talks to models, which actions need a human, and what is safe to reset." />
      {q.isPending && <div className="space-y-4"><Skeleton className="h-56" /><Skeleton className="h-40" /><Skeleton className="h-40" /></div>}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />}
      {q.data && (
        <div className="grid gap-10 lg:grid-cols-[11rem_minmax(0,1fr)] lg:gap-14">
          <nav aria-label="Settings sections" className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto lg:sticky lg:top-20 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible">
            {SECTIONS.map(([id, l]) => (
              <a key={id} href={`#${id}`} className={cn('whitespace-nowrap border-l-2 border-transparent px-3 py-1.5 font-mono text-xs text-muted hover:border-accent hover:text-text', id === 'danger' && 'text-danger/80 hover:border-danger')}>{l}</a>
            ))}
          </nav>
          <div className="min-w-0 space-y-14">
            <ProviderSection s={q.data} />
            <PolicySection s={q.data} />
            <PricingSection s={q.data} />
            <WorkspaceSection s={q.data} />
            <SecuritySection s={q.data} />
            <TemplatesSection />
            <DangerSection />
          </div>
        </div>
      )}
    </div>
  );
}

function Section({ id, title, lede, children, tone }: { id: string; title: string; lede?: React.ReactNode; children: React.ReactNode; tone?: 'danger' }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="scroll-mt-24">
      <div className={cn('mb-5 border-t pt-4', tone === 'danger' ? 'border-danger/50' : 'border-border-strong')}>
        <h2 id={`${id}-h`} className={cn('font-display text-xl font-semibold tracking-tight', tone === 'danger' && 'text-danger')}>{title}</h2>
        {lede && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">{lede}</p>}
      </div>
      {children}
    </section>
  );
}

function useSettingsPatch() {
  const qc = useQueryClient(); const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const patch = async (body: SettingsPatch, okTitle: string): Promise<boolean> => {
    setBusy(true);
    try { await api<SettingsResponse>('/settings', { method: 'PATCH', body }); await qc.invalidateQueries({ queryKey: qk.settings }); toast({ tone: 'ok', title: okTitle }); return true; }
    catch (e) { toast({ tone: 'danger', title: 'Settings not changed', description: errMsg(e) }); return false; }
    finally { setBusy(false); }
  };
  return { patch, busy };
}

/* ------------------------------------------------------------------ provider */
function ProviderSection({ s }: { s: SettingsResponse }) {
  const { patch, busy } = useSettingsPatch();
  const [confirmLive, setConfirmLive] = React.useState(false);
  const live = s.providerMode === 'live';
  return (
    <Section id="provider" title="Model provider" lede="Agents call a model through exactly one provider. The mode below applies to new runs; demo scenarios are always simulated.">
      <div className="grid gap-px border border-border-strong bg-border-strong md:grid-cols-2" role="group" aria-label="Provider mode">
        <ModeCell active={!live} title="Simulation" tag="Deterministic, offline" body="A built-in provider produces repeatable answers. Cost is calculated from the simulated price table, labelled simulated everywhere, and never billed." tone="warn" />
        <ModeCell active={live} title="Live model" tag={s.live.model ? `${s.live.model} via ${s.live.baseUrlHost ?? 'configured host'}` : 'Not configured'} body="Real model calls that spend real money. Requires a key in the server environment. The key is never shown or stored by this screen." tone="accent" />
      </div>

      <dl className="mt-5 grid gap-x-10 md:grid-cols-2">
        <div>
          <Spec k="Active mode">{live ? <Badge tone="accent">LIVE MODEL</Badge> : <Badge tone="warn">SIMULATED</Badge>}</Spec>
          <Spec k="API key in server environment">{s.liveConfigured ? <Yes>Configured</Yes> : <No>Not configured</No>}</Spec>
          <Spec k="Live call verified">{s.liveVerified ? <Yes>Verified {s.liveVerifiedAt ? formatDateTime(s.liveVerifiedAt) : ''}</Yes> : <No>Not verified</No>}</Spec>
        </div>
        <div className="mt-4 text-[13px] leading-relaxed text-muted md:mt-0">
          {s.liveVerified
            ? 'A settled, provider-reported call exists in the budget ledger, so live mode has worked at least once on this installation.'
            : <>Live integration is <strong className="font-medium text-warn">untested</strong>: no settled, provider-reported call exists in the ledger. A configured key does not count as verification.</>}
          {' '}Workers read their own environment; set the key for the worker process too or live runs fail with PROVIDER_UNAVAILABLE. They never fall back to simulation silently.
        </div>
      </dl>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {live
          ? <Button variant="secondary" loading={busy} onClick={() => void patch({ providerMode: 'simulation' }, 'Switched to simulation')}>Switch to simulation</Button>
          : <Button variant="outline" disabled={!s.liveConfigured} onClick={() => setConfirmLive(true)}><KeyRound aria-hidden size={14} />Switch to live model</Button>}
        {!live && !s.liveConfigured && <p className="text-xs text-muted">Disabled: set <code className="font-mono text-text">OPENAI_API_KEY</code> in the server environment, restart, then return here.</p>}
      </div>
      <ConfirmDialog open={confirmLive} onOpenChange={setConfirmLive} title="Switch to the live model?" confirmLabel="Use live model" pending={busy}
        description={<>New runs will call <span className="font-mono text-text">{s.live.model ?? 'the configured model'}</span> and spend real money against your budgets. The integration is {s.liveVerified ? 'verified' : 'not yet verified'}. If the key is invalid the run fails rather than falling back to simulation.</>}
        onConfirm={async () => { await patch({ providerMode: 'live' }, 'Switched to live model'); }} />
    </Section>
  );
}
function ModeCell({ active, title, tag, body, tone }: { active: boolean; title: string; tag: string; body: string; tone: 'warn' | 'accent' }) {
  return (
    <div className={cn('relative p-5 md:p-6', active ? 'bg-surface' : 'bg-bg/80 text-muted')} aria-current={active ? 'true' : undefined}>
      <div className="flex items-center justify-between gap-2">
        <p className="mono-label">{tag}</p>
        <span className={cn('inline-flex items-center gap-1.5 border px-1.5 py-px font-mono text-[10px] uppercase tracking-wider', active ? (tone === 'warn' ? 'border-warn/60 text-warn' : 'border-accent/60 text-accent') : 'border-border text-muted')}>
          <span aria-hidden className={cn('size-1.5 rounded-full', active ? (tone === 'warn' ? 'bg-warn' : 'bg-accent') : 'border border-muted')} />{active ? 'Active' : 'Inactive'}
        </span>
      </div>
      <h3 className={cn('mt-4 font-display text-4xl font-semibold tracking-tight md:text-5xl', active ? (tone === 'warn' ? 'text-warn' : 'text-accent') : 'text-muted/70')}>{title}</h3>
      <p className="mt-3 max-w-sm text-[13px] leading-relaxed">{body}</p>
    </div>
  );
}
const Yes = ({ children }: { children: React.ReactNode }) => <span className="inline-flex items-center gap-1.5 text-ok"><CircleCheck aria-hidden size={14} />{children}</span>;
const No = ({ children }: { children: React.ReactNode }) => <span className="inline-flex items-center gap-1.5 text-muted"><CircleX aria-hidden size={14} />{children}</span>;

/* ------------------------------------------------------------------ policy */
function PolicySection({ s }: { s: SettingsResponse }) {
  const { patch, busy } = useSettingsPatch();
  const [req, setReq] = React.useState<Record<string, boolean>>(s.policy.requireApproval);
  const [ttl, setTtl] = React.useState(String(s.policy.approvalTtlMinutes));
  React.useEffect(() => { setReq(s.policy.requireApproval); setTtl(String(s.policy.approvalTtlMinutes)); }, [s.policy]);
  const ttlN = Number(ttl); const ttlOk = Number.isInteger(ttlN) && ttlN >= 1 && ttlN <= 60 * 24 * 30;
  const dirty = ttlN !== s.policy.approvalTtlMinutes || Object.keys(req).some((k) => req[k] !== s.policy.requireApproval[k]);
  const off = Object.entries(req).filter(([, v]) => !v).map(([k]) => RISK_LABEL[k]?.label ?? k);
  return (
    <Section id="policy" title="Approval policy" lede="Sensitive tools never run without an approved, hash-matched decision. Choose which risk categories are held for a human.">
      <ul className="border-y border-border">
        {Object.keys(req).map((k) => (
          <li key={k} className="flex items-center justify-between gap-6 border-b border-border/60 py-3 last:border-0">
            <label htmlFor={`pol-${k}`} className="min-w-0 flex-1 cursor-pointer">
              <span className="block text-sm font-medium text-text">{RISK_LABEL[k]?.label ?? k}</span>
              <span className="block text-xs text-muted">{RISK_LABEL[k]?.hint ?? k}</span>
            </label>
            <span className="font-mono text-[11px] text-muted" aria-hidden>{req[k] ? 'Needs approval' : 'Runs unattended'}</span>
            <Switch id={`pol-${k}`} checked={!!req[k]} onCheckedChange={(v) => setReq((r) => ({ ...r, [k]: v }))} aria-label={`Require approval for ${RISK_LABEL[k]?.label ?? k}`} />
          </li>
        ))}
      </ul>
      {off.length > 0 && <p role="status" className="mt-3 flex items-start gap-2 border border-warn/40 bg-warn/[0.06] p-3 text-xs text-warn"><TriangleAlert aria-hidden size={14} className="mt-px shrink-0" />Approval is turned off for {off.join(', ')}. Matching tool calls will run without a human decision.</p>}
      <div className="mt-5 flex flex-wrap items-end gap-4">
        <Field label="Approval expiry (minutes)" htmlFor="ttl" hint="A pending approval expires after this long and can no longer be approved." error={ttlOk ? undefined : 'Enter a whole number from 1 to 43200.'} className="w-64">
          <Input id="ttl" inputMode="numeric" value={ttl} onChange={(e) => setTtl(e.target.value)} aria-invalid={!ttlOk} className="font-mono" />
        </Field>
        <Button variant="primary" disabled={!dirty || !ttlOk} loading={busy} onClick={() => void patch({ policy: { requireApproval: req, approvalTtlMinutes: ttlN } }, 'Approval policy saved')}>Save policy</Button>
        {dirty && <Button variant="ghost" onClick={() => { setReq(s.policy.requireApproval); setTtl(String(s.policy.approvalTtlMinutes)); }}>Discard</Button>}
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ pricing */
function PricingSection({ s }: { s: SettingsResponse }) {
  return (
    <Section id="pricing" title="Pricing table" lede="Versioned prices used to estimate and settle cost. They are illustrative, not an invoice: live billing may differ, and simulated prices are not real vendor prices.">
      <div className="overflow-x-auto border border-border">
        <table className="w-full min-w-[40rem] border-collapse text-left text-[13px]">
          <caption className="sr-only">Pricing table versions</caption>
          <thead><tr className="border-b border-border bg-bg/60 text-left">{['Provider · model', 'Version', 'Input / 1M tok', 'Output / 1M tok', 'Kind', 'Effective'].map((h, i) => <th key={h} scope="col" className={cn('h-9 px-3 font-normal', i >= 2 && i <= 3 && 'text-right')}><span className="mono-label">{h}</span></th>)}</tr></thead>
          <tbody>
            {s.pricing.map((p) => (
              <React.Fragment key={`${p.provider}-${p.model}-${p.version}`}>
                <tr className="border-b border-border/60">
                  <td className="px-3 py-2.5"><span className="font-medium text-text">{p.provider}</span> <span className="font-mono text-xs text-muted">{p.model}</span></td>
                  <td className="px-3 py-2.5 font-mono text-xs">v{p.version}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular">{formatUsd(p.inputPerMTokMicro, 2)}</td>
                  <td className="px-3 py-2.5 text-right font-mono tabular">{formatUsd(p.outputPerMTokMicro, 2)}</td>
                  <td className="px-3 py-2.5"><Badge tone={p.simulated ? 'warn' : 'info'} size="sm">{p.simulated ? 'Simulated' : 'Illustrative'}</Badge></td>
                  <td className="px-3 py-2.5 font-mono text-xs text-muted">{formatDateTime(p.effectiveFrom)}</td>
                </tr>
                <tr className="border-b border-border/60 last:border-0"><td colSpan={6} className="px-3 pb-2.5 pt-0 text-xs text-muted">{p.notes}</td></tr>
              </React.Fragment>
            ))}
            {s.pricing.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted">No pricing rows are configured.</td></tr>}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ workspace */
function WorkspaceSection({ s }: { s: SettingsResponse }) {
  const { patch, busy } = useSettingsPatch();
  const [name, setName] = React.useState(s.workspace.name);
  React.useEffect(() => setName(s.workspace.name), [s.workspace.name]);
  const paused = usePrefs((p) => p.pauseAnimations); const setPaused = usePrefs((p) => p.setPauseAnimations);
  const valid = name.trim().length > 0 && name.trim().length <= 120;
  return (
    <Section id="workspace" title="Workspace" lede="The name appears in the top bar. Display preferences are stored in this browser only.">
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Workspace name" htmlFor="ws-name" className="w-full max-w-sm" error={valid ? undefined : 'A name of 1 to 120 characters is required.'}>
          <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!valid} maxLength={120} />
        </Field>
        <Button variant="primary" disabled={!valid || name.trim() === s.workspace.name} loading={busy} onClick={() => void patch({ workspaceName: name.trim() }, 'Workspace renamed')}>Save name</Button>
      </div>
      <dl className="mt-5 max-w-md"><Spec k="Slug"><span className="font-mono">{s.workspace.slug}</span></Spec><Spec k="Workspace id"><span className="font-mono text-xs">{s.workspace.id}</span></Spec></dl>
      <div className="mt-5 flex max-w-md items-center justify-between gap-6 border-y border-border py-3">
        <label htmlFor="pause-anim" className="cursor-pointer"><span className="block text-sm font-medium text-text">Pause animations</span><span className="block text-xs text-muted">Stops decorative and continuous motion everywhere in the app.</span></label>
        <Switch id="pause-anim" checked={paused} onCheckedChange={setPaused} aria-label="Pause animations" />
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ security */
const SEV = {
  critical: { icon: AlertOctagon, cls: 'border-danger/60 text-danger', label: 'Critical' },
  warning: { icon: ShieldAlert, cls: 'border-warn/60 text-warn', label: 'Warning' },
  info: { icon: Info, cls: 'border-border-strong text-accent-2', label: 'Info' },
} as const;
function SecuritySection({ s }: { s: SettingsResponse }) {
  const order = { critical: 0, warning: 1, info: 2 } as const;
  const list = [...s.securityWarnings].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <Section id="security" title="Security" lede="Findings reported by the server about how this installation is configured.">
      {list.length === 0 && <EmptyState compact title="No findings" description="The server reported no security warnings." icon={<CircleCheck size={18} />} />}
      <ul className="space-y-2">
        {list.map((w) => {
          const m = SEV[w.severity]; const Icon = m.icon;
          return (
            <li key={w.id} className={cn('flex gap-3 border-l-2 bg-surface/60 p-3', m.cls.split(' ')[0])}>
              <Icon aria-hidden size={16} className={cn('mt-0.5 shrink-0', m.cls.split(' ')[1])} />
              <div className="min-w-0"><p className="mono-label"><span className={m.cls.split(' ')[1]}>{m.label}</span> · {w.id}</p><p className="mt-1.5 text-[13px] leading-relaxed text-text/90">{w.message}</p></div>
            </li>
          );
        })}
      </ul>
      <dl className="mt-5 grid max-w-xl gap-x-10 sm:grid-cols-2">
        <Spec k="Auth mode"><span className="font-mono">{s.auth.mode}</span></Spec>
        <Spec k="Default token in use">{s.auth.defaultTokenInUse ? <span className="inline-flex items-center gap-1 text-warn"><CircleAlert aria-hidden size={13} />Yes</span> : 'No'}</Spec>
        <Spec k="Session lifetime">{s.auth.sessionTtlMinutes} min</Spec>
        <Spec k="Secure cookies">{s.auth.cookieSecure ? 'Yes' : 'No'}</Spec>
      </dl>
      {s.notes.length > 0 && <ul className="mt-4 list-disc space-y-1 pl-5 text-xs leading-relaxed text-muted">{s.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
    </Section>
  );
}

/* ------------------------------------------------------------------ templates */
function TemplatesSection() {
  const q = useApiQuery<ListResponse<TemplateDto>>(['templates'], '/templates');
  const items = itemsOf(q.data);
  return (
    <Section id="templates" title="Team templates" lede="Pre-built teams of agents and workflows. Installation is explicit and idempotent, and happens on the Agents screen.">
      {q.isPending && <Skeleton className="h-16" />}
      {q.isError && <ErrorState compact error={q.error} onRetry={() => void q.refetch()} />}
      {q.isSuccess && items.length === 0 && <EmptyState compact title="No templates available" />}
      <ul className="border-y border-border">
        {items.map((t) => (
          <li key={t.key} className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 py-3 last:border-0">
            <div className="min-w-0"><p className="text-sm font-medium text-text">{t.name}</p><p className="max-w-xl text-xs text-muted">{t.description}</p></div>
            <Badge tone={t.installed ? 'ok' : 'muted'} size="sm">{t.installed ? 'Installed' : 'Not installed'}</Badge>
          </li>
        ))}
      </ul>
      <Button asChild variant="secondary" className="mt-4"><Link href="/agents">Open the template installer<ArrowUpRight aria-hidden size={14} /></Link></Button>
    </Section>
  );
}

/* ------------------------------------------------------------------ danger */
function DangerSection() {
  const [open, setOpen] = React.useState(false);
  const qc = useQueryClient(); const { toast } = useToast();
  const reset = async () => {
    try {
      const r = await api<DemoResetResponse>('/demo/reset', { method: 'POST', body: { confirm: 'RESET DEMO DATA' } });
      toast({ tone: 'ok', title: 'Demo data reset', description: `${r.summary.runsDeleted} runs removed, ${r.cancelledRuns} in-flight runs cancelled.` });
      void qc.invalidateQueries();
    } catch (e) { toast({ tone: 'danger', title: 'Reset failed', description: errMsg(e) }); throw e; }
  };
  return (
    <Section id="danger" tone="danger" title="Danger zone">
      <div className="flex flex-wrap items-center justify-between gap-5 border border-danger/40 bg-danger/[0.04] p-5">
        <div className="max-w-xl">
          <h3 className="text-sm font-medium text-text">Reset demo data</h3>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted">Cancels in-flight demo runs, removes demo runs and their ledger rows, and restores the seeded demo records. Agents, tasks, workflows, memory and schedules that you created yourself are not touched. This cannot be undone.</p>
        </div>
        <Button variant="danger" onClick={() => setOpen(true)}>Reset demo data…</Button>
      </div>
      <ConfirmDialog open={open} onOpenChange={setOpen} destructive confirmText="RESET DEMO DATA" confirmLabel="Reset demo data" title="Reset demo data?"
        description="This removes every demo run, its events and its ledger entries, then restores the seeded demo records. Your own agents, tasks, workflows, memory and schedules are kept." onConfirm={reset} />
    </Section>
  );
}
