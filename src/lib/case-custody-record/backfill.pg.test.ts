import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../pg/test-harness';
import { describeRecordBackfill } from './backfill-suite';
import { openPgEnv } from './test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;
const backfill = readFileSync(path.join(MIGRATIONS_DIR, '0533_case_record_versions_backfill.sql'), 'utf8');

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeRecordBackfill('補既有資料的版本', () => openPgEnv(adminUrl!), backfill);
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
