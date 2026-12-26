import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll } from 'vitest';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../pg/test-harness';
import { describeRecordBackfill } from './backfill-suite';
import { openPgliteEnv } from './test-env';

const migration = (name: string) => readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8');
const migrations = { records: migration('0533_case_record_versions_backfill.sql'), mails: migration('0535_case_custody_hardening.sql') };
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describeRecordBackfill('補既有資料（PGlite）', () => openPgliteEnv(testDb), migrations);
