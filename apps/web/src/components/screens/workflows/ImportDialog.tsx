'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { FileJson, Upload } from 'lucide-react';
import { Button, Dialog, DialogContent, Field, Input, Textarea, useToast } from '@/components/ui';
import { api, isApiError } from '@/lib/api';
import { qk } from '@/lib/query';
import type { GraphIssue, WorkflowSaveResponse } from '@/lib/api-types';
import { IssueRow } from './GenerateDialog';

/** Import an exported workflow (nexora.workflow v1) or a bare graph. JSON is parsed here; the server validates the whole document. */
export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter(); const qc = useQueryClient(); const { toast } = useToast();
  const [text, setText] = React.useState('');
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [issues, setIssues] = React.useState<GraphIssue[]>([]);
  const file = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { if (!open) { setText(''); setName(''); setError(null); setIssues([]); } }, [open]);

  let parsed: unknown; let parseError: string | null = null;
  if (text.trim()) { try { parsed = JSON.parse(text); } catch (e) { parseError = e instanceof Error ? e.message : 'Invalid JSON'; } }
  const ready = text.trim().length > 0 && !parseError;

  const submit = async () => {
    setBusy(true); setError(null); setIssues([]);
    try {
      const r = await api<WorkflowSaveResponse>('/workflows/import', { method: 'POST', body: { json: parsed, ...(name.trim() ? { name: name.trim() } : {}) } });
      await qc.invalidateQueries({ queryKey: qk.workflows });
      toast({ tone: 'ok', title: 'Workflow imported', description: `"${r.workflow.name}" is saved as version 1.` });
      onOpenChange(false); router.push(`/workflows/${r.workflow.id}`);
    } catch (e) {
      if (isApiError(e)) {
        const d = e.details as { issues?: unknown } | undefined;
        if (Array.isArray(d?.issues)) setIssues(d.issues.slice(0, 12).map((x) => (typeof x === 'object' && x ? { severity: 'error', code: String((x as { code?: unknown }).code ?? e.code), message: String((x as { message?: unknown }).message ?? JSON.stringify(x)) } : { severity: 'error', code: e.code, message: String(x) })));
        setError(e.message);
      } else setError('Unexpected error');
    } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Import workflow JSON" description="Choose an exported .json file or paste its contents. The server validates the graph before anything is saved." className="w-[min(94vw,40rem)]">
        <div className="space-y-4">
          <div>
            <input ref={file} type="file" accept="application/json,.json" className="sr-only" aria-label="Choose a workflow JSON file" tabIndex={-1}
              onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setText(await f.text()); if (!name) setName(''); } e.target.value = ''; }} />
            <Button variant="secondary" size="sm" onClick={() => file.current?.click()}><Upload aria-hidden size={14} />Choose file</Button>
          </div>
          <Field label="JSON" htmlFor="imp-json" error={parseError ? `Not valid JSON: ${parseError}` : undefined}>
            <Textarea id="imp-json" rows={9} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} aria-invalid={!!parseError} className="font-mono text-xs" placeholder='{ "format": "nexora.workflow", ... }' />
          </Field>
          <Field label="Name override (optional)" htmlFor="imp-name" hint="Leave blank to keep the name in the file."><Input id="imp-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
          {error && <div role="alert" className="border border-danger/40 bg-danger/[0.05] p-3 text-sm text-danger">{error}{issues.length > 0 && <ul className="mt-2 space-y-1.5">{issues.map((i, k) => <IssueRow key={k} i={i} />)}</ul>}</div>}
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" disabled={!ready} loading={busy} onClick={() => void submit()}><FileJson aria-hidden size={14} />Import workflow</Button></div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
