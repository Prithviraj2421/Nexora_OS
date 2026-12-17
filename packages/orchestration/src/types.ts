import type { LLMProvider, ToolSpec } from '@nexora/contracts';
import type { Db, WorkflowRun } from '@nexora/database';
import type { Logger } from '@nexora/observability';
import { OrchestrationError } from './errors';

export interface RetryConfig { baseMs: number; maxAttempts: number }

export interface EngineContext {
  db: Db;
  providers: { simulation: LLMProvider; openai?: LLMProvider };
  logger: Logger;
  workerId: string;
  /** injectable clock (tests); used for job scheduling, backoff and approval expiry */
  now?: () => Date;
  /** step-level retry policy for retryable provider errors: delay = baseMs * 2^(attempt-1), at most maxAttempts attempts */
  retry?: RetryConfig;
  /** choose the provider for a run. Default: simulation runs -> providers.simulation; live runs -> providers.openai or a typed error (NEVER a silent simulation fallback) */
  resolveProvider?: (run: Pick<WorkflowRun, 'providerName' | 'simulated'>) => LLMProvider;
  /** abort a model call after this many ms (default 60_000) */
  modelTimeoutMs?: number;
  /** lease granted per claimed job (default 60_000) */
  leaseMs?: number;
}

export const DEFAULT_ENGINE_RETRY: RetryConfig = { baseMs: 1_000, maxAttempts: 4 };
export const nowOf = (ctx: Pick<EngineContext, 'now'>): Date => (ctx.now ? ctx.now() : new Date());
export const retryOf = (ctx: Pick<EngineContext, 'retry'>): RetryConfig => ctx.retry ?? DEFAULT_ENGINE_RETRY;

export function defaultResolveProvider(ctx: Pick<EngineContext, 'providers'>, run: Pick<WorkflowRun, 'providerName' | 'simulated'>): LLMProvider {
  if (run.providerName === 'simulation') return ctx.providers.simulation;
  if (run.providerName === 'openai') {
    if (!ctx.providers.openai) throw new OrchestrationError('PROVIDER_UNAVAILABLE', 'this run requires the live "openai" provider but none is configured; refusing to fall back to simulation');
    return ctx.providers.openai;
  }
  throw new OrchestrationError('PROVIDER_UNAVAILABLE', `unknown provider "${run.providerName}"`);
}
export function resolveProviderFor(ctx: EngineContext, run: Pick<WorkflowRun, 'providerName' | 'simulated'>): LLMProvider {
  return ctx.resolveProvider ? ctx.resolveProvider(run) : defaultResolveProvider(ctx, run);
}

/** Convenience constructor for tests / apps: fills a silent logger and a worker id when none is supplied. */
export function createEngineContext(o: Pick<EngineContext, 'db' | 'providers'> & Partial<EngineContext>): EngineContext {
  return { workerId: `worker-${process.pid}`, logger: silentLogger(), ...o } as EngineContext;
}
function silentLogger(): Logger {
  const l: Logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => l, isEnabled: () => false, time: async (_m, fn) => fn() };
  return l;
}

/* ------------------------------------------------------------------ step checkpoint */
export interface ToolResultEntry { tool: string; input: unknown; output: unknown }
export interface PendingToolCall { iteration: number; toolCallId: string; tool: string; input: unknown; /** what the model originally asked for (input may hold the schema-normalised form after approval gating) */ rawInput?: unknown }
export type StepCheckpoint = {
  /** an attempt is in progress / paused (approval, budget) and must be CONTINUED, not restarted */
  attemptOpen?: boolean;
  /** number of model calls completed (the next model call is iteration+1) */
  iteration?: number;
  toolResults?: ToolResultEntry[];
  usage?: { inputTokens: number; outputTokens: number; costMicro: number };
  /** tool call produced by the model (or node) that has not finished processing yet; survives a crash */
  pending?: PendingToolCall | null;
  pendingApproval?: { approvalId: string; toolCallId: string; tool: string; iteration: number } | null;
  memory?: Array<{ id: string; title: string; content: string; author?: string }>;
  memoryLoaded?: boolean;
  artifacts?: Array<{ artifactId: string; kind: string; title: string }>;
  /** bumped whenever a paused step is re-readied (keeps job dedupe keys unique per resume) */
  resumes?: number;
  /** bumped by manual retry recovery (keeps tool-call idempotency keys unique after a fresh restart) */
  generation?: number;
  lastError?: string;
}
export const cpOf = (raw: unknown): StepCheckpoint => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as StepCheckpoint) : {});

export type { ToolSpec };
