import { and, eq, schema } from '@nexora/database';
import { notFound } from '../errors';
import { toArtifact } from '../dto';
import { uuidParam } from '../http';
import { withApi } from '../with-api';

/** GET /api/artifacts/:id — full content of one output artifact (report, draft, outbox e-mail, published report, export). Always served as JSON. */
export const getArtifact = withApi(async ({ db, params, workspace }) => {
  const ws = await workspace();
  const [a] = await db.select().from(schema.outputArtifacts).where(and(eq(schema.outputArtifacts.id, uuidParam(params)), eq(schema.outputArtifacts.workspaceId, ws.id)));
  if (!a) throw notFound('artifact');
  return toArtifact(a);
});
