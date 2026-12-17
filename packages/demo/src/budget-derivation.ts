import { createHash } from 'node:crypto';
import { TOOL_REGISTRY, executeTool, listToolSpecs } from '@nexora/agents';
import { actualCostMicro, reservationAmountMicro } from '@nexora/budget-engine';
import type { ProviderRequest } from '@nexora/contracts';
import { SIM_MODEL, SIM_PRICING, SimulationProvider } from '@nexora/providers';
import { agentSpec, type DemoAgentKey } from './agents';
import { ids } from './ids';
import { workflowSpec } from './workflows';

/**
 * DERIVATION of the `budget-breach` run cap (BUDGET_BREACH_LIMIT_MICRO).
 *
 * The orchestration engine is written separately, so this module re-creates its documented execution model with the REAL
 * SimulationProvider, the REAL pricing table (SIM_PRICING['sim-1']: 1.00 USD per 1M input tokens, 3.00 USD per 1M output tokens)
 * and the REAL budget-engine cost maths:
 *
 *   for every model call (one per agent iteration):
 *     reservation = ceil(estInputTokens * in / 1e6) + ceil(agent.maxOutputTokens * out / 1e6)   [estInputTokens = provider.estimateInputTokens(req)]
 *     the call is BLOCKED (before any provider call) when  limit - settledSoFar < reservation
 *     otherwise it settles at ACTUAL usage  ceil(in * inTok / 1e6) + ceil(out * outTok / 1e6)  from the provider's reported usage
 *   optionally (variant `chargeToolCost`) each tool call also settles ToolDefinition.costMicro against the run budget.
 *
 * Assumptions that cannot be read from code yet and are therefore covered by a safety margin (see `deriveBudgetBreach`):
 *   - shared-memory retrieval adds prompt tokens (modelled as +/- `promptSkew` on the estimated and actual input tokens),
 *   - tools with database side effects (write_memory, generate_report) are stubbed with their real (small) output shape,
 *   - a tool call with an input the real schema rejects is fed back to the model as an error result.
 * The chosen cap must give the SAME blocked step for every variant/skew, which proves the demo outcome is not a knife-edge.
 */

export interface DerivedCall { stepNode: string; iteration: number; estInputTokens: number; maxOutputTokens: number; reserveMicro: number; actualMicro: number; toolCostMicro: number; inputTokens: number; outputTokens: number }
export interface BreachOutcome { blockedAt: { stepNode: string; iteration: number; needMicro: number; remainingMicro: number } | null; completedNodes: string[]; settledMicro: number }
export interface Variant { chargeToolCost: boolean; promptSkew: number }

const price = SIM_PRICING[SIM_MODEL]!;
const provider = new SimulationProvider();
const CHAIN: Array<{ nodeId: string; agent: DemoAgentKey }> = [
  { nodeId: 'plan', agent: 'nexus' }, { nodeId: 'research', agent: 'atlas' }, { nodeId: 'analyse', agent: 'vector' }, { nodeId: 'write', agent: 'scribe' },
];

const uuidLike = (s: string) => { const h = createHash('sha1').update(s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };

function interpolate(text: string, inputs: Record<string, string>, outputs: Map<string, { text: string; data?: Record<string, unknown> }>): string {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, ref: string) => {
    const p = ref.split('.');
    if (p[0] === 'input') return inputs[p[1] ?? ''] ?? '';
    if (p[0] === 'steps') { const o = outputs.get(p[1] ?? ''); if (!o) return ''; if (p[2] === 'text') return o.text; if (p[2] === 'data') return String((o.data ?? {})[p[3] ?? ''] ?? ''); }
    return '';
  });
}

/** Run the chain once with the real SimulationProvider (no budget limit) and record every model call's reservation and actual cost. */
export async function simulateChainCalls(inputs: Record<string, string> = {}): Promise<DerivedCall[]> {
  const wf = workflowSpec('budget-breach');
  const defaults: Record<string, string> = {};
  for (const n of wf.graph.nodes) if (n.type === 'start') for (const v of n.data.inputVariables) if (v.default !== undefined) defaults[v.name] = v.default;
  const inp = { ...defaults, ...inputs };
  const calls: DerivedCall[] = [];
  const outputs = new Map<string, { text: string; data?: Record<string, unknown> }>();
  let prev: { stepId: string; agentName: string; text: string; data?: Record<string, unknown> } | null = null;

  for (const { nodeId, agent } of CHAIN) {
    const node = wf.graph.nodes.find((n) => n.id === nodeId);
    if (!node || node.type !== 'agent_task') throw new Error(`budget-breach graph is missing agent node ${nodeId}`);
    const spec = agentSpec(agent);
    const tools = listToolSpecs(spec.allowedTools);
    const toolResults: ProviderRequest['toolResults'] = [];
    const objective = interpolate(node.data.instructions, inp, outputs);
    for (let iteration = 1; iteration <= spec.maxIterations; iteration++) {
      const req: ProviderRequest = {
        workspaceId: ids.workspace(), runId: 'derivation-run', stepId: nodeId, attempt: 1, iteration,
        agent: { id: ids.agent(agent), name: spec.name, role: spec.role, instructions: spec.systemInstructions, model: SIM_MODEL, maxOutputTokens: spec.maxOutputTokens },
        objective, upstream: prev ? [prev] : [], memory: [], toolResults: [...toolResults], tools, maxOutputTokens: spec.maxOutputTokens,
      };
      const estIn = provider.estimateInputTokens(req);
      const res = await provider.generate(req);
      const reserveMicro = reservationAmountMicro(estIn, spec.maxOutputTokens, price);
      const actualMicro = actualCostMicro(res.usage.inputTokens, res.usage.outputTokens, price);
      let toolCostMicro = 0;
      if (res.action.kind === 'final') {
        calls.push({ stepNode: nodeId, iteration, estInputTokens: estIn, maxOutputTokens: spec.maxOutputTokens, reserveMicro, actualMicro, toolCostMicro, inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens });
        const out = { text: res.action.output.text, data: res.action.output.data };
        outputs.set(nodeId, out); prev = { stepId: nodeId, agentName: spec.name, ...out };
        break;
      }
      const { tool, input } = res.action;
      const def = TOOL_REGISTRY.get(tool);
      toolCostMicro = def?.costMicro ?? 0;
      let output: unknown;
      if (tool === 'write_memory') output = { memoryId: uuidLike(`m:${nodeId}:${iteration}`), version: 1, created: true, duplicateOf: null };
      else if (tool === 'generate_report') output = { artifactId: uuidLike(`a:${nodeId}:${iteration}`), kind: 'report', title: String((input as { title?: unknown }).title ?? 'report'), simulated: true };
      else {
        const r = await executeTool(null as never, { tool, input, ctx: { workspaceId: ids.workspace(), runId: null, stepId: null, taskId: null, agentId: ids.agent(agent), simulated: true } });
        output = r.ok ? r.output : { error: r.error };
      }
      toolResults.push({ tool, input, output });
      calls.push({ stepNode: nodeId, iteration, estInputTokens: estIn, maxOutputTokens: spec.maxOutputTokens, reserveMicro, actualMicro, toolCostMicro, inputTokens: res.usage.inputTokens, outputTokens: res.usage.outputTokens });
    }
  }
  return calls;
}

/** Apply the firewall rules to a recorded call sequence for a given cap and variant. Pure integer arithmetic. */
export function evaluateCap(calls: readonly DerivedCall[], limitMicro: number, v: Variant): BreachOutcome {
  const skew = (n: number) => Math.max(0, Math.round(n * (1 + v.promptSkew)));
  let settled = 0; const completed: string[] = [];
  const lastIterationOf = new Map<string, number>();
  for (const c of calls) lastIterationOf.set(c.stepNode, c.iteration);
  for (const c of calls) {
    const need = reservationAmountMicro(skew(c.estInputTokens), c.maxOutputTokens, price);
    const remaining = limitMicro - settled;
    if (remaining < need) return { blockedAt: { stepNode: c.stepNode, iteration: c.iteration, needMicro: need, remainingMicro: remaining }, completedNodes: completed, settledMicro: settled };
    settled += actualCostMicro(skew(c.inputTokens), c.outputTokens, price) + (v.chargeToolCost ? c.toolCostMicro : 0);
    if (lastIterationOf.get(c.stepNode) === c.iteration) completed.push(c.stepNode);
  }
  return { blockedAt: null, completedNodes: completed, settledMicro: settled };
}

export const BREACH_VARIANTS: readonly Variant[] = [
  { chargeToolCost: false, promptSkew: 0 }, { chargeToolCost: true, promptSkew: 0 },
  { chargeToolCost: false, promptSkew: 0.25 }, { chargeToolCost: true, promptSkew: 0.25 },
  { chargeToolCost: false, promptSkew: -0.25 }, { chargeToolCost: true, promptSkew: -0.25 },
];

export interface BreachDerivation {
  calls: DerivedCall[];
  /** total cost of the whole chain if nothing blocked (no skew, no tool charges) */
  unconstrainedSettledMicro: number;
  /** step node that must be the blocked one */
  targetBlockedNode: string;
  /** inclusive window of caps for which EVERY variant blocks `targetBlockedNode` (and completes the steps before it) */
  windowMicro: { min: number; max: number } | null;
  /** midpoint of the window, rounded to a multiple of 500 µUSD */
  recommendedMicro: number | null;
}

/** Scan caps in 100 µUSD steps and return the window where every variant blocks exactly `targetBlockedNode`. */
export async function deriveBudgetBreach(targetBlockedNode = 'analyse'): Promise<BreachDerivation> {
  const calls = await simulateChainCalls();
  const total = evaluateCap(calls, Number.MAX_SAFE_INTEGER, { chargeToolCost: false, promptSkew: 0 }).settledMicro;
  const order = CHAIN.map((c) => c.nodeId);
  const expectedDone = order.slice(0, order.indexOf(targetBlockedNode));
  let min: number | null = null; let max: number | null = null;
  for (let L = 100; L <= total + 5_000; L += 100) {
    const ok = BREACH_VARIANTS.every((v) => {
      const o = evaluateCap(calls, L, v);
      return o.blockedAt?.stepNode === targetBlockedNode && expectedDone.every((n) => o.completedNodes.includes(n)) && !o.completedNodes.includes(targetBlockedNode);
    });
    if (ok) { if (min === null) min = L; max = L; }
  }
  const windowMicro = min !== null && max !== null ? { min, max } : null;
  const recommendedMicro = windowMicro ? Math.round((windowMicro.min + windowMicro.max) / 2 / 500) * 500 : null;
  return { calls, unconstrainedSettledMicro: total, targetBlockedNode, windowMicro, recommendedMicro };
}
