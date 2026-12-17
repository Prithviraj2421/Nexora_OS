'use client';
import * as React from 'react';
import { History, RotateCcw, SquarePen } from 'lucide-react';
import type { WorkflowGraph } from '@nexora/contracts';
import { Button, ConfirmDialog, Sheet, SheetContent, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime, relativeTime } from '@/lib/format';
import type { WorkflowVersionDto } from '@/lib/api-types';
import { errMsg } from '../_shared/kit';

interface VersionWithGraph extends WorkflowVersionDto { graph: WorkflowGraph }

export function VersionsPanel({ open, onOpenChange, workflowId, versions, current, dirty, onLoad, onRestore }: {
  open: boolean; onOpenChange: (o: boolean) => void; workflowId: string; versions: WorkflowVersionDto[]; current: number; dirty: boolean;
  /** put an old version into the editor as an unsaved draft */
  onLoad: (v: number, graph: WorkflowGraph) => void;
  /** restore = save the old graph as a NEW version; resolves when saved */
  onRestore: (v: number, graph: WorkflowGraph) => Promise<void>;
}) {
  const { toast } = useToast();
  const [busy, setBusy] = React.useState<number | null>(null);
  const [restoring, setRestoring] = React.useState<WorkflowVersionDto | null>(null);
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const fetchV = (n: number) => api<VersionWithGraph>(`/workflows/${workflowId}/versions`, { query: { version: n } });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title="Version history" description="Every save is an immutable version. Restoring never rewrites history: it saves the old graph as a new version." className="w-[min(94vw,26rem)]">
        <ol className="p-4">
          {sorted.map((v) => (
            <li key={v.id} className="relative border-l border-border-strong pb-6 pl-5 last:pb-0">
              <span aria-hidden className={`absolute -left-[5px] top-1.5 size-[9px] ${v.version === current ? 'bg-accent' : 'border border-border-strong bg-bg'}`} />
              <div className="flex items-baseline gap-3">
                <span className="font-display text-2xl font-semibold tabular">v{v.version}</span>
                {v.version === current && <span className="border border-accent/50 px-1.5 py-px font-mono text-[10px] uppercase text-accent">Current</span>}
                <span className="ml-auto font-mono text-[11px] text-muted" title={formatDateTime(v.createdAt)}>{relativeTime(v.createdAt)}</span>
              </div>
              <p className="mt-1 text-[13px] leading-snug text-text/90">{v.note || 'No note'}</p>
              <p className="mt-0.5 font-mono text-[11px] text-muted">{v.nodeCount} nodes</p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" loading={busy === v.version} onClick={async () => { setBusy(v.version); try { const g = await fetchV(v.version); onLoad(v.version, g.graph); onOpenChange(false); } catch (e) { toast({ tone: 'danger', title: 'Could not load the version', description: errMsg(e) }); } finally { setBusy(null); } }}><SquarePen aria-hidden size={13} />Open in editor</Button>
                {v.version !== current && <Button size="sm" variant="outline" onClick={() => setRestoring(v)}><RotateCcw aria-hidden size={13} />Restore as new version</Button>}
              </div>
            </li>
          ))}
          {sorted.length === 0 && <p className="text-sm text-muted">No versions recorded.</p>}
        </ol>
        <p className="flex items-start gap-2 border-t border-border p-4 text-xs text-muted"><History aria-hidden size={14} className="mt-px shrink-0" />“Open in editor” loads the old graph as an unsaved draft. Nothing is stored until you save.</p>
      </SheetContent>
      <ConfirmDialog open={!!restoring} onOpenChange={(o) => { if (!o) setRestoring(null); }} title={`Restore v${restoring?.version} as a new version?`} confirmLabel="Restore as new version"
        description={<>The graph of v{restoring?.version} will be saved as version {Math.max(...versions.map((x) => x.version), 0) + 1}. Existing versions and past runs are untouched.{dirty && <span className="mt-2 block text-warn">You have unsaved changes in the editor; they will be replaced.</span>}</>}
        onConfirm={async () => { if (!restoring) return; const g = await fetchV(restoring.version); await onRestore(restoring.version, g.graph); onOpenChange(false); }} />
    </Sheet>
  );
}
