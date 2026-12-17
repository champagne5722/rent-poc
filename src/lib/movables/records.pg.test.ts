import { describe } from 'vitest';
import { describeMovableRecords } from './records-suite';
import { openPgMovableEnv } from './movable-test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeMovableRecords('設備附件、點交與修繕用動產編號', () => openPgMovableEnv(adminUrl!));
});
