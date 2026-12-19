import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeSubleaseOwnerRead } from './owner-read-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeSubleaseOwnerRead('屋主讀轉租通知的四項', () => openPgMovableEnv(adminUrl!));
});
