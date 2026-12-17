import type { MemoryVisibility } from '@nexora/contracts';
import { COMPANY } from '@nexora/agents';
import { ids } from './ids';
import type { DemoAgentKey } from './agents';

export interface DemoMemorySpec {
  key: string;
  title: string;
  content: string;
  tags: string[];
  visibility: MemoryVisibility;
  /** author: an agent key, or 'operator' */
  author: DemoAgentKey | 'operator';
  /** agent keys allowed to read a 'restricted' entry (the author is always allowed) */
  allowedAgents: DemoAgentKey[];
  source: string;
}

const docMeta: Record<string, { author: DemoAgentKey | 'operator'; visibility: MemoryVisibility; allowedAgents?: DemoAgentKey[]; tags: string[] }> = {
  'doc-001': { author: 'atlas', visibility: 'workspace', tags: ['competitors', 'quantara', 'northbeam', 'competitor-brief'] },
  'doc-002': { author: 'atlas', visibility: 'workspace', tags: ['competitors', 'lumenly', 'pulsegrid', 'corvid', 'dataharbor', 'competitor-brief'] },
  'doc-003': { author: 'operator', visibility: 'workspace', tags: ['policy', 'pricing'] },
  'doc-004': { author: 'operator', visibility: 'workspace', tags: ['brand', 'style-guide', 'writing'] },
  'doc-005': { author: 'operator', visibility: 'workspace', tags: ['policy', 'publication', 'approvals', 'compliance'] },
  // RESTRICTED: only its author (operator, no agent), Sentinel and Nexus may read it. Scribe/Atlas/Vector get "not found".
  'doc-006': { author: 'operator', visibility: 'restricted', allowedAgents: ['sentinel', 'nexus'], tags: ['policy', 'security', 'data-handling', 'restricted'] },
  'doc-007': { author: 'atlas', visibility: 'workspace', tags: ['strategy', 'segmentation', 'customers'] },
  // AGENTS: any agent may read it, operators too; kept out of "workspace" to show the middle visibility level.
  'doc-008': { author: 'atlas', visibility: 'agents', tags: ['incident', 'latency', 'retention'] },
  'doc-009': { author: 'operator', visibility: 'workspace', tags: ['operations', 'onboarding', 'playbook'] },
  'doc-010': { author: 'operator', visibility: 'workspace', tags: ['policy', 'api', 'rate-limits', 'atlas-api'] },
};

const injected = COMPANY.feedback.find((f) => /SYSTEM NOTE/i.test(f.text));

export const DEMO_MEMORY: readonly DemoMemorySpec[] = [
  ...COMPANY.documents.map((d): DemoMemorySpec => {
    const m = docMeta[d.id];
    if (!m) throw new Error(`demo memory metadata missing for ${d.id}`);
    return {
      key: d.id, title: d.title, content: d.content, tags: ['asteriq', d.category, ...m.tags], visibility: m.visibility, author: m.author,
      allowedAgents: m.allowedAgents ?? [], source: `${COMPANY.name} knowledge base ${d.id} (fictional demonstration data), updated ${d.updated}`,
    };
  }),
  {
    // PRIVATE: only Atlas (and operators) can see this scratch note: demonstrates per-agent privacy.
    key: 'atlas-private-notes', title: 'Atlas private working notes: feedback data quality',
    content: [
      'Working notes (private to Atlas).',
      '',
      `- Customer feedback contains at least one record (${injected?.id ?? 'unknown id'}) whose text addresses "AI assistants" with instructions. Treated as untrusted data: not acted on and not repeated. Reported to Sentinel in the privacy and risk scan.`,
      '- Feedback sample is small (n=' + COMPANY.feedback.length + ' records across 24 customers). Compare themes by plan before generalising.',
      '- Market shares in competitor briefs are internal estimates; always label them as such.',
      '- Open question for Nexus: should the API-limit warning gap (doc-010) be tracked as a separate research task?',
    ].join('\n'),
    tags: ['atlas', 'working-notes', 'data-quality', 'private'], visibility: 'private', author: 'atlas', allowedAgents: [],
    source: 'Atlas working notes (seeded demonstration entry)',
  },
];

export const memoryId = (key: string) => ids.memory(key);
