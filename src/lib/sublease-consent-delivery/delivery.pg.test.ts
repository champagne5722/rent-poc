import { describe, expect, it } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeConsentDelivery } from './delivery-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeConsentDelivery('附件二交給次承租人', () => openPgMovableEnv(adminUrl!), { concurrentConnections: true });
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
