import { describe, expect, it } from 'vitest';
import { describeRecordBackfill } from './backfill-suite';
import { openPgEnv } from './test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeRecordBackfill('補既有資料的版本', () => openPgEnv(adminUrl!));
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
