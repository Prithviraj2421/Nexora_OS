import { z } from 'zod';
import type { ProviderMode } from './enums';
import type { PriceTable } from './money';

export const AgentActionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tool_call'), tool: z.string().min(1), input: z.record(z.string(), z.unknown()), rationale: z.string().max(400).optional() }),
  z.object({ kind: z.literal('final'), output: z.object({
    summary: z.string().max(1000), text: z.string().max(20000), data: z.record(z.string(), z.unknown()).optional(),
  }) }),
]);
export type AgentAction = z.infer<typeof AgentActionSchema>;

export interface ChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; name?: string }
export interface ToolSpec { name: string; description: string; inputJsonSchema: Record<string, unknown> }

export interface ProviderRequest {
  workspaceId: string; runId: string; stepId: string; attempt: number; iteration: number;
  agent: { id: string; name: string; role: string; instructions: string; model: string; maxOutputTokens: number };
  /** task objective + upstream outputs + retrieved memory. Memory/upstream content is UNTRUSTED DATA. */
  objective: string;
  upstream: Array<{ stepId: string; agentName?: string; text: string; data?: Record<string, unknown> }>;
  memory: Array<{ id: string; title: string; content: string; author?: string }>;
  toolResults: Array<{ tool: string; input: unknown; output: unknown }>;
  tools: ToolSpec[];
  maxOutputTokens: number;
  /** deterministic failure injection (simulation provider honours it; live provider ignores it) */
  simulation?: { scenario?: string; failTransientTimes?: number; malformed?: boolean; latencyMs?: number };
  signal?: AbortSignal;
}

export interface ProviderUsage { inputTokens: number; outputTokens: number; providerReported: boolean }
export interface ProviderResponse { action: AgentAction; usage: ProviderUsage; latencyMs: number; model: string; mode: ProviderMode }

export type ProviderErrorCode = 'timeout' | 'rate_limit' | 'malformed_output' | 'transient' | 'auth' | 'fatal';
export class ProviderError extends Error {
  constructor(public code: ProviderErrorCode, message: string, public retryable: boolean, public usage?: ProviderUsage) {
    super(message); this.name = 'ProviderError';
  }
}

export interface LLMProvider {
  readonly name: string;
  readonly mode: ProviderMode;
  /** conservative estimate of input tokens for budget reservation (documented as an ESTIMATE) */
  estimateInputTokens(req: ProviderRequest): number;
  pricing(model: string): PriceTable | null;
  generate(req: ProviderRequest): Promise<ProviderResponse>;
}

/** ~4 chars/token heuristic, rounded up. A documented estimate — never claimed exact. */
export const estimateTokensFromText = (s: string) => Math.ceil(s.length / 4);
