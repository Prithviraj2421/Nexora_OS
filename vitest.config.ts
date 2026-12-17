import { defineConfig } from 'vitest/config';
import path from 'node:path';

const alias = { '@': path.resolve('apps/web/src') };
export default defineConfig({
  test: {
    projects: [
      { extends: false, resolve: { alias }, oxc: { jsx: { runtime: 'automatic' } }, test: { name: 'unit', include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'tests/unit/**/*.test.ts'], exclude: ['**/*.int.test.ts', '**/node_modules/**'], environment: 'node' } },
      { extends: false, resolve: { alias }, test: { name: 'integration', include: ['packages/**/*.int.test.ts', 'tests/integration/**/*.test.ts'], exclude: ['**/node_modules/**'],
        environment: 'node', globalSetup: ['tests/helpers/global-setup.ts'], testTimeout: 60_000, hookTimeout: 120_000, pool: 'forks', fileParallelism: true } },
    ],
  },
});
