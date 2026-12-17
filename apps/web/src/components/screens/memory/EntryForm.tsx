'use client';
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { Button, Field, Input, Select, Textarea, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { useApiQuery } from '@/hooks/useApi';
import { qk } from '@/lib/query';
import type { AgentDto, MemoryEntryDto, MemoryVisibility, MemoryWriteResponse } from '@/lib/api-types';
import { FormBanner, Modal, TagInput, fieldErrorsOf } from '../kit';
import { VISIBILITY, UNTRUSTED_NOTE } from './meta';
import { diffLines } from './diff';
import { DiffView } from './DiffView';

/** Create or edit. Edits send expectedVersion; a VERSION_CONFLICT shows the newer revision against your draft and lets you rebase explicitly. */
export function EntryFormDialog({ open, onOpenChange, entry, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; entry: MemoryEntryDto | null; onSaved: (e: MemoryEntryDto) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const agents = useApiQuery<{ items: AgentDto[] }>(qk.agents, '/agents', { includeArchived: true });
  const [title, setTitle] = React.useState('');
  const [content, setContent] = React.useState('');
  const [tags, setTags] = React.useState<string[]>([]);
  const [vis, setVis] = React.useState<MemoryVisibility>('workspace');
  const [allowed, setAllowed] = React.useState<string[]>([]);
  const [baseVersion, setBaseVersion] = React.useState(1);
  const [conflict, setConflict] = React.useState<MemoryEntryDto | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [form, setForm] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    setTitle(entry?.title ?? ''); setContent(entry?.content ?? ''); setTags(entry?.tags ?? []); setVis(entry?.visibility ?? 'workspace'); setAllowed(entry?.allowedAgentIds ?? []);
    setBaseVersion(entry?.version ?? 1); setConflict(null); setErrors({}); setForm(null);
  }, [open, entry]);
  const clear = (k: string) => setErrors((e) => { const { [k]: _x, ...r } = e; return r; });
  const live = (agents.data?.items ?? []).filter((a) => a.status !== 'archived');

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const v: Record<string, string> = {};
    if (!title.trim()) v.title = 'Title is required'; else if (title.length > 200) v.title = 'Title must be 200 characters or fewer';
    if (!content.trim()) v.content = 'Content is required'; else if (content.length > 20000) v.content = 'Content must be 20,000 characters or fewer';
    if (tags.length > 20) v.tags = 'At most 20 tags';
    if (vis === 'restricted' && allowed.length === 0) v.allowedAgentIds = 'Choose at least one agent that may read a restricted entry';
    if (Object.keys(v).length) { setErrors(v); setForm('Fix the highlighted fields and save again.'); return; }
    setBusy(true); setForm(null);
    try {
      const body = { title: title.trim(), content, tags, visibility: vis, allowedAgentIds: vis === 'restricted' ? allowed : [] };
      let saved: MemoryEntryDto;
      if (entry) saved = await api<MemoryEntryDto>(`/memory/${entry.id}`, { method: 'PATCH', body: { ...body, expectedVersion: baseVersion } });
      else {
        const r = await api<MemoryWriteResponse>('/memory', { method: 'POST', body: { ...body, source: 'operator' } });
        saved = r.entry;
        if (!r.created) toast({ tone: 'info', title: 'Identical content already exists', description: 'Nothing new was stored. Opening the existing entry.' });
      }
      void qc.invalidateQueries({ queryKey: qk.memory });
      if (entry || saved) toast({ tone: 'ok', title: entry ? `Saved as version ${saved.version}` : 'Entry stored' });
      onSaved(saved); onOpenChange(false);
    } catch (e) {
      if (isApiError(e) && e.code === 'VERSION_CONFLICT' && entry) {
        try { setConflict(await api<MemoryEntryDto>(`/memory/${entry.id}`)); } catch { /* fall through to banner */ }
        setForm(`This entry changed while you were editing (you started from version ${baseVersion}). Review the newer version below.`);
      } else {
        const r = fieldErrorsOf(e); setErrors(r.fields); setForm(Object.keys(r.fields).length ? 'The server rejected some fields. See the messages below.' : r.form);
      }
    } finally { setBusy(false); }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title={entry ? 'Edit entry' : 'New memory entry'} description="Each save is a new immutable revision. Content is stored as untrusted data."
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" type="submit" form="mem-form" loading={busy}>{conflict ? 'Overwrite newer version' : entry ? 'Save revision' : 'Store entry'}</Button></>}>
      <form id="mem-form" onSubmit={submit} noValidate className="space-y-5">
        <FormBanner message={form} />
        {conflict && entry && (
          <section className="border border-warn/50 bg-warn/[0.05] p-4" aria-label="Version conflict">
            <p className="flex items-center gap-2 font-mono text-xs uppercase tracking-wider text-warn"><TriangleAlert aria-hidden size={14} />Version {conflict.version} exists, you edited version {baseVersion}</p>
            <p className="mt-2 text-sm text-muted">Lines marked − are in the newer saved version, lines marked + are in your draft. Choose how to continue.</p>
            <div className="mt-3 max-h-48 overflow-auto"><DiffView lines={diffLines(conflict.content, content)} /></div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => { setTitle(conflict.title); setContent(conflict.content); setTags(conflict.tags); setVis(conflict.visibility); setAllowed(conflict.allowedAgentIds); setBaseVersion(conflict.version); setConflict(null); setForm(null); }}>Discard my changes, load version {conflict.version}</Button>
              <Button size="sm" variant="outline" onClick={() => { setBaseVersion(conflict.version); setConflict(null); setForm(`Rebased on version ${conflict.version}. Saving now overwrites it with your draft (the old version stays in history).`); }}>Keep my draft and rebase</Button>
            </div>
          </section>
        )}
        <Field label="Title" htmlFor="mem-title" error={errors.title}><Input id="mem-title" value={title} autoFocus onChange={(e) => { setTitle(e.target.value); clear('title'); }} aria-invalid={!!errors.title} /></Field>
        <Field label="Content" htmlFor="mem-content" error={errors.content} hint={`${content.length}/20000. ${UNTRUSTED_NOTE}`}><Textarea id="mem-content" rows={10} value={content} onChange={(e) => { setContent(e.target.value); clear('content'); }} aria-invalid={!!errors.content} /></Field>
        <Field label="Tags" htmlFor="mem-tags" error={errors.tags} hint="Used for filtering and by agents when searching."><TagInput id="mem-tags" value={tags} onChange={setTags} placeholder="policy" normalize={(s) => s.toLowerCase()} /></Field>
        <Field label="Visibility" htmlFor="mem-vis" hint={VISIBILITY[vis].hint}>
          <Select id="mem-vis" value={vis} onValueChange={(v) => { setVis(v as MemoryVisibility); clear('allowedAgentIds'); }} options={(Object.keys(VISIBILITY) as MemoryVisibility[]).map((k) => ({ value: k, label: VISIBILITY[k].label }))} />
        </Field>
        {vis === 'restricted' && (
          <fieldset aria-describedby="mem-allow-err"><legend className="mono-label mb-1.5">Agents allowed to read</legend>
            <ul className="grid gap-1.5 sm:grid-cols-2">{live.map((a) => (
              <li key={a.id}><label className="flex cursor-pointer items-center gap-2 border border-border px-2.5 py-1.5 text-sm"><input type="checkbox" className="size-3.5 accent-[#5eead4]" checked={allowed.includes(a.id)} onChange={() => { setAllowed((x) => (x.includes(a.id) ? x.filter((y) => y !== a.id) : [...x, a.id])); clear('allowedAgentIds'); }} />{a.name}<span className="text-xs text-muted">{a.role}</span></label></li>
            ))}</ul>
            {errors.allowedAgentIds && <p id="mem-allow-err" role="alert" className="mt-1.5 text-xs text-danger">{errors.allowedAgentIds}</p>}
          </fieldset>
        )}
      </form>
    </Modal>
  );
}
