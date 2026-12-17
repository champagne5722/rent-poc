import { describe } from 'vitest';
import { describeMovableLocation } from './location-suite';
import { openPgMovableEnv } from './movable-test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeMovableLocation('動產的位置與閘', () => openPgMovableEnv(adminUrl!));
});
