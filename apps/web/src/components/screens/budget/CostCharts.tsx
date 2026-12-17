'use client';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatUsd } from '@nexora/contracts';
import { EmptyState, PanelFrame } from '@/components/ui';
import { formatNumber, usd } from '@/lib/format';
import type { AgentDto, BudgetsResponse } from '@/lib/api-types';

const AXIS = { stroke: '#8E9CAE', fontSize: 11, fontFamily: 'IBM Plex Mono, monospace' } as const;
const tip = { contentStyle: { background: '#151E2B', border: '1px solid #33455C', borderRadius: 3, fontSize: 12 }, labelStyle: { color: '#E8EEF5' }, itemStyle: { color: '#E8EEF5' }, cursor: { fill: 'rgba(94,234,212,0.06)' } } as const;
const fmtTick = (v: number) => formatUsd(v, 4);

export function CostByAgent({ data }: { data: BudgetsResponse }) {
  const rows = data.byAgent.filter((a) => a.settledMicro > 0 || a.reservedMicro > 0).map((a) => ({
    name: a.agentName ?? 'unattributed', simulated: a.simulatedSettledMicro, live: Math.max(0, a.settledMicro - a.simulatedSettledMicro), reserved: a.reservedMicro, calls: a.calls, tokens: a.inputTokens + a.outputTokens,
  })).sort((a, b) => b.simulated + b.live - (a.simulated + a.live));
  return (
    <PanelFrame label="Cost by agent" meta={<span className="font-mono text-[11px]">settled spend, from the ledger</span>}>
      {rows.length === 0 ? <EmptyState compact title="No spend recorded" description="Cost per agent appears once a run settles its first model or tool call." /> : (
        <>
          <div role="img" aria-label={`Cost by agent: ${rows.map((r) => `${r.name} ${usd(r.simulated + r.live)}`).join('; ')}`} style={{ height: Math.max(180, rows.length * 46 + 50) }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} layout="vertical" margin={{ left: 8, right: 16, top: 4, bottom: 0 }}>
                <defs><pattern id="hatch-sim" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#FBBF24" fillOpacity="0.18" /><line x1="0" y1="0" x2="0" y2="5" stroke="#FBBF24" strokeWidth="2" /></pattern></defs>
                <CartesianGrid horizontal={false} stroke="#233041" />
                <XAxis type="number" tickFormatter={fmtTick} {...AXIS} tickLine={false} axisLine={{ stroke: '#233041' }} />
                <YAxis type="category" dataKey="name" width={72} {...AXIS} stroke="#E8EEF5" tickLine={false} axisLine={false} />
                <Tooltip {...tip} formatter={(v, n) => [formatUsd(Number(v), 6), String(n)]} />
                <Legend wrapperStyle={{ fontSize: 11, fontFamily: 'IBM Plex Mono, monospace' }} />
                <Bar dataKey="simulated" name="Simulated (not billed)" stackId="s" fill="url(#hatch-sim)" stroke="#FBBF24" isAnimationActive={false} />
                <Bar dataKey="live" name="Live (billed)" stackId="s" fill="#5EEAD4" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <table className="sr-only"><caption>Cost by agent</caption><thead><tr><th>Agent</th><th>Simulated</th><th>Live</th><th>Calls</th></tr></thead><tbody>{rows.map((r) => <tr key={r.name}><td>{r.name}</td><td>{usd(r.simulated)}</td><td>{usd(r.live)}</td><td>{r.calls}</td></tr>)}</tbody></table>
          <p className="mt-2 font-mono text-[11px] text-muted">{rows.map((r) => `${r.name}: ${formatNumber(r.calls)} calls, ${formatNumber(r.tokens)} tokens`).join(' · ')}</p>
        </>
      )}
    </PanelFrame>
  );
}

export function EstimateVsActual({ data, agents }: { data: BudgetsResponse; agents: AgentDto[] }) {
  const e = data.estimateVsActual;
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const rows = [...e.recent].reverse().map((r, i) => ({ id: r.reservationId, name: `${i + 1}`, purpose: r.purpose, agent: r.agentId ? names.get(r.agentId) ?? 'agent' : 'system', estimated: r.estimatedMicro, actual: r.actualMicro }));
  const under = e.varianceMicro <= 0;
  return (
    <PanelFrame label="Estimated vs actual" meta={<span className="font-mono text-[11px]">{formatNumber(e.settledReservations)} settled reservations</span>}>
      {e.settledReservations === 0 ? <EmptyState compact title="Nothing settled yet" description="Every call reserves a worst-case estimate first, then settles the real cost. The comparison appears after the first settled call." /> : (
        <div className="space-y-4">
          <dl className="grid grid-cols-3 gap-4">
            <div><dt className="mono-label">Reserved estimate</dt><dd className="mt-1.5 font-mono text-sm tabular">{usd(e.estimatedMicro)}</dd></div>
            <div><dt className="mono-label">Actual</dt><dd className="mt-1.5 font-mono text-sm tabular">{usd(e.actualMicro)}</dd></div>
            <div><dt className="mono-label">Actual / estimate</dt><dd className="mt-1.5 font-display text-2xl font-semibold leading-none tabular">{e.actualPercentOfEstimate == null ? '—' : `${e.actualPercentOfEstimate}%`}</dd></div>
          </dl>
          <p className="text-xs leading-relaxed text-muted">{under ? `Actual cost came in ${usd(Math.abs(e.varianceMicro))} under the reserved estimate (bars: the 20 most recent settled reservations, oldest first): estimates are upper bounds, and the unused remainder is released back.` : `Actual cost exceeded the estimate by ${usd(e.varianceMicro)}.`}</p>
          <div role="img" aria-label={`Estimated versus actual cost for the ${rows.length} most recent settled reservations`} style={{ height: 220 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={rows} margin={{ left: 0, right: 8, top: 4, bottom: 0 }} barGap={1}>
                <CartesianGrid vertical={false} stroke="#233041" />
                <XAxis dataKey="name" {...AXIS} tickLine={false} axisLine={{ stroke: '#233041' }} height={22} />
                <YAxis tickFormatter={fmtTick} width={64} {...AXIS} tickLine={false} axisLine={false} />
                <Tooltip {...tip} labelFormatter={(_, p) => { const r = p?.[0]?.payload as (typeof rows)[number] | undefined; return r ? `${r.agent} · ${r.purpose}` : ''; }} formatter={(v, n) => [formatUsd(Number(v), 6), String(n)]} />
                <Legend verticalAlign="top" wrapperStyle={{ fontSize: 11, fontFamily: 'IBM Plex Mono, monospace' }} />
                <Bar dataKey="estimated" name="Estimated (reserved)" fill="#60A5FA" fillOpacity={0.45} stroke="#60A5FA" isAnimationActive={false} />
                <Bar dataKey="actual" name="Actual (settled)" fill="#5EEAD4" isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </PanelFrame>
  );
}
