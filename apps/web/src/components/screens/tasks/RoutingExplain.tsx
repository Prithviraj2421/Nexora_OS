'use client';
import * as React from 'react';
import { Ban, Crown } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { RoutingDecision } from '@/lib/api-types';
import { ROUTING_WEIGHTS } from './meta';

const FACTORS = [['capability', 'Capability'], ['keyword', 'Keywords'], ['workload', 'Workload'], ['budget', 'Budget'], ['permissions', 'Tools']] as const;

/** Ranked routing decision with the five scored factors per candidate. Everything here is the server's deterministic output. */
export function RoutingExplain({ decision, preview, onAssign, assigningId }: { decision: RoutingDecision; preview?: boolean; onAssign?: (agentId: string) => void; assigningId?: string | null }) {
  const ranked = [...decision.candidates].sort((a, b) => (a.disqualified ? 1 : 0) - (b.disqualified ? 1 : 0) || b.score - a.score);
  return (
    <div className="space-y-3">
      <p className="border-l-2 border-accent pl-3 text-sm leading-relaxed text-text/90">{(preview ? decision.explanation.replace(/^Assigned to\b/, 'Would assign to') : decision.explanation).replace(/\s\(\)/g, '')}</p>
      {ranked.length === 0 ? <p className="text-sm text-muted">No candidate agents were eligible.</p> : (
        <ol className="divide-y divide-border border border-border">
          {ranked.map((c, i) => {
            const chosen = c.agentId === decision.chosenAgentId;
            return (
              <li key={c.agentId} className={cn('px-3 py-2.5', chosen && 'bg-accent/[0.05]', c.disqualified && 'opacity-60')}>
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="tabular font-mono text-[11px] text-muted">{String(i + 1).padStart(2, '0')}</span>
                    <span className="truncate font-medium text-text">{c.name}</span>
                    {chosen && <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-accent"><Crown aria-hidden size={11} />Chosen</span>}
                    {c.disqualified && <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-danger"><Ban aria-hidden size={11} />Disqualified</span>}
                  </div>
                  <div className="flex items-center gap-3">
                    {c.disqualified ? <span className="font-mono text-sm text-muted" aria-label="No score: disqualified">n/a</span> : <span className="tabular font-mono text-sm text-text" aria-label={`Score ${c.score.toFixed(2)} of 1`}>{c.score.toFixed(2)}</span>}
                    {onAssign && !c.disqualified && <button type="button" disabled={assigningId === c.agentId} onClick={() => onAssign(c.agentId)} className="font-mono text-[11px] text-accent-2 hover:underline disabled:opacity-50">{assigningId === c.agentId ? 'Assigning…' : 'Assign'}</button>}
                  </div>
                </div>
                {c.disqualified ? <p className="mt-1 text-xs text-danger/90">{c.disqualified}</p> : (
                  <ul className="mt-2 grid grid-cols-5 gap-2">
                    {FACTORS.map(([k, label]) => {
                      const v = c.factors[k];
                      return (
                        <li key={k} aria-label={`${label}: ${v.toFixed(2)}, weight ${ROUTING_WEIGHTS[k]}`}>
                          <div className="mb-1 flex justify-between font-mono text-[9px] uppercase tracking-wide text-muted"><span>{label}</span><span className="tabular text-text/80">{v.toFixed(2)}</span></div>
                          <div aria-hidden className="h-1 bg-border"><div className={cn('h-full', chosen ? 'bg-accent' : 'bg-accent-2/70')} style={{ width: `${Math.round(v * 100)}%` }} /></div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <p className="font-mono text-[10px] text-muted">Weights: capability {ROUTING_WEIGHTS.capability} · keywords {ROUTING_WEIGHTS.keyword} · workload {ROUTING_WEIGHTS.workload} · budget {ROUTING_WEIGHTS.budget} · tools {ROUTING_WEIGHTS.permissions}. Deterministic; computed from stored records.</p>
    </div>
  );
}
