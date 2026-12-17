'use client';
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Field, Input, Select, Switch, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import type { MissedRunPolicy, ScheduleDto, WorkflowDto } from '@/lib/api-types';
import { FormBanner, Modal, fieldErrorsOf } from '../kit';
import { describeCron, localTz, occurrencesBetween, timezones, validateCron } from './cal';

const POLICIES: Array<{ value: MissedRunPolicy; label: string; hint: string }> = [
  { value: 'skip', label: 'Skip', hint: 'Missed occurrences are ignored; the next one runs on time.' },
  { value: 'run_once', label: 'Run once', hint: 'After downtime, run a single catch-up run however many were missed.' },
  { value: 'catch_up', label: 'Catch up', hint: 'Run every missed occurrence (capped at 50 per recovery).' },
];
const PRESETS: Array<[string, string]> = [['Weekdays 09:00', '0 9 * * 1-5'], ['Daily 08:30', '30 8 * * *'], ['Mondays 09:00', '0 9 * * 1'], ['Hourly', '0 * * * *'], ['1st of month', '0 6 1 * *']];

export function ScheduleFormDialog({ open, onOpenChange, schedule }: { open: boolean; onOpenChange: (o: boolean) => void; schedule: ScheduleDto | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const wfs = useApiQuery<{ items: WorkflowDto[] }>(qk.workflows, '/workflows');
  const [name, setName] = React.useState('');
  const [workflowId, setWorkflowId] = React.useState('');
  const [cron, setCron] = React.useState('0 9 * * 1-5');
  const [tz, setTz] = React.useState('UTC');
  const [policy, setPolicy] = React.useState<MissedRunPolicy>('skip');
  const [enabled, setEnabled] = React.useState(true);
  const [inputs, setInputs] = React.useState<Array<{ k: string; v: string }>>([]);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [form, setForm] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    if (!open) return;
    setName(schedule?.name ?? ''); setWorkflowId(schedule?.workflowId ?? ''); setCron(schedule?.cron ?? '0 9 * * 1-5'); setTz(schedule?.timezone ?? (localTz() || 'UTC'));
    setPolicy(schedule?.missedRunPolicy ?? 'skip'); setEnabled(schedule?.enabled ?? true); setInputs(Object.entries(schedule?.inputs ?? {}).map(([k, v]) => ({ k, v }))); setErrors({}); setForm(null);
  }, [open, schedule]);
  const clear = (k: string) => setErrors((e) => { const { [k]: _x, ...r } = e; return r; });

  const check = React.useMemo(() => validateCron(cron, tz), [cron, tz]);
  const preview = React.useMemo(() => (check.ok ? occurrencesBetween(check.normalized, tz, new Date(), new Date(Date.now() + 400 * 86_400_000), 5) : []), [check, tz]);
  const zones = React.useMemo(() => timezones(), []);
  const fmt = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const workflows = (wfs.data?.items ?? []).filter((w) => !w.archived);

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const v: Record<string, string> = {};
    if (!name.trim()) v.name = 'Name is required'; else if (name.length > 120) v.name = 'Name must be 120 characters or fewer';
    if (!workflowId) v.workflowId = 'Choose the workflow to launch';
    if (!check.ok) v.cron = check.error;
    const keys = inputs.map((i) => i.k.trim());
    if (keys.some((k) => !k)) v.inputs = 'Every input needs a name';
    else if (new Set(keys).size !== keys.length) v.inputs = 'Input names must be unique';
    if (Object.keys(v).length) { setErrors(v); setForm('Fix the highlighted fields and save again.'); return; }
    setBusy(true); setForm(null);
    try {
      const body = { workflowId, name: name.trim(), cron: cron.trim(), timezone: tz, enabled, missedRunPolicy: policy, inputs: Object.fromEntries(inputs.map((i) => [i.k.trim(), i.v])) };
      await api(schedule ? `/schedules/${schedule.id}` : '/schedules', { method: schedule ? 'PATCH' : 'POST', body });
      void qc.invalidateQueries({ queryKey: qk.schedules });
      toast({ tone: 'ok', title: schedule ? 'Schedule updated' : 'Schedule created', description: name.trim() });
      onOpenChange(false);
    } catch (e) {
      const r = fieldErrorsOf(e);
      if ((e as { code?: string }).code === 'INVALID_SCHEDULE') { const m = (e as Error).message; r.fields[/zone/i.test(m) ? 'timezone' : 'cron'] = m; r.form = null; }
      setErrors(r.fields); setForm(Object.keys(r.fields).length ? 'The server rejected some fields. See the messages below.' : r.form);
    } finally { setBusy(false); }
  };

  const cronErr = errors.cron ?? (cron.trim() && !check.ok ? check.error : undefined);
  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title={schedule ? `Edit ${schedule.name}` : 'New schedule'} description="Launch a workflow on a cron timer. Occurrences are computed in the schedule's own timezone, daylight saving included."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" type="submit" form="sch-form" loading={busy}>{schedule ? 'Save changes' : 'Create schedule'}</Button></>}>
      <form id="sch-form" onSubmit={submit} noValidate className="space-y-5">
        <FormBanner message={form} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" htmlFor="sc-name" error={errors.name}><Input id="sc-name" value={name} autoFocus onChange={(e) => { setName(e.target.value); clear('name'); }} aria-invalid={!!errors.name} /></Field>
          <Field label="Workflow" htmlFor="sc-wf" error={errors.workflowId}><Select id="sc-wf" value={workflowId} onValueChange={(v) => { setWorkflowId(v); clear('workflowId'); }} placeholder={wfs.isPending ? 'Loading workflows…' : 'Choose a workflow'} options={workflows.map((w) => ({ value: w.id, label: w.name }))} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-[1fr_16rem]">
          <Field label="Cron expression" htmlFor="sc-cron" error={cronErr} hint={check.ok ? undefined : 'Five fields: minute hour day-of-month month day-of-week'}>
            <Input id="sc-cron" value={cron} onChange={(e) => { setCron(e.target.value); clear('cron'); }} className="font-mono" spellCheck={false} aria-invalid={!!cronErr} aria-describedby="sc-cron-live" />
          </Field>
          <Field label="Timezone" htmlFor="sc-tz" error={errors.timezone}>
            <Input id="sc-tz" list="sc-tz-list" value={tz} onChange={(e) => { setTz(e.target.value); clear('timezone'); }} className="font-mono" spellCheck={false} aria-invalid={!!errors.timezone} />
            <datalist id="sc-tz-list">{zones.map((z) => <option key={z} value={z} />)}</datalist>
          </Field>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Cron presets">{PRESETS.map(([l, c]) => <button key={c} type="button" onClick={() => { setCron(c); clear('cron'); }} className="rounded-[3px] border border-border-strong px-2 py-1 font-mono text-[11px] text-muted hover:border-accent/50 hover:text-accent">{l}</button>)}</div>
        <div id="sc-cron-live" aria-live="polite" className="border border-border bg-bg/50 p-3">
          {check.ok ? (
            <>
              <p className="text-sm text-text">{describeCron(cron)} <span className="font-mono text-xs text-muted">({tz})</span></p>
              <ol className="mt-2 grid gap-x-6 gap-y-1 font-mono text-[11px] text-muted sm:grid-cols-2">{preview.length ? preview.map((d, i) => <li key={d.toISOString()}><span className="text-accent/70">{i + 1}.</span> {fmt(d)}</li>) : <li>No occurrence in the next 400 days.</li>}</ol>
            </>
          ) : <p className="text-sm text-danger">Not a valid schedule yet: {check.error}</p>}
        </div>
        <fieldset><legend className="mono-label mb-1.5">If a run is missed</legend>
          <div className="grid gap-2 sm:grid-cols-3">{POLICIES.map((p) => (
            <label key={p.value} className={`cursor-pointer border p-3 ${policy === p.value ? 'border-accent/60 bg-accent/[0.05]' : 'border-border hover:border-border-strong'}`}>
              <span className="flex items-center gap-2 text-sm font-medium"><input type="radio" name="sc-policy" checked={policy === p.value} onChange={() => setPolicy(p.value)} className="accent-[#5eead4]" />{p.label}</span><span className="mt-1 block text-[11px] leading-snug text-muted">{p.hint}</span>
            </label>
          ))}</div>
        </fieldset>
        <fieldset><legend className="mono-label mb-1.5">Workflow inputs</legend>
          <div className="space-y-2">{inputs.map((r, i) => (
            <div key={i} className="grid grid-cols-[1fr_2fr_auto] gap-2"><Input aria-label={`Input ${i + 1} name`} placeholder="name" value={r.k} className="font-mono" onChange={(e) => { setInputs((x) => x.map((y, j) => (j === i ? { ...y, k: e.target.value } : y))); clear('inputs'); }} /><Input aria-label={`Input ${i + 1} value`} placeholder="value" value={r.v} onChange={(e) => setInputs((x) => x.map((y, j) => (j === i ? { ...y, v: e.target.value } : y)))} /><Button variant="ghost" size="sm" aria-label={`Remove input ${i + 1}`} onClick={() => setInputs((x) => x.filter((_, j) => j !== i))}><Trash2 aria-hidden size={14} /></Button></div>
          ))}
            <Button size="sm" variant="secondary" onClick={() => setInputs((x) => [...x, { k: '', v: '' }])}><Plus aria-hidden size={13} />Add input</Button>
            {errors.inputs && <p role="alert" className="text-xs text-danger">{errors.inputs}</p>}</div>
        </fieldset>
        <label className="flex items-center gap-3 text-sm"><Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Enabled" />{enabled ? 'Enabled: fires on schedule' : 'Paused: saved but never fires'}</label>
      </form>
    </Modal>
  );
}
