'use client';
import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { SSE_EVENT_NAME, type EventType, type ExecutionEvent } from '@nexora/contracts';
import { useLiveStore } from '@/stores/live';
import { qk } from '@/lib/query';

type Keys = ReadonlyArray<readonly string[]>;

/** Which query roots each event type makes stale. */
export function keysForEvent(type: EventType): Keys {
  if (type.startsWith('RUN_')) return [qk.runs, qk.tasks, qk.overview];
  if (type.startsWith('APPROVAL_')) return [qk.approvals, qk.runs, qk.tasks, qk.overview];
  if (type.startsWith('BUDGET_') || type === 'COST_RECORDED') return [qk.budgets, qk.overview];
  if (type.startsWith('MEMORY_')) return [qk.memory];
  if (type.startsWith('SCHEDULE_')) return [qk.schedules, qk.runs];
  if (type === 'ARTIFACT_CREATED') return [qk.reports, qk.runs];
  if (type === 'TASK_ASSIGNED' || type === 'ROUTING_DECIDED' || type.startsWith('STEP_') || type === 'AGENT_STARTED' || type.startsWith('HANDOFF_')) return [qk.tasks, qk.runs, qk.agents];
  if (type.startsWith('MODEL_') || type.startsWith('TOOL_')) return [qk.runs];
  if (type.startsWith('RETRY_')) return [qk.runs];
  return [];
}

const BACKOFF_BASE = 1000, BACKOFF_MAX = 15000, FLUSH_MS = 120, INVALIDATE_MS = 400;

/**
 * Opens GET /api/events/stream, resumes from the last seen globalSeq, reconnects with exponential backoff + jitter,
 * fans frames into the capped zustand store and (debounced) invalidates affected query keys. Mount ONCE in the shell.
 */
export function useEventStream(enabled = true): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    return startEventStream(qc);
  }, [qc, enabled]);
}

export function startEventStream(qc: QueryClient): () => void {
  const store = useLiveStore;
  let es: EventSource | null = null;
  let stopped = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let invTimer: ReturnType<typeof setTimeout> | undefined;
  let buffer: ExecutionEvent[] = [];
  const dirty = new Map<string, readonly string[]>();

  const flush = () => {
    flushTimer = undefined;
    if (buffer.length) { const b = buffer; buffer = []; store.getState().pushEvents(b); }
  };
  const scheduleInvalidate = () => {
    if (invTimer) return;
    invTimer = setTimeout(() => {
      invTimer = undefined;
      for (const k of dirty.values()) void qc.invalidateQueries({ queryKey: k });
      dirty.clear();
    }, INVALIDATE_MS);
  };

  const connect = () => {
    if (stopped) return;
    store.getState().setConnection(attempt === 0 ? 'connecting' : 'reconnecting');
    const after = store.getState().lastSeq;
    es = new EventSource(`/api/events/stream${after > 0 ? `?after=${after}` : ''}`);
    es.onopen = () => { attempt = 0; store.getState().setConnection('open'); };
    es.addEventListener(SSE_EVENT_NAME, (msg) => {
      try {
        const ev = JSON.parse((msg as MessageEvent<string>).data) as ExecutionEvent;
        buffer.push(ev);
        for (const k of keysForEvent(ev.type)) dirty.set(k.join('/'), k);
        if (!flushTimer) flushTimer = setTimeout(flush, FLUSH_MS);
        scheduleInvalidate();
      } catch { /* malformed frame: ignore */ }
    });
    es.onerror = () => {
      es?.close(); es = null;
      if (stopped) return;
      const delay = Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      attempt += 1;
      store.getState().setConnection('reconnecting', Math.round(delay));
      retryTimer = setTimeout(connect, delay);
    };
  };
  connect();
  return () => {
    stopped = true;
    es?.close(); clearTimeout(retryTimer); clearTimeout(flushTimer); clearTimeout(invTimer);
    flush();
    store.getState().setConnection('closed');
  };
}
