import {
  AgentActionSchema, ProviderError, estimateTokensFromText, sanitizePayload,
  type LLMProvider, type PriceTable, type ProviderRequest, type ProviderResponse, type ProviderUsage,
} from '@nexora/contracts';
import { DEFAULT_LIVE_PRICING } from './pricing';
import { buildMessages, promptText } from './prompt';

export interface OpenAICompatibleConfig {
  apiKey: string;
  /** e.g. https://api.openai.com/v1 (no trailing /chat/completions) */
  baseURL?: string;
  model?: string;
  timeoutMs?: number;
  /** 'auto' tries json_schema and falls back to json_object when the endpoint rejects response_format */
  structuredOutput?: 'auto' | 'json_schema' | 'json_object';
  /** some newer models require max_completion_tokens */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens';
  pricing?: Record<string, PriceTable>;
  /** injectable for tests */
  fetch?: typeof fetch;
}

const ACTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['tool_call', 'final'] },
    tool: { type: 'string' }, input: { type: 'object' }, rationale: { type: 'string' },
    output: { type: 'object', properties: { summary: { type: 'string' }, text: { type: 'string' }, data: { type: 'object' } }, required: ['summary', 'text'] },
  },
  required: ['kind'],
} as const;

export class OpenAICompatibleProvider implements LLMProvider {
  readonly name = 'openai';
  readonly mode = 'live' as const;
  private readonly apiKey: string;
  private readonly baseURL: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private structured: 'json_schema' | 'json_object';
  private readonly autoFallback: boolean;
  private readonly maxTokensParam: string;
  private readonly prices: Record<string, PriceTable>;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: OpenAICompatibleConfig) {
    if (!cfg.apiKey) throw new Error('OpenAICompatibleProvider requires an apiKey');
    this.apiKey = cfg.apiKey;
    this.baseURL = (cfg.baseURL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.model = cfg.model ?? 'gpt-4o-mini';
    this.timeoutMs = cfg.timeoutMs ?? 60_000;
    const so = cfg.structuredOutput ?? 'auto';
    this.structured = so === 'json_object' ? 'json_object' : 'json_schema';
    this.autoFallback = so === 'auto';
    this.maxTokensParam = cfg.maxTokensParam ?? 'max_tokens';
    this.prices = cfg.pricing ?? { ...DEFAULT_LIVE_PRICING };
    this.fetchImpl = cfg.fetch ?? fetch;
  }

  /** Never leaks the key: only reveals the endpoint host/model. */
  toJSON() { return { name: this.name, mode: this.mode, baseURL: this.baseURL, model: this.model }; }

  /** Heuristic upper-bound estimate (chars/3 + overhead). The real count is reported by the API after the call. */
  estimateInputTokens(req: ProviderRequest): number {
    return Math.ceil(promptText(buildMessages(req)).length / 3) + 128;
  }
  pricing(model: string): PriceTable | null { return this.prices[model] ?? null; }

  private scrub(s: string): string {
    let out = sanitizePayload(s);
    if (this.apiKey) out = out.split(this.apiKey).join('[REDACTED]');
    return out.length > 300 ? `${out.slice(0, 300)}…` : out;
  }

  async generate(req: ProviderRequest): Promise<ProviderResponse> {
    const model = req.agent.model || this.model;
    const messages = buildMessages(req);
    const estUsage = (out: string): ProviderUsage => ({ inputTokens: estimateTokensFromText(promptText(messages)), outputTokens: estimateTokensFromText(out), providerReported: false });
    const started = performance.now();
    let res = await this.call(req, model, messages, this.structured);
    if (this.autoFallback && this.structured === 'json_schema' && res.status === 400 && /response_format|json_schema/i.test(res.text)) {
      this.structured = 'json_object';
      res = await this.call(req, model, messages, 'json_object');
    }
    const latencyMs = Math.round(performance.now() - started);
    if (res.status >= 400) throw this.httpError(res.status, res.text);

    let body: any;
    try { body = JSON.parse(res.text); } catch { throw new ProviderError('malformed_output', 'provider returned a non-JSON HTTP body', true); }
    const choice = body?.choices?.[0];
    const content: unknown = choice?.message?.content;
    const u = body?.usage;
    const usage: ProviderUsage = Number.isFinite(u?.prompt_tokens) && Number.isFinite(u?.completion_tokens)
      ? { inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens, providerReported: true }
      : estUsage(typeof content === 'string' ? content : '');
    if (typeof content !== 'string' || !content.trim()) throw new ProviderError('malformed_output', 'provider returned no message content', true, usage);
    if (choice?.finish_reason === 'length') throw new ProviderError('malformed_output', 'output truncated at max_tokens', true, usage);
    let parsedJson: unknown;
    try { parsedJson = JSON.parse(stripFence(content)); } catch { throw new ProviderError('malformed_output', 'model output is not valid JSON', true, usage); }
    const parsed = AgentActionSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new ProviderError('malformed_output', `model output failed action validation: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`, true, usage);
    }
    return { action: parsed.data, usage, latencyMs, model: typeof body.model === 'string' ? body.model : model, mode: 'live' };
  }

  private async call(req: ProviderRequest, model: string, messages: ReturnType<typeof buildMessages>, fmt: 'json_schema' | 'json_object'): Promise<{ status: number; text: string }> {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, this.timeoutMs);
    const onAbort = () => ctl.abort();
    if (req.signal?.aborted) { clearTimeout(timer); throw new ProviderError('fatal', 'aborted', false); }
    req.signal?.addEventListener('abort', onAbort, { once: true });
    const payload: Record<string, unknown> = {
      model, messages, temperature: 0, [this.maxTokensParam]: req.maxOutputTokens,
      response_format: fmt === 'json_schema'
        ? { type: 'json_schema', json_schema: { name: 'agent_action', strict: false, schema: ACTION_JSON_SCHEMA } }
        : { type: 'json_object' },
    };
    try {
      const r = await this.fetchImpl(`${this.baseURL}/chat/completions`, {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify(payload),
      });
      return { status: r.status, text: await r.text() };
    } catch (e) {
      if (timedOut) throw new ProviderError('timeout', `request timed out after ${this.timeoutMs}ms`, true);
      if (req.signal?.aborted) throw new ProviderError('fatal', 'aborted', false);
      throw new ProviderError('transient', `network error: ${this.scrub(String((e as Error)?.message ?? e))}`, true);
    } finally {
      clearTimeout(timer); req.signal?.removeEventListener('abort', onAbort);
    }
  }

  private httpError(status: number, text: string): ProviderError {
    let detail = text;
    try { const j = JSON.parse(text); detail = j?.error?.message ?? text; } catch { /* keep raw */ }
    const msg = `HTTP ${status}: ${this.scrub(String(detail))}`;
    if (status === 401 || status === 403) return new ProviderError('auth', msg, false);
    if (status === 429) return new ProviderError('rate_limit', msg, true);
    if (status === 408) return new ProviderError('timeout', msg, true);
    if (status >= 500) return new ProviderError('transient', msg, true);
    return new ProviderError('fatal', msg, false);
  }
}

function stripFence(s: string): string {
  const m = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(s);
  return m ? m[1]! : s;
}
