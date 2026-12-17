import { eq, desc, sql, inArray, schema, type DbOrTx } from '@nexora/database';
import { percentUsed } from './cost';

export interface BudgetLine {
  id: string; scope: string; scopeId: string | null; name: string; limitMicro: number; reservedMicro: number; settledMicro: number;
  remainingMicro: number; percentUsed: number; warnPercent: number; warned: boolean;
}
export interface AgentCostLine { agentId: string | null; agentName: string | null; settledMicro: number; simulatedSettledMicro: number; reservedMicro: number; inputTokens: number; outputTokens: number; calls: number }
export interface EstimateVsActual {
  settledReservations: number; estimatedMicro: number; actualMicro: number; varianceMicro: number;
  /** actual / estimated in percent (integer, floor); null when nothing was estimated yet */
  actualPercentOfEstimate: number | null;
  recent: Array<{ reservationId: string; agentId: string | null; runId: string | null; purpose: string; estimatedMicro: number; actualMicro: number; closedAt: string | null }>;
}
export interface BudgetSummary {
  budgets: BudgetLine[];
  byAgent: AgentCostLine[];
  estimateVsActual: EstimateVsActual;
  /** settled spend split by simulated flag (from the ledger), de-duplicated per reservation */
  spend: { simulatedMicro: number; liveMicro: number };
  incidents: Array<{ id: string; kind: string; budgetId: string | null; runId: string | null; agentId: string | null; requestedMicro: number | null; remainingMicro: number | null; message: string; acknowledged: boolean; createdAt: string }>;
}

const num = (v: unknown) => Number(v ?? 0);
// each reservation writes one ledger row per budget; counting only the row of its lowest budget id counts every reservation once
const DEDUP = (kind: string) => sql.raw(`l.kind = '${kind}' and l.reservation_id is not null and l.budget_id::text = (select min(x.budget_id::text) from budget_ledger_entries x where x.reservation_id = l.reservation_id and x.kind = '${kind}')`);

export async function summarize(db: DbOrTx, workspaceId: string): Promise<BudgetSummary> {
  const bs = await db.select().from(schema.budgets).where(eq(schema.budgets.workspaceId, workspaceId)).orderBy(schema.budgets.scope, schema.budgets.name);
  const budgets: BudgetLine[] = bs.map((b) => ({
    id: b.id, scope: b.scope, scopeId: b.scopeId, name: b.name, limitMicro: b.limitMicro, reservedMicro: b.reservedMicro, settledMicro: b.settledMicro,
    remainingMicro: b.limitMicro - b.reservedMicro - b.settledMicro, percentUsed: percentUsed(b.reservedMicro + b.settledMicro, b.limitMicro),
    warnPercent: b.warnPercent, warned: b.warned,
  }));

  const settled = await db.execute(sql`
    select l.agent_id, max(a.name) as agent_name,
      coalesce(sum(l.delta_settled_micro), 0)::bigint as settled,
      coalesce(sum(l.delta_settled_micro) filter (where l.simulated), 0)::bigint as sim_settled,
      coalesce(sum(l.input_tokens), 0)::bigint as in_tok, coalesce(sum(l.output_tokens), 0)::bigint as out_tok, count(*)::bigint as calls
    from budget_ledger_entries l left join agents a on a.id = l.agent_id
    where l.workspace_id = ${workspaceId} and ${DEDUP('settle')}
    group by l.agent_id`);
  const active = await db.execute(sql`
    select r.agent_id, coalesce(sum(r.amount_micro), 0)::bigint as reserved
    from budget_reservations r
    where r.status = 'active' and exists (select 1 from budget_ledger_entries l where l.reservation_id = r.id and l.workspace_id = ${workspaceId} and l.kind = 'reserve')
    group by r.agent_id`);
  const map = new Map<string | null, AgentCostLine>();
  for (const x of settled.rows as Array<Record<string, unknown>>) {
    const id = (x.agent_id as string | null) ?? null;
    map.set(id, { agentId: id, agentName: (x.agent_name as string | null) ?? null, settledMicro: num(x.settled), simulatedSettledMicro: num(x.sim_settled), reservedMicro: 0, inputTokens: num(x.in_tok), outputTokens: num(x.out_tok), calls: num(x.calls) });
  }
  for (const x of active.rows as Array<Record<string, unknown>>) {
    const id = (x.agent_id as string | null) ?? null;
    const cur = map.get(id) ?? { agentId: id, agentName: null, settledMicro: 0, simulatedSettledMicro: 0, reservedMicro: 0, inputTokens: 0, outputTokens: 0, calls: 0 };
    cur.reservedMicro = num(x.reserved); map.set(id, cur);
  }
  const missing = [...map.values()].filter((a) => a.agentId && !a.agentName).map((a) => a.agentId!);
  if (missing.length) {
    const names = await db.select({ id: schema.agents.id, name: schema.agents.name }).from(schema.agents).where(inArray(schema.agents.id, missing));
    for (const n of names) { const a = map.get(n.id); if (a) a.agentName = n.name; }
  }
  const byAgent = [...map.values()].sort((a, b) => b.settledMicro - a.settledMicro);

  const ev = await db.execute(sql`
    select r.id, r.agent_id, r.run_id, r.purpose, r.amount_micro, r.settled_micro, r.closed_at
    from budget_reservations r
    where r.status = 'settled' and exists (select 1 from budget_ledger_entries l where l.reservation_id = r.id and l.workspace_id = ${workspaceId} and l.kind = 'reserve')
    order by r.closed_at desc nulls last, r.id`);
  const evRows = ev.rows as Array<Record<string, unknown>>;
  const estimatedMicro = evRows.reduce((s, x) => s + num(x.amount_micro), 0);
  const actualMicro = evRows.reduce((s, x) => s + num(x.settled_micro), 0);
  const estimateVsActual: EstimateVsActual = {
    settledReservations: evRows.length, estimatedMicro, actualMicro, varianceMicro: actualMicro - estimatedMicro,
    actualPercentOfEstimate: estimatedMicro > 0 ? Math.floor((actualMicro * 100) / estimatedMicro) : null,
    recent: evRows.slice(0, 20).map((x) => ({ reservationId: x.id as string, agentId: (x.agent_id as string | null) ?? null, runId: (x.run_id as string | null) ?? null, purpose: x.purpose as string,
      estimatedMicro: num(x.amount_micro), actualMicro: num(x.settled_micro), closedAt: x.closed_at ? new Date(x.closed_at as string).toISOString() : null })),
  };

  const spendRows = await db.execute(sql`
    select l.simulated, coalesce(sum(l.delta_settled_micro), 0)::bigint as s from budget_ledger_entries l
    where l.workspace_id = ${workspaceId} and ${DEDUP('settle')} group by l.simulated`);
  const spend = { simulatedMicro: 0, liveMicro: 0 };
  for (const x of spendRows.rows as Array<Record<string, unknown>>) { if (x.simulated) spend.simulatedMicro = num(x.s); else spend.liveMicro = num(x.s); }

  const inc = await db.select().from(schema.budgetIncidents).where(eq(schema.budgetIncidents.workspaceId, workspaceId))
    .orderBy(desc(schema.budgetIncidents.createdAt), desc(schema.budgetIncidents.id)).limit(20);
  return {
    budgets, byAgent, estimateVsActual, spend,
    incidents: inc.map((i) => ({ id: i.id, kind: i.kind, budgetId: i.budgetId, runId: i.runId, agentId: i.agentId, requestedMicro: i.requestedMicro, remainingMicro: i.remainingMicro,
      message: i.message, acknowledged: i.acknowledged, createdAt: i.createdAt.toISOString() })),
  };
}
