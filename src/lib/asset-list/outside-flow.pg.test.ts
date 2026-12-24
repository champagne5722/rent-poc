import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeOutsideFlow } from './outside-flow-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeOutsideFlow('別的組織造成的流動狀況', () => openPgMovableEnv(adminUrl!));
});
