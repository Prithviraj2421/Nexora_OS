import type { MemoryVisibility } from '@nexora/contracts';
import type { MemoryEntry } from '@nexora/database';

/**
 * Caller context. `agentId` present => an agent is acting (visibility rules apply, reads are audited).
 * `agentId` absent => an operator (human, authenticated at the API layer) who sees every entry.
 */
export interface MemoryCtx {
  workspaceId: string;
  agentId?: string;
  runId?: string | null;
  stepId?: string | null;
  taskId?: string | null;
  actorLabel: string;
  /** label events as simulated (default true: the platform defaults to simulation) */
  simulated?: boolean;
}

export type MemoryEntryRow = MemoryEntry;
export interface MemoryHit extends MemoryEntry { rank: number | null; snippet: string | null }
export interface MemoryRevisionRow {
  id: string; memoryId: string; version: number; title: string; content: string;
  editedByAgentId: string | null; editedByLabel: string; runId: string | null; createdAt: Date;
}

export type MemoryErrorCode = 'not_found' | 'forbidden' | 'version_conflict' | 'invalid';
export class MemoryError extends Error {
  constructor(public code: MemoryErrorCode, message: string, public details?: Record<string, unknown>) {
    super(message); this.name = 'MemoryError';
  }
}

export type { MemoryVisibility };
