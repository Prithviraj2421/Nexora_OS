import { eq, sql, schema, type Db } from '@nexora/database';
import { getPolicy, updatePolicy, type PolicyPatch } from '@nexora/policy-engine';
import type { SecurityWarning, SettingsPatch, SettingsResponse } from '../../api-types';
import { accessConfig, cookieSecure, isProduction, liveConfigured, sessionTtlSec } from '../env';
import { HttpError } from '../errors';
import { SettingsPatchSchema } from '../schemas';
import { withApi } from '../with-api';
import type { WorkspaceRow } from '../workspace';

function baseUrlHost(): string | null {
  const raw = process.env.OPENAI_BASE_URL?.trim();
  if (!raw) return null;
  try { return new URL(raw).host; } catch { return null; }
}

async function buildSettings(db: Db, ws: WorkspaceRow): Promise<SettingsResponse> {
  const policy = await getPolicy(db, ws.id);
  const pricing = await db.select().from(schema.modelPricing).orderBy(schema.modelPricing.provider, schema.modelPricing.model, schema.modelPricing.version);
  const [live] = await db.select({ at: sql<Date | null>`max(${schema.budgetLedgerEntries.createdAt})` }).from(schema.budgetLedgerEntries)
    .where(sql`${schema.budgetLedgerEntries.simulated} = false and ${schema.budgetLedgerEntries.providerReported} = true and ${schema.budgetLedgerEntries.kind} = 'settle'`);
  const liveAt = live?.at ? new Date(String(live.at)) : null;
  const acc = accessConfig();
  const providerMode = ws.providerMode === 'live' ? 'live' as const : 'simulation' as const;
  const warnings: SecurityWarning[] = [];
  if (acc.isDefault) warnings.push({ id: 'default-token', severity: isProduction() ? 'critical' : 'warning', message: 'The documented development access token is in use. Set NEXORA_ACCESS_TOKEN to a long random value before exposing this server (production refuses to authenticate without it).' });
  else if (acc.token.length < 24) warnings.push({ id: 'short-token', severity: 'warning', message: 'NEXORA_ACCESS_TOKEN is shorter than 24 characters; use a longer random value.' });
  if (!isProduction()) warnings.push({ id: 'dev-mode', severity: 'info', message: 'The server is not running with NODE_ENV=production.' });
  if (!cookieSecure()) warnings.push({ id: 'cookie-not-secure', severity: isProduction() ? 'warning' : 'info', message: 'Session cookies are not marked Secure (fine on http://localhost; terminate TLS in front of the app for any other use).' });
  warnings.push({ id: 'shared-token', severity: 'info', message: 'Access is a single shared operator token: no per-user accounts, roles or per-user audit identity (see docs/SECURITY.md).' });
  if (providerMode === 'live' && !liveAt) warnings.push({ id: 'live-unverified', severity: 'warning', message: 'Live mode is selected but no successful live provider call has been recorded yet; the live provider is untested in this installation.' });
  if (!liveConfigured()) warnings.push({ id: 'live-not-configured', severity: 'info', message: 'No OPENAI_API_KEY is configured: only the deterministic simulation provider can be used.' });
  const notes = [
    'Simulation runs use a deterministic offline provider; their cost is simulated and never billed.',
    'liveVerified is true only when the ledger contains a settled, provider-reported, non-simulated call. Configuring a key does not verify it.',
    'Workers read their own environment: set OPENAI_API_KEY for the worker process too, or live-mode runs fail with PROVIDER_UNAVAILABLE (they never fall back to simulation).',
  ];
  return {
    workspace: { id: ws.id, slug: ws.slug, name: ws.name }, providerMode, liveConfigured: liveConfigured(), liveVerified: Boolean(liveAt), liveVerifiedAt: liveAt ? liveAt.toISOString() : null,
    live: { model: process.env.OPENAI_MODEL?.trim() || null, baseUrlHost: baseUrlHost() },
    policy: { requireApproval: policy.requireApproval, approvalTtlMinutes: policy.approvalTtlMinutes },
    pricing: pricing.map((p) => ({ provider: p.provider, model: p.model, version: p.version, inputPerMTokMicro: p.inputPerMTokMicro, outputPerMTokMicro: p.outputPerMTokMicro, simulated: p.simulated, effectiveFrom: p.effectiveFrom.toISOString(), notes: p.notes })),
    auth: { mode: 'shared-token', defaultTokenInUse: acc.isDefault, sessionTtlMinutes: Math.round(sessionTtlSec() / 60), cookieSecure: cookieSecure() },
    securityWarnings: warnings, notes,
  };
}

/** GET /api/settings — never includes the API key or the access token */
export const getSettings = withApi(async ({ db, workspace }) => buildSettings(db, await workspace()));

/**
 * PATCH /api/settings { providerMode?, workspaceName?, policy? }. Switching to "live" without a configured key => 409 LIVE_NOT_CONFIGURED
 * (never a silent fallback). Policy loosening is allowed (operator decision) and leaves an audit notification.
 */
export const patchSettings = withApi<SettingsPatch>(async ({ db, body, workspace, principal, log }) => {
  const ws = await workspace();
  const actor = principal?.label ?? 'operator';
  const audit: Array<{ level: string; title: string; body: string }> = [];

  if (body.providerMode === 'live' && !liveConfigured()) {
    throw new HttpError(409, 'LIVE_NOT_CONFIGURED', 'live mode requires OPENAI_API_KEY in the server environment; nothing was changed and the platform will not fall back to simulation silently');
  }
  if (body.policy) {
    const before = await getPolicy(db, ws.id);
    const after = await updatePolicy(db, ws.id, body.policy as PolicyPatch);
    const loosened = Object.keys(after.requireApproval).filter((k) => before.requireApproval[k as keyof typeof before.requireApproval] && !after.requireApproval[k as keyof typeof after.requireApproval]);
    audit.push({ level: loosened.length ? 'warn' : 'info', title: 'Approval policy changed', body: `${actor} updated the approval policy${loosened.length ? `; approval is NO LONGER required for: ${loosened.join(', ')}` : ''}.` });
  }
  if (body.providerMode !== undefined && body.providerMode !== ws.providerMode) {
    await db.update(schema.workspaces).set({
      providerMode: body.providerMode,
      settings: sql`jsonb_set(coalesce(${schema.workspaces.settings}, '{}'::jsonb), '{provider}', ${JSON.stringify({ mode: body.providerMode })}::jsonb, true)`,
    }).where(eq(schema.workspaces.id, ws.id));
    audit.push({ level: body.providerMode === 'live' ? 'warn' : 'info', title: `Provider mode set to ${body.providerMode}`, body: `${actor} switched the provider mode from ${ws.providerMode} to ${body.providerMode}. New runs use this mode; running runs keep theirs.` });
  }
  if (body.workspaceName !== undefined && body.workspaceName !== ws.name) {
    await db.update(schema.workspaces).set({ name: body.workspaceName.trim() }).where(eq(schema.workspaces.id, ws.id));
  }
  for (const a of audit) {
    await db.insert(schema.notifications).values({ workspaceId: ws.id, level: a.level, title: a.title, body: a.body, link: '/settings' });
    log.info('settings changed', { title: a.title });
  }
  const [fresh] = await db.select().from(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  return buildSettings(db, fresh!);
}, { body: SettingsPatchSchema });
