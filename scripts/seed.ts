import 'dotenv/config';
import { closeDb, createDb } from '@nexora/database';
import { DEMO_SLUG, findDemoWorkspaceId, resetDemo, seedDemo, type DemoCounts } from '@nexora/demo';

/**
 * Seeds the fictional "Asteriq Technologies" demo workspace.
 *   npm run db:seed                 seed if the 'asteriq' workspace does not exist (otherwise: report and exit)
 *   npm run db:seed -- --force      run the seed even if the workspace exists (inserts only what is MISSING; never overwrites edits)
 *   npm run db:seed -- --reset      reset DEMO data only (demo runs, ledger, spend) and restore seeded rows to pristine, then report
 * Requires migrated tables (npm run db:migrate).
 */
const args = new Set(process.argv.slice(2));
for (const a of args) if (!['--force', '--reset'].includes(a)) { console.error(`unknown flag ${a}. Supported: --force, --reset`); process.exit(2); }

function print(title: string, counts: DemoCounts) {
  console.log(`[nexora] ${title}`);
  for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(18)} ${v}`);
}

const db = createDb();
try {
  const existing = await findDemoWorkspaceId(db);
  if (args.has('--reset')) {
    if (!existing) { console.error(`[nexora] workspace '${DEMO_SLUG}' does not exist; nothing to reset. Run without --reset first.`); process.exitCode = 1; }
    else {
      const r = await resetDemo(db, existing);
      console.log(`[nexora] demo reset: ${r.runsDeleted} run(s), ${r.ledgerRowsDeleted} ledger row(s), ${r.runMemoryEntriesDeleted} run memory entr(ies), ${r.runGeneratedTasksDeleted} run-created task(s) removed; restored ${JSON.stringify(r.restored)}`);
      print('demo data after reset', r.counts);
    }
  } else if (existing && !args.has('--force')) {
    console.log(`[nexora] workspace '${DEMO_SLUG}' already exists (id ${existing}); nothing to do. Use --force to insert missing demo rows or --reset to restore pristine demo data.`);
  } else {
    const s = await seedDemo(db);
    console.log(`[nexora] ${s.created ? 'seeded' : 'verified'} workspace '${s.slug}' (id ${s.workspaceId})`);
    print('demo data', s.counts);
  }
} catch (e) {
  console.error('[nexora] seed failed:', e instanceof Error ? e.message : e);
  process.exitCode = 1;
} finally {
  await closeDb(db);
}
