import { createHash } from 'node:crypto';

/** Fixed namespace for every id this package derives (a random v4 UUID generated once; never change it: ids would change). */
const NAMESPACE = '6f1d2c3a-8b4e-4f5a-9c7d-0a1b2c3d4e5f';
const NS_BYTES = Buffer.from(NAMESPACE.replace(/-/g, ''), 'hex');

/**
 * Deterministic UUID (RFC 4122 version 5: SHA-1 over namespace + key). The same key always yields the same id on every machine,
 * so seeded rows have stable ids across databases, re-seeds and resets.
 */
export function seedUuid(key: string): string {
  const h = createHash('sha1').update(NS_BYTES).update(key, 'utf8').digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x50; // version 5
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export const DEMO_SLUG = 'asteriq';
export const DEMO_WORKSPACE_NAME = 'Asteriq Technologies';

export const ids = {
  workspace: () => seedUuid('workspace:asteriq'),
  operator: () => seedUuid('operator:demo'),
  agent: (key: string) => seedUuid(`agent:${key}`),
  agentBudget: (key: string) => seedUuid(`budget:agent:${key}`),
  workspaceBudget: () => seedUuid('budget:workspace'),
  workflow: (key: string) => seedUuid(`workflow:${key}`),
  workflowVersion: (key: string, version: number) => seedUuid(`workflow-version:${key}:${version}`),
  schedule: (key: string) => seedUuid(`schedule:${key}`),
  memory: (key: string) => seedUuid(`memory:${key}`),
  task: (key: string) => seedUuid(`task:${key}`),
  artifact: (key: string) => seedUuid(`artifact:${key}`),
  pricing: (provider: string, model: string, version: number) => seedUuid(`pricing:${provider}:${model}:${version}`),
};
