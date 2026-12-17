'use client';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { ExecutionEvent } from '@nexora/contracts';

export const EVENT_CAP = 2000;
export type ConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

interface LiveState {
  events: ExecutionEvent[];           // oldest -> newest, capped at EVENT_CAP
  lastSeq: number;                    // highest globalSeq seen (SSE cursor)
  connection: ConnectionState;
  retryInMs: number | null;
  selectedAgentId: string | null;
  selectedRunId: string | null;
  paletteOpen: boolean;
  pushEvents: (batch: ExecutionEvent[]) => void;
  setConnection: (c: ConnectionState, retryInMs?: number | null) => void;
  selectAgent: (id: string | null) => void;
  selectRun: (id: string | null) => void;
  setPaletteOpen: (open: boolean) => void;
  clearEvents: () => void;
}

export const useLiveStore = create<LiveState>((set) => ({
  events: [], lastSeq: 0, connection: 'idle', retryInMs: null, selectedAgentId: null, selectedRunId: null, paletteOpen: false,
  pushEvents: (batch) => set((s) => {
    const fresh = batch.filter((e) => e.globalSeq > s.lastSeq).sort((a, b) => a.globalSeq - b.globalSeq);
    if (fresh.length === 0) return s;
    const merged = s.events.length + fresh.length > EVENT_CAP ? [...s.events, ...fresh].slice(-EVENT_CAP) : [...s.events, ...fresh];
    return { events: merged, lastSeq: fresh[fresh.length - 1]!.globalSeq };
  }),
  setConnection: (connection, retryInMs = null) => set({ connection, retryInMs }),
  selectAgent: (selectedAgentId) => set({ selectedAgentId }),
  selectRun: (selectedRunId) => set({ selectedRunId }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  clearEvents: () => set({ events: [], lastSeq: 0 }),
}));

interface PrefsState {
  pauseAnimations: boolean;
  railCollapsed: boolean;
  setPauseAnimations: (v: boolean) => void;
  setRailCollapsed: (v: boolean) => void;
}

/** Persisted UI preferences. Hydrated manually after mount (skipHydration) to avoid SSR mismatches. */
export const usePrefs = create<PrefsState>()(
  persist(
    (set) => ({
      pauseAnimations: false, railCollapsed: false,
      setPauseAnimations: (pauseAnimations) => set({ pauseAnimations }),
      setRailCollapsed: (railCollapsed) => set({ railCollapsed }),
    }),
    { name: 'nexora.prefs.v1', storage: createJSONStorage(() => localStorage), skipHydration: true },
  ),
);
