import { eq, schema, getDb, type Db } from '@nexora/database';
import { HttpError } from './errors';
import { workspaceSlug } from './env';

export type WorkspaceRow = typeof schema.workspaces.$inferSelect;

export const db = (): Db => getDb();

/** The single workspace (slug from NEXORA_WORKSPACE_SLUG, default "asteriq"). 503 NOT_SEEDED with remediation when it does not exist. */
export async function resolveWorkspace(d: Db = getDb()): Promise<WorkspaceRow> {
  let row: WorkspaceRow | undefined;
  try {
    [row] = await d.select().from(schema.workspaces).where(eq(schema.workspaces.slug, workspaceSlug()));
  } catch (e) {
    // a missing table means migrations were never applied
    const msg = e instanceof Error ? `${e.message} ${(e.cause as Error | undefined)?.message ?? ''}` : '';
    if (/relation .* does not exist/i.test(msg)) throw new HttpError(503, 'NOT_MIGRATED', 'the database schema is not migrated; run "npm run db:migrate" then "npm run db:seed"');
    throw e;
  }
  if (!row) throw new HttpError(503, 'NOT_SEEDED', `workspace "${workspaceSlug()}" does not exist; run "npm run db:seed" (or create the workspace) and retry`);
  return row;
}
