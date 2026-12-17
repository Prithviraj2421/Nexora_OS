import type { NextConfig } from 'next';
import path from 'node:path';

const config: NextConfig = {
  reactStrictMode: true,
  // isolated build output: the E2E stack builds to .next-e2e so it never collides with the running dev server's .next
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // E2E build only: tsconfig also includes the dev server's .next/types (stale while it runs); `npm run typecheck` is the type gate
  ...(process.env.NEXT_DIST_DIR ? { typescript: { ignoreBuildErrors: true } } : {}),
  transpilePackages: ['@nexora/contracts', '@nexora/database', '@nexora/orchestration', '@nexora/agents', '@nexora/budget-engine', '@nexora/policy-engine', '@nexora/memory', '@nexora/scheduling', '@nexora/providers', '@nexora/observability', '@nexora/ui', 'three'],
  serverExternalPackages: ['pg', 'embedded-postgres', 'cron-parser'],
  turbopack: { root: path.resolve(__dirname, '../..') },
  poweredByHeader: false,
  typedRoutes: false,
  async headers() {
    return [{ source: '/(.*)', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' }, { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'same-origin' }, { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
    ] }];
  },
};
export default config;
