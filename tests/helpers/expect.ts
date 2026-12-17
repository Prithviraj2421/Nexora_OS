import { expect } from 'vitest';
/** drizzle wraps pg errors as "Failed query" with the real message in `cause`; this matches against the whole chain. */
export async function expectDbError(p: PromiseLike<unknown>, re: RegExp) {
  let msg = '';
  try { await p; } catch (e) { let x: unknown = e; while (x) { msg += ` ${(x as Error).message ?? ''}`; x = (x as Error).cause; } }
  expect(msg, 'expected the database to reject the statement').toMatch(re);
}
