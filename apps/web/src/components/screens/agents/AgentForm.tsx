'use client';
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Field, Input, Select, StatusPill, Textarea, useToast, Badge } from '@/components/ui';
import { api } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import type { AgentDto, ToolDto } from '@/lib/api-types';
import { FormBanner, Modal, TagInput, fieldErrorsOf, microToUsdInput, usdToMicro } from '../kit';

interface FormState {
  name: string; role: string; description: string; systemInstructions: string; provider: 'simulation' | 'openai'; model: string;
  capabilityTags: string[]; allowedTools: string[]; budgetUsd: string; maxOutputTokens: string; maxIterations: string; maxConcurrency: string;
}
const EMPTY: FormState = { name: '', role: '', description: '', systemInstructions: '', provider: 'simulation', model: 'sim-1', capabilityTags: [], allowedTools: [], budgetUsd: '5', maxOutputTokens: '1024', maxIterations: '6', maxConcurrency: '2' };
const fromAgent = (a: AgentDto): FormState => ({
  name: a.name, role: a.role, description: a.description, systemInstructions: a.systemInstructions, provider: a.provider === 'openai' ? 'openai' : 'simulation', model: a.model,
  capabilityTags: a.capabilityTags, allowedTools: a.allowedTools, budgetUsd: microToUsdInput(a.budgetLimitMicro), maxOutputTokens: String(a.maxOutputTokens), maxIterations: String(a.maxIterations), maxConcurrency: String(a.maxConcurrency),
});

function intIn(s: string, min: number, max: number, label: string): string | undefined {
  if (!/^\d+$/.test(s.trim())) return `${label} must be a whole number`;
  const n = Number(s);
  return n < min || n > max ? `${label} must be between ${min} and ${max}` : undefined;
}
export function validateAgent(f: FormState): Record<string, string> {
  const e: Record<string, string> = {};
  if (!f.name.trim()) e.name = 'Name is required'; else if (f.name.length > 60) e.name = 'Name must be 60 characters or fewer';
  if (!f.role.trim()) e.role = 'Role is required'; else if (f.role.length > 60) e.role = 'Role must be 60 characters or fewer';
  if (f.description.length > 600) e.description = 'Description must be 600 characters or fewer';
  if (!f.systemInstructions.trim()) e.systemInstructions = 'Instructions are required'; else if (f.systemInstructions.length > 6000) e.systemInstructions = 'Instructions must be 6000 characters or fewer';
  if (!f.model.trim()) e.model = 'Model is required';
  if (usdToMicro(f.budgetUsd) == null) e.budgetLimitMicro = 'Enter a USD amount with up to 6 decimals, for example 2.50';
  const a = intIn(f.maxOutputTokens, 16, 32000, 'Max output tokens'); if (a) e.maxOutputTokens = a;
  const b = intIn(f.maxIterations, 1, 12, 'Max iterations'); if (b) e.maxIterations = b;
  const c = intIn(f.maxConcurrency, 1, 8, 'Max concurrency'); if (c) e.maxConcurrency = c;
  return e;
}

/** Create / edit dialog. All fields of AgentInputSchema; client rules mirror the contract, server errors are shown per field. */
export function AgentFormDialog({ open, onOpenChange, agent, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; agent: AgentDto | null; onSaved: (a: AgentDto) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const tools = useApiQuery<{ items: ToolDto[] }>(['tools'], '/tools', undefined, { staleTime: 5 * 60_000 });
  const agents = useApiQuery<{ items: AgentDto[] }>(qk.agents, '/agents', { includeArchived: true });
  const [f, setF] = React.useState<FormState>(EMPTY);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [form, setForm] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (open) { setF(agent ? fromAgent(agent) : EMPTY); setErrors({}); setForm(null); } }, [open, agent]);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => { setF((s) => ({ ...s, [k]: v })); setErrors((e) => { const { [k]: _x, ...r } = e; return r; }); };
  const aliasKey = (k: string) => (k === 'budgetUsd' ? 'budgetLimitMicro' : k);
  const err = (k: string) => errors[aliasKey(k)];
  const tagSuggestions = React.useMemo(() => [...new Set((agents.data?.items ?? []).flatMap((a) => a.capabilityTags))].sort(), [agents.data]);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const v = validateAgent(f);
    if (Object.keys(v).length) { setErrors(v); setForm('Fix the highlighted fields and save again.'); return; }
    const body = {
      name: f.name.trim(), role: f.role.trim(), description: f.description.trim(), systemInstructions: f.systemInstructions, provider: f.provider, model: f.model.trim(),
      capabilityTags: f.capabilityTags, allowedTools: f.allowedTools, budgetLimitMicro: usdToMicro(f.budgetUsd)!,
      maxOutputTokens: Number(f.maxOutputTokens), maxIterations: Number(f.maxIterations), maxConcurrency: Number(f.maxConcurrency),
    };
    setBusy(true); setForm(null);
    try {
      const saved = await api<AgentDto>(agent ? `/agents/${agent.id}` : '/agents', { method: agent ? 'PATCH' : 'POST', body });
      void qc.invalidateQueries({ queryKey: qk.agents }); void qc.invalidateQueries({ queryKey: qk.overview });
      toast({ tone: 'ok', title: agent ? 'Agent updated' : 'Agent created', description: saved.name });
      onSaved(saved); onOpenChange(false);
    } catch (e) {
      const r = fieldErrorsOf(e, { budgetLimitMicro: 'budgetLimitMicro', allowedTools: 'allowedTools' });
      if ((e as { code?: string }).code === 'DUPLICATE_NAME') r.fields.name = 'An active agent already has this name. Pick another or archive the old one.';
      if ((e as { code?: string }).code === 'UNKNOWN_TOOL') r.fields.allowedTools = (e as Error).message;
      if ((e as { code?: string }).code === 'BUDGET_BELOW_USAGE') r.fields.budgetLimitMicro = (e as Error).message;
      setErrors(r.fields); setForm(Object.keys(r.fields).length ? 'The server rejected some fields. See the messages below.' : r.form);
    } finally { setBusy(false); }
  };

  const toolGroups = tools.data?.items ?? [];
  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title={agent ? `Edit ${agent.name}` : 'New agent'} description="Identity, behaviour, tool allowlist and spending ceiling. Agents can only call tools you tick here; everything is enforced server-side."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" type="submit" form="agent-form" loading={busy}>{agent ? 'Save changes' : 'Create agent'}</Button></>}>
      <form id="agent-form" onSubmit={submit} noValidate className="space-y-5">
        <FormBanner message={form} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="ag-name" error={err('name')} hint={`${f.name.length}/60`}><Input id="ag-name" value={f.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!err('name')} autoFocus /></Field>
          <Field label="Role" htmlFor="ag-role" error={err('role')} hint="One line, shown in the roster"><Input id="ag-role" value={f.role} onChange={(e) => set('role', e.target.value)} aria-invalid={!!err('role')} /></Field>
        </div>
        <Field label="Description" htmlFor="ag-desc" error={err('description')} hint={`${f.description.length}/600. Used by routing to match tasks.`}><Textarea id="ag-desc" rows={2} value={f.description} onChange={(e) => set('description', e.target.value)} aria-invalid={!!err('description')} /></Field>
        <Field label="Instructions" htmlFor="ag-sys" error={err('systemInstructions')} hint={`${f.systemInstructions.length}/6000. The system prompt. Retrieved data is always treated as untrusted at runtime.`}><Textarea id="ag-sys" rows={7} className="font-mono text-xs" value={f.systemInstructions} onChange={(e) => set('systemInstructions', e.target.value)} aria-invalid={!!err('systemInstructions')} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Provider" htmlFor="ag-prov" error={err('provider')} hint="Simulation never spends money."><Select id="ag-prov" value={f.provider} onValueChange={(v) => { set('provider', v as FormState['provider']); set('model', v === 'openai' ? 'gpt-4o-mini' : 'sim-1'); }} options={[{ value: 'simulation', label: 'Simulation (deterministic)' }, { value: 'openai', label: 'OpenAI (live)' }]} /></Field>
          <Field label="Model" htmlFor="ag-model" error={err('model')}><Input id="ag-model" value={f.model} onChange={(e) => set('model', e.target.value)} className="font-mono" aria-invalid={!!err('model')} /></Field>
        </div>
        <Field label="Capability tags" htmlFor="ag-tags" error={err('capabilityTags')} hint="Routing scores tasks against these. Enter or comma to add.">
          <TagInput id="ag-tags" value={f.capabilityTags} onChange={(v) => set('capabilityTags', v)} placeholder="market_research" suggestions={tagSuggestions} normalize={(s) => s.toLowerCase().replace(/[\s-]+/g, '_')} invalid={!!err('capabilityTags')} />
        </Field>
        <fieldset aria-describedby="ag-tools-hint">
          <legend className="mono-label mb-1.5">Allowed tools</legend>
          <p id="ag-tools-hint" className="mb-2 text-xs text-muted">Sensitive tools still need a hash-matched human approval at runtime, whatever you tick.</p>
          {tools.isPending ? <p className="text-xs text-muted">Loading tool registry…</p> : tools.isError ? <p role="alert" className="text-xs text-danger">Could not load the tool registry. {tools.error.message}</p> : (
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {toolGroups.map((t) => {
                const on = f.allowedTools.includes(t.name);
                return (
                  <li key={t.name}>
                    <label className={`flex cursor-pointer items-start gap-2.5 border px-2.5 py-2 transition-colors ${on ? 'border-accent/50 bg-accent/[0.05]' : 'border-border hover:border-border-strong'}`}>
                      <input type="checkbox" checked={on} onChange={() => set('allowedTools', on ? f.allowedTools.filter((x) => x !== t.name) : [...f.allowedTools, t.name])} className="mt-0.5 size-3.5 accent-[#5eead4]" />
                      <span className="min-w-0 flex-1"><span className="block font-mono text-xs text-text">{t.name}</span><span className="mt-0.5 block text-[11px] leading-snug text-muted line-clamp-2">{t.description}</span></span>
                      <span className="shrink-0"><StatusPill domain="risk" status={t.risk} size="sm" /></span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {err('allowedTools') && <p role="alert" className="mt-1.5 text-xs text-danger">{err('allowedTools')}</p>}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Budget (USD)" htmlFor="ag-budget" error={err('budgetUsd')} hint="Hard spending ceiling" className="sm:col-span-1"><Input id="ag-budget" inputMode="decimal" value={f.budgetUsd} onChange={(e) => set('budgetUsd', e.target.value)} className="font-mono tabular" aria-invalid={!!err('budgetUsd')} /></Field>
          <Field label="Max tokens" htmlFor="ag-tok" error={err('maxOutputTokens')} hint="16 – 32000"><Input id="ag-tok" inputMode="numeric" value={f.maxOutputTokens} onChange={(e) => set('maxOutputTokens', e.target.value)} className="font-mono tabular" aria-invalid={!!err('maxOutputTokens')} /></Field>
          <Field label="Iterations" htmlFor="ag-it" error={err('maxIterations')} hint="1 – 12"><Input id="ag-it" inputMode="numeric" value={f.maxIterations} onChange={(e) => set('maxIterations', e.target.value)} className="font-mono tabular" aria-invalid={!!err('maxIterations')} /></Field>
          <Field label="Concurrency" htmlFor="ag-cc" error={err('maxConcurrency')} hint="1 – 8"><Input id="ag-cc" inputMode="numeric" value={f.maxConcurrency} onChange={(e) => set('maxConcurrency', e.target.value)} className="font-mono tabular" aria-invalid={!!err('maxConcurrency')} /></Field>
        </div>
        {agent && <p className="flex items-center gap-2 text-xs text-muted"><Badge size="sm">Status</Badge><StatusPill domain="agent" status={agent.status} size="sm" />Change status from the inspector.</p>}
      </form>
    </Modal>
  );
}
