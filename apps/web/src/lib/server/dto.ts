import type { ExecutionEvent, RunStatus, StepStatus } from '@nexora/contracts';
import { sanitizePayload } from './sanitize';
import type { DbExecutionEvent, schema } from '@nexora/database';
import type { ArtifactDto, ArtifactSummaryDto, HandoffDto, IncidentDto, LedgerEntryDto, RunDto, RunStepDto, ToolCallDto } from '../api-types';
import { iso } from './http';

type Row<T extends keyof typeof schema> = (typeof schema)[T] extends { $inferSelect: infer R } ? R : never;

export const toIncident = (i: Row<'budgetIncidents'>): IncidentDto => ({
  id: i.id, kind: i.kind, budgetId: i.budgetId, runId: i.runId, stepId: i.stepId, agentId: i.agentId, requestedMicro: i.requestedMicro, remainingMicro: i.remainingMicro,
  message: i.message, acknowledged: i.acknowledged, createdAt: i.createdAt.toISOString(),
});

/** Event rows are sanitised on the way OUT as well (defence in depth: appendEvent already redacts on the way in). */
export const toEvent = (e: DbExecutionEvent): ExecutionEvent => ({
  id: e.id, globalSeq: e.globalSeq, workspaceId: e.workspaceId, runId: e.runId, seq: e.seq, type: e.type as ExecutionEvent['type'], agentId: e.agentId, taskId: e.taskId,
  stepId: e.stepId, ts: e.ts.toISOString(), simulated: e.simulated, payload: sanitizePayload(e.payload),
});

export const toRun = (r: Row<'workflowRuns'>): RunDto => ({
  id: r.id, workflowId: r.workflowId, versionId: r.versionId, name: r.name, status: r.status as RunStatus, inputs: r.inputs, simulated: r.simulated, providerName: r.providerName,
  simulationOptions: sanitizePayload(r.simulationOptions), trigger: r.trigger, scheduleId: r.scheduleId, pauseReason: r.pauseReason, error: r.error, output: sanitizePayload(r.output ?? null),
  startedAt: iso(r.startedAt), finishedAt: iso(r.finishedAt), createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

export const toStep = (s: Row<'runSteps'>): RunStepDto => ({
  id: s.id, nodeId: s.nodeId, nodeType: s.nodeType, label: s.label, agentId: s.agentId, taskId: s.taskId, status: s.status as StepStatus, attempt: s.attempt, iteration: s.iteration,
  inputTokens: s.inputTokens, outputTokens: s.outputTokens, costMicro: s.costMicro, error: s.error, input: sanitizePayload(s.input ?? null), output: sanitizePayload(s.output ?? null),
  routingDecision: s.routingDecision ?? null, nextAttemptAt: iso(s.nextAttemptAt), startedAt: iso(s.startedAt), finishedAt: iso(s.finishedAt),
});

export const toToolCall = (t: Row<'toolCalls'>): ToolCallDto => ({
  id: t.id, stepId: t.stepId, agentId: t.agentId, toolName: t.toolName, input: sanitizePayload(t.input), output: sanitizePayload(t.output ?? null), status: t.status, decision: t.decision,
  decisionReasons: t.decisionReasons, approvalId: t.approvalId, actionHash: t.actionHash, costMicro: t.costMicro, durationMs: t.durationMs, error: t.error,
  createdAt: t.createdAt.toISOString(), completedAt: iso(t.completedAt),
});

export const toHandoff = (h: Row<'handoffs'>): HandoffDto => ({
  id: h.id, fromStepId: h.fromStepId, toStepId: h.toStepId, fromAgentId: h.fromAgentId, toAgentId: h.toAgentId, status: h.status, payload: sanitizePayload(h.payload),
  createdAt: h.createdAt.toISOString(), acceptedAt: iso(h.acceptedAt),
});

const artifactBase = (a: Row<'outputArtifacts'>) => ({
  id: a.id, runId: a.runId, stepId: a.stepId, taskId: a.taskId, agentId: a.agentId, kind: a.kind, title: a.title, mimeType: a.mimeType,
  simulated: a.simulated, metadata: sanitizePayload(a.metadata), createdAt: a.createdAt.toISOString(),
});
export const toArtifactSummary = (a: Row<'outputArtifacts'>): ArtifactSummaryDto => ({ ...artifactBase(a), contentPreview: a.content.slice(0, 400), contentLength: a.content.length });
export const toArtifact = (a: Row<'outputArtifacts'>): ArtifactDto => ({ ...artifactBase(a), content: a.content, contentLength: a.content.length });

export const toLedger = (l: Row<'budgetLedgerEntries'>): LedgerEntryDto => ({
  id: l.id, budgetId: l.budgetId, reservationId: l.reservationId, runId: l.runId, stepId: l.stepId, agentId: l.agentId, kind: l.kind,
  deltaReservedMicro: l.deltaReservedMicro, deltaSettledMicro: l.deltaSettledMicro, deltaLimitMicro: l.deltaLimitMicro, inputTokens: l.inputTokens, outputTokens: l.outputTokens,
  estimatedMicro: l.estimatedMicro, simulated: l.simulated, providerReported: l.providerReported, memo: l.memo, createdAt: l.createdAt.toISOString(),
});
