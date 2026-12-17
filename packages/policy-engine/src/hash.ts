import { createHash } from 'node:crypto';
import { canonicalJson } from '@nexora/contracts';

export interface ActionHashInput {
  kind: string; runId: string | null | undefined; stepId: string | null | undefined; tool: string; params: unknown;
}

/**
 * sha256 hex over canonicalJson({kind, runId, stepId, tool, params}). Key order of `params` is irrelevant;
 * undefined run/step are normalised to null so server and client agree.
 */
export function computeActionHash(a: ActionHashInput): string {
  return createHash('sha256')
    .update(canonicalJson({ kind: a.kind, runId: a.runId ?? null, stepId: a.stepId ?? null, tool: a.tool, params: a.params ?? {} }))
    .digest('hex');
}
