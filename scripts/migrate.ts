import 'dotenv/config';
import { createDb, runMigrations, closeDb } from '@nexora/database';
const db = createDb(); await runMigrations(db); await closeDb(db); console.log('[nexora] migrations applied');
