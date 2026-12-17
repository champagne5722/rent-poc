import { describe } from 'vitest';
import { describeMovableCrossOrg } from './cross-org-suite';
import { openPgMovableEnv } from './movable-test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeMovableCrossOrg('動產的兩個跨組織唯讀入口', () => openPgMovableEnv(adminUrl!));
});
