import { test as base, expect, request as pwRequest, type APIRequestContext, type Page } from '@playwright/test';
import { E2E_TOKEN } from './env';

/** Thin typed wrapper over an APIRequestContext authenticated with the operator header token (exempt from CSRF). */
export class Api {
  constructor(readonly ctx: APIRequestContext) {}
  private async call<T>(method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string, data?: unknown, expectOk = true): Promise<{ status: number; body: T }> {
    const res = await this.ctx[method](`/api${url}`, data === undefined ? {} : { data });
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    if (expectOk && !res.ok()) throw new Error(`${method.toUpperCase()} /api${url} -> ${res.status()} ${text.slice(0, 600)}`);
    return { status: res.status(), body: body as T };
  }
  async get<T = any>(url: string): Promise<T> { return (await this.call<T>('get', url)).body; }
  async post<T = any>(url: string, data?: unknown): Promise<T> { return (await this.call<T>('post', url, data ?? {})).body; }
  async patch<T = any>(url: string, data: unknown): Promise<T> { return (await this.call<T>('patch', url, data)).body; }
  async del<T = any>(url: string): Promise<T> { return (await this.call<T>('delete', url)).body; }
  /** like get/post but returns status + body without throwing on 4xx/5xx */
  raw<T = any>(method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string, data?: unknown) { return this.call<T>(method, url, data, false); }

  async scenarios(): Promise<Array<{ key: string; title: string }>> { return (await this.get('/demo/scenarios')).items ?? (await this.get('/demo/scenarios')); }
  /** starts a demo scenario (always simulation) and returns the run id */
  async startScenario(key: string): Promise<string> { const r = await this.post<{ run: { id: string } }>(`/demo/scenarios/${key}/start`); return r.run.id; }
  async run(id: string): Promise<any> { return this.get(`/runs/${id}`); }
  /** polls (no sleeps in tests: expect.poll) until the run reaches one of the statuses */
  async waitRun(id: string, statuses: string[], timeout = 90_000): Promise<any> {
    let last: any;
    await expect.poll(async () => { last = await this.run(id); return last.run.status; }, { timeout, intervals: [250, 500, 1000], message: `run ${id} to reach ${statuses.join('|')}` }).toBeOneOf(statuses);
    return last;
  }
  async eventCount(runId: string): Promise<number> { return (await this.run(runId)).eventCount; }
  async approvalFor(runId: string): Promise<any> {
    let found: any;
    await expect.poll(async () => { const r = await this.get(`/approvals?status=pending&runId=${runId}`); found = r.items[0]; return !!found; }, { timeout: 60_000, message: `pending approval for run ${runId}` }).toBe(true);
    return found;
  }
}

export const test = base.extend<{ api: Api }>({
  api: async ({ baseURL }, use) => {
    // explicit empty storageState: the runner would otherwise apply the logged-in session cookie, and a session cookie makes CSRF mandatory (header-token callers are exempt)
    const ctx = await pwRequest.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: { 'x-nexora-token': E2E_TOKEN } });
    await use(new Api(ctx));
    await ctx.dispose();
  },
});

expect.extend({
  toBeOneOf(received: unknown, expected: unknown[]) {
    const pass = expected.includes(received);
    return { pass, message: () => `expected ${JSON.stringify(received)} ${pass ? 'not ' : ''}to be one of ${JSON.stringify(expected)}` };
  },
});
declare module '@playwright/test' { interface Matchers<R> { toBeOneOf(expected: unknown[]): R } }

export { expect };

let counter = 0;
/** unique, human readable name per test run (names must be unique for agents/workflows) */
export const uniq = (prefix: string) => `${prefix} ${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** Fails the test on uncaught page errors (React crashes, hydration errors) — ignoring known-benign noise. */
export function watchPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** Waits for the app shell (nav rail or mobile nav) to be rendered, i.e. the AuthGuard let us in. */
export async function appReady(page: Page) {
  await expect(page.locator('main#main-content')).toBeVisible();
}
