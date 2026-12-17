/**
 * Production-style start (after `npm run build`): same bootstrap as scripts/dev.ts
 * (ensure PostgreSQL, migrate, seed if empty) but runs `next start` and the non-watching worker.
 */
process.argv.push('--prod');
await import('./dev.ts');
