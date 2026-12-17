'use client';

import { createContext, useContext } from 'react';
import type { GraphIssue, ReplayState } from '@nexora/contracts';
import type { StudioAgent } from './types';

export interface StudioCtxValue {
  agents: Map<string, StudioAgent>;
  replay: ReplayState | null;
  issuesByNode: Map<string, GraphIssue[]>;
  readOnly: boolean;
  reducedMotion: boolean;
}

export const StudioCtx = createContext<StudioCtxValue>({ agents: new Map(), replay: null, issuesByNode: new Map(), readOnly: false, reducedMotion: false });
export const useStudioCtx = () => useContext(StudioCtx);
