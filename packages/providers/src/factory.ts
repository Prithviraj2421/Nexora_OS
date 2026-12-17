import type { LLMProvider } from '@nexora/contracts';
import { SimulationProvider } from './simulation';
import { OpenAICompatibleProvider, type OpenAICompatibleConfig } from './openai';

export type ProviderKind = 'simulation' | 'openai';

export function createProvider(kind: 'simulation', cfg?: undefined): SimulationProvider;
export function createProvider(kind: 'openai', cfg: OpenAICompatibleConfig): OpenAICompatibleProvider;
export function createProvider(kind: ProviderKind, cfg?: OpenAICompatibleConfig): LLMProvider;
export function createProvider(kind: ProviderKind, cfg?: OpenAICompatibleConfig): LLMProvider {
  if (kind === 'simulation') return new SimulationProvider();
  if (kind === 'openai') {
    if (!cfg?.apiKey) throw new Error('createProvider("openai") requires cfg.apiKey');
    return new OpenAICompatibleProvider(cfg);
  }
  throw new Error(`unknown provider kind: ${String(kind)}`);
}

/**
 * The ONLY place environment variables are read: NEXORA_PROVIDER (simulation|openai, default simulation),
 * OPENAI_API_KEY, OPENAI_BASE_URL, OPENAI_MODEL. Selecting 'openai' without a key throws (no silent fallback to simulation).
 */
export function providerFromEnv(env: Record<string, string | undefined> = process.env): LLMProvider {
  const kind = (env.NEXORA_PROVIDER ?? 'simulation').trim().toLowerCase();
  if (kind === 'simulation' || kind === '') return new SimulationProvider();
  if (kind === 'openai') {
    const apiKey = env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('NEXORA_PROVIDER=openai requires OPENAI_API_KEY');
    return createProvider('openai', { apiKey, baseURL: env.OPENAI_BASE_URL || undefined, model: env.OPENAI_MODEL || undefined });
  }
  throw new Error(`NEXORA_PROVIDER must be "simulation" or "openai", got "${kind}"`);
}
