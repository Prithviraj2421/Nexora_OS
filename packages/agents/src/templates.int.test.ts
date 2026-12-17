import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDb, type TestDb } from '../../../tests/helpers/testdb';
import { workspaces, toolDefinitions, workflows, workflowVersions, agents, budgets, agentToolPermissions, eq, and } from '@nexora/database';
import { TOOL_NAMES, WorkflowGraphSchema, validateGraph } from '@nexora/contracts';
import { TEAM_TEMPLATES, installTemplate } from './templates';
import { setAgentStatus, AgentServiceError } from './agent-service';

let t: TestDb; let ws: string;
beforeAll(async () => {
  t = await createTestDb();
  ws = (await t.db.insert(workspaces).values({ slug: 'tpl', name: 'T' }).returning())[0]!.id;
  await t.db.insert(toolDefinitions).values(TOOL_NAMES.map((name) => ({ name, description: name, permission: `tool:${name}`, risk: 'low', riskCategory: 'none', sideEffect: 'none', timeoutMs: 1000 })));
});
afterAll(async () => { await t?.cleanup(); });

describe('installTemplate', () => {
  for (const key of Object.keys(TEAM_TEMPLATES)) {
    it(`${key}: creates real agents (caps, tools, budgets) and valid v1 workflows, then is idempotent`, async () => {
      const tpl = TEAM_TEMPLATES[key]!;
      const r1 = await installTemplate(t.db, ws, key);
      expect(r1.created).toBe(true);
      expect(r1.agents).toHaveLength(tpl.agents.length); expect(r1.workflows).toHaveLength(tpl.workflows.length);

      for (const def of tpl.agents) {
        const inst = r1.agents.find((a) => a.key === def.key)!;
        const tools = (await t.db.select().from(agentToolPermissions).where(eq(agentToolPermissions.agentId, inst.id))).map((x) => x.toolName).sort();
        expect(tools).toEqual([...def.allowedTools].sort());
        const [b] = await t.db.select().from(budgets).where(and(eq(budgets.scope, 'agent'), eq(budgets.scopeId, inst.id)));
        expect(b!.limitMicro).toBe(def.budgetLimitMicro);
      }

      const agentRows = await t.db.select().from(agents).where(eq(agents.workspaceId, ws));
      const amap = new Map(agentRows.map((a) => [a.id, { status: a.status as 'active', name: a.name }]));
      for (const w of r1.workflows) {
        const vers = await t.db.select().from(workflowVersions).where(eq(workflowVersions.workflowId, w.id));
        expect(vers).toHaveLength(1); expect(vers[0]!.version).toBe(1); expect(vers[0]!.id).toBe(w.versionId);
        const g = WorkflowGraphSchema.parse(vers[0]!.graph);
        expect(validateGraph(g, { agents: amap, knownTools: new Set(TOOL_NAMES) }).filter((i) => i.severity === 'error')).toEqual([]);
        // every agent reference resolves to a REAL agent of this template (no symbolic keys leaked)
        const real = new Set(r1.agents.map((a) => a.id));
        for (const n of g.nodes) if (n.type === 'agent_task') expect(real.has(n.data.agentId!)).toBe(true);
      }

      const before = { a: (await t.db.select().from(agents).where(eq(agents.workspaceId, ws))).length, w: (await t.db.select().from(workflows).where(eq(workflows.workspaceId, ws))).length };
      const r2 = await installTemplate(t.db, ws, key);
      expect(r2.created).toBe(false);
      expect(r2.agents.map((a) => a.id).sort()).toEqual(r1.agents.map((a) => a.id).sort());
      expect(r2.workflows.map((w) => w.id).sort()).toEqual(r1.workflows.map((w) => w.id).sort());
      expect(r2.workflows.every((w) => w.versionId)).toBe(true);
      expect((await t.db.select().from(agents).where(eq(agents.workspaceId, ws))).length).toBe(before.a);
      expect((await t.db.select().from(workflows).where(eq(workflows.workspaceId, ws))).length).toBe(before.w);
    });
  }

  it('concurrent installs in a fresh workspace produce exactly one set', async () => {
    const w = (await t.db.insert(workspaces).values({ slug: 'conc', name: 'C' }).returning())[0]!.id;
    const rs = await Promise.all([1, 2, 3].map(() => installTemplate(t.db, w, 'customer-support')));
    expect(rs.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(rs.map((r) => r.agents.map((a) => a.id).sort().join())).size).toBe(1);
    expect((await t.db.select().from(agents).where(eq(agents.workspaceId, w))).length).toBe(TEAM_TEMPLATES['customer-support']!.agents.length);
    expect((await t.db.select().from(workflows).where(eq(workflows.workspaceId, w))).length).toBe(TEAM_TEMPLATES['customer-support']!.workflows.length);
  });

  it('re-creates only an archived template agent and keeps the rest; workflows are untouched', async () => {
    const w = (await t.db.insert(workspaces).values({ slug: 'arch', name: 'A' }).returning())[0]!.id;
    const r1 = await installTemplate(t.db, w, 'content-production');
    const muse = r1.agents.find((a) => a.key === 'muse')!;
    await setAgentStatus(t.db, muse.id, 'archived');
    const r2 = await installTemplate(t.db, w, 'content-production');
    expect(r2.agents.filter((a) => a.created).map((a) => a.key)).toEqual(['muse']);
    expect(r2.agents.find((a) => a.key === 'muse')!.id).not.toBe(muse.id);
    expect(r2.workflows.every((x) => !x.created)).toBe(true);
  });

  it('fails cleanly (no partial install) when tool definitions are missing or the template is unknown', async () => {
    const w = (await t.db.insert(workspaces).values({ slug: 'bad', name: 'B' }).returning())[0]!.id;
    await expect(installTemplate(t.db, w, 'nope')).rejects.toBeInstanceOf(AgentServiceError);
    // last test in the file: remove a tool definition (and the permissions pointing at it) that the sales template needs
    await t.db.delete(agentToolPermissions).where(eq(agentToolPermissions.toolName, 'publish_report'));
    await t.db.delete(toolDefinitions).where(eq(toolDefinitions.name, 'publish_report'));
    await expect(installTemplate(t.db, w, 'sales-intelligence')).rejects.toMatchObject({ code: 'UNKNOWN_TOOL' });
    expect(await t.db.select().from(agents).where(eq(agents.workspaceId, w))).toHaveLength(0);
    expect(await t.db.select().from(workflows).where(eq(workflows.workspaceId, w))).toHaveLength(0);
  });
});
