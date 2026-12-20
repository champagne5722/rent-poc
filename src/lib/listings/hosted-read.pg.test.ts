import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeHostedListingRead } from './hosted-read-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeHostedListingRead('屋主唯讀業者在自己物件上的刊登', () => openPgMovableEnv(adminUrl!));
});
