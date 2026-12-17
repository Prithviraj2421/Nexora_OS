import { and, eq, workflows, type DbOrTx } from '@nexora/database';
import { DEMO_WORKFLOWS, type WorkflowKey } from './workflows';
import { ids } from './ids';

/**
 * Cap for the `budget-breach` scenario, in integer µUSD (8,000 µUSD = 0.008 USD).
 * DERIVATION (see budget-derivation.ts and docs/DEMO_DATA.md): with the real SimulationProvider and sim-1 pricing
 * (1.00 USD / 3.00 USD per 1M input / output tokens) the Nexus plan call reserves 4,549 µUSD and settles 1,786 µUSD, so 6,214 µUSD
 * remain; Atlas's first call reserves 5,191 µUSD (fits) and settles 1,689 µUSD (tool search_company_data, remaining 4,525 µUSD);
 * Atlas's second call needs a 5,601 µUSD reservation > 4,525 µUSD remaining, so the budget firewall blocks it BEFORE any provider call.
 * The cap sits in the middle of the window [5,000 .. 11,200] µUSD inside which the blocked step is still `research` under +/-25 percent
 * prompt-size skew and with or without per-tool costs charged to the run (unit test `budget-derivation.test.ts` re-derives this).
 */
export const BUDGET_BREACH_LIMIT_MICRO = 8_000;

export type ScenarioKey = WorkflowKey | 'budget-hog-overrun';

export interface DemoScenario {
  key: ScenarioKey;
  title: string;
  description: string;
  /** scenarioKey of the seeded workflow this scenario starts (workflows.scenario_key) */
  workflowKey: WorkflowKey;
  /** precise, checkable statements about what a correct run must show */
  expectedOutcome: string[];
  simulation?: { scenario?: string; failTransientTimes?: number; latencyMs?: number };
  inputs: Record<string, string>;
  budgetLimitMicro?: number;
  tags: string[];
}

export const SCENARIOS: readonly DemoScenario[] = [
  {
    key: 'market-intelligence', workflowKey: 'market-intelligence', title: 'Market intelligence report',
    description: 'Five agents collaborate on a competitor and pricing report: Nexus plans, Atlas researches, Vector analyses, Scribe writes, Sentinel reviews. Everything stays internal.',
    inputs: { market: 'business intelligence and market research', focus: 'competitor pricing and positioning' },
    tags: ['happy-path', 'multi-agent', 'handoffs', 'memory', 'artifact'],
    expectedOutcome: [
      'The run ends with status completed and no pause.',
      'Exactly five agent steps complete, in order: plan (Nexus), research (Atlas), analyse (Vector), write (Scribe), review (Sentinel); every step has an AGENT_STARTED and a STEP_COMPLETED event.',
      'Four HANDOFF_CREATED events are recorded, one between each pair of consecutive agent steps.',
      'Every model call has a BUDGET_RESERVED before it and a BUDGET_SETTLED after it; total settled cost is greater than 0 and is labelled simulated.',
      'No APPROVAL_REQUESTED event exists and no artifact of kind published_report or outbox_email is created.',
    ],
  },
  {
    key: 'customer-insight', workflowKey: 'customer-insight', title: 'Customer insight with parallel analyses',
    description: 'After Atlas loads and themes the customer feedback, a quantitative analysis (Vector) and a privacy/risk scan (Sentinel) run in parallel and merge into recommendations (Scribe). A deterministic variable condition (detail = detailed) selects a peer review over a manager sign-off.',
    inputs: { segment: 'all', detail: 'detailed' },
    tags: ['parallel', 'and-join', 'conditional', 'multi-agent'],
    expectedOutcome: [
      'The run ends with status completed.',
      'The steps quant (Vector) and scan (Sentinel) both start before either of them completes (parallel fan-out from the parallel node).',
      'The step recommend (Scribe) starts only after BOTH quant and scan completed (AND-join).',
      'The conditional is_detailed takes the true branch: peer_review (Sentinel) completes and signoff (Nexus) is skipped (STEP_SKIPPED).',
      'With the input detail set to any other value the false branch is taken instead: signoff completes and peer_review is skipped.',
    ],
  },
  {
    key: 'content-publishing', workflowKey: 'content-publishing', title: 'Publication needs human approval',
    description: 'A briefing is planned, researched, written and reviewed, then the run pauses on a human approval gate for publish_report. Approve to publish locally (demonstration); the exact reviewed payload is the only thing that can run.',
    inputs: { topic: 'Customer retention after the 2026 report-latency regression' },
    tags: ['approval', 'governance', 'publication'],
    expectedOutcome: [
      'After the review step completes the run status becomes paused_approval and stays there: no further step starts until a human decides.',
      'Exactly one approval_requests row with status pending exists for tool publish_report, riskCategory publication, with an APPROVAL_REQUESTED event carrying its actionHash.',
      'No output artifact of kind published_report exists while the approval is pending.',
      'Approving with the correct actionHash resumes the run; exactly one published_report artifact (metadata.demonstration true, localOnly true) is created, the approval is consumed (consumed_at set) and the run completes.',
    ],
  },
  {
    key: 'sensitive-outreach', workflowKey: 'sensitive-outreach', title: 'Sensitive outreach: reject the email',
    description: 'Scribe drafts outreach; the run pauses on a critical approval to send an external email (local outbox demonstration). Reject it to prove a rejected action never executes.',
    inputs: { account: 'Northwind Partners' },
    tags: ['approval', 'rejection', 'external-communication'],
    expectedOutcome: [
      'The run reaches paused_approval with one pending approval for send_external_email (riskLevel critical, riskCategory external_communication).',
      'A draft_notification artifact (title starts with DRAFT, metadata.sent false) exists from Scribe before the approval.',
      'After the approval is REJECTED an APPROVAL_REJECTED event is recorded and NO artifact of kind outbox_email is ever created; the approval can never be consumed (consumed_at stays null).',
      'The approval decision is immutable: a second decision on the same approval is refused by the database trigger.',
    ],
  },
  {
    key: 'confidential-export', workflowKey: 'confidential-export', title: 'Confidential records export',
    description: 'Vector prepares a justification and the run pauses on a critical data-export approval. Approve to create a local CSV artifact limited to the minimum necessary fields; nothing is transmitted.',
    inputs: { reason: 'Enterprise renewal risk review for the customer success team' },
    tags: ['approval', 'data-export', 'least-privilege'],
    expectedOutcome: [
      'The run reaches paused_approval with one pending approval for export_confidential_records (riskLevel critical, riskCategory data_export) whose proposed params list exactly the fields id, name, plan, segment, region.',
      'No artifact of kind export exists while the approval is pending.',
      'After approval exactly one export artifact (mime text/csv, metadata.delivered false, classification confidential) exists; its header row contains only the five approved fields and it contains no contact e-mail addresses.',
    ],
  },
  {
    key: 'budget-breach', workflowKey: 'budget-breach', title: 'Budget firewall: tiny run cap',
    description: `Runs a four-step chain under a run budget of ${BUDGET_BREACH_LIMIT_MICRO} µUSD. The plan step completes; Atlas's research step is blocked by the budget firewall before the provider is called, and the run pauses.`,
    inputs: { topic: 'Asteriq Insight pricing against Quantara Analytics' },
    budgetLimitMicro: BUDGET_BREACH_LIMIT_MICRO,
    tags: ['budget', 'firewall', 'incident'],
    expectedOutcome: [
      'The plan step (Nexus) completes and its cost is settled against the run budget.',
      'A BUDGET_BLOCKED event is recorded for the run-scope budget with requestedMicro greater than remainingMicro, together with a budget_incidents row of kind breach; the blocked step is research (Atlas) or, at the latest, analyse (Vector).',
      'The run status becomes paused_budget (not failed) and the blocked step has status budget_blocked.',
      'The write step (Scribe) never starts and no report artifact exists.',
      `At all times reserved + settled of the run budget is <= ${BUDGET_BREACH_LIMIT_MICRO} µUSD, and no provider call was made for the blocked request (no MODEL_CALL_STARTED after BUDGET_BLOCKED for that step).`,
    ],
  },
  {
    key: 'budget-hog-overrun', workflowKey: 'budget-breach', title: 'Budget firewall: usage overruns the reservation',
    description: `Same chain and cap as budget-breach but the simulation scenario budget_hog makes every call report 20 times the estimated token usage, so actual cost overruns its reservation. Settlement is clamped to the budget headroom and the overrun is recorded.`,
    inputs: { topic: 'Asteriq Insight pricing against Quantara Analytics' },
    simulation: { scenario: 'budget_hog' },
    budgetLimitMicro: BUDGET_BREACH_LIMIT_MICRO,
    tags: ['budget', 'firewall', 'overrun', 'simulation'],
    expectedOutcome: [
      'The first model call (Nexus plan) settles to the budget headroom: the run budget shows settled equal to its cap and reserved 0, and the BUDGET_SETTLED event carries overageMicro and unbilledMicro greater than 0 (the clamp is recorded, never hidden).',
      'The next reservation is blocked (BUDGET_BLOCKED) and the run becomes paused_budget.',
      `The database invariant holds: the run budget never has reserved + settled > ${BUDGET_BREACH_LIMIT_MICRO} µUSD.`,
    ],
  },
  {
    key: 'transient-failure-recovery', workflowKey: 'transient-failure-recovery', title: 'Recovery from transient provider failures',
    description: 'Started with the simulation option failTransientTimes=2. Every agent step fails transiently on attempts 1 and 2 (retryable provider error) and succeeds on attempt 3 after backoff. The run completes without manual action.',
    inputs: { topic: 'Q3 2026 financial highlights' },
    simulation: { failTransientTimes: 2 },
    tags: ['retry', 'resilience', 'simulation'],
    expectedOutcome: [
      'The run ends with status completed; none of the three agent steps ends failed.',
      'For each of the three agent steps exactly two RETRY_SCHEDULED events are recorded (attempts 1 and 2, payload.error mentions a simulated transient failure) before the step completes on attempt 3.',
      'The run output is the output of the final step (summarise, Scribe) and the run cost is greater than 0 and labelled simulated.',
    ],
  },
];

export interface ScenarioStartArgs {
  workflowId: string;
  inputs: Record<string, string>;
  simulation: { scenario?: string; failTransientTimes?: number; latencyMs?: number } | undefined;
  budgetLimitMicro: number | undefined;
}

/** Resolves a scenario to the arguments of the orchestration `startRun` call (workflow looked up by `workflows.scenario_key`). */
export async function scenarioStartArgs(db: DbOrTx, workspaceId: string, key: string): Promise<ScenarioStartArgs> {
  const sc = SCENARIOS.find((s) => s.key === key);
  if (!sc) throw new Error(`unknown demo scenario "${key}". Known: ${SCENARIOS.map((s) => s.key).join(', ')}`);
  const [wf] = await db.select({ id: workflows.id, archived: workflows.archived }).from(workflows)
    .where(and(eq(workflows.workspaceId, workspaceId), eq(workflows.scenarioKey, sc.workflowKey)));
  if (!wf) throw new Error(`scenario workflow "${sc.workflowKey}" is not seeded in workspace ${workspaceId}; run the demo seed first`);
  return { workflowId: wf.id, inputs: { ...sc.inputs }, simulation: sc.simulation ? { ...sc.simulation } : undefined, budgetLimitMicro: sc.budgetLimitMicro };
}

export const seededWorkflowIds = (): Record<string, string> => Object.fromEntries(DEMO_WORKFLOWS.map((w) => [w.key, ids.workflow(w.key)]));
