import { describe } from 'vitest';
import { describeMovableLifecycle } from './lifecycle-suite';
import { openPgMovableEnv } from './movable-test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeMovableLifecycle('動產的持有關係、拆分與汰換', () => openPgMovableEnv(adminUrl!));
});
