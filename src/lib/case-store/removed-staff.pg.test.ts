import { describe, expect, it, vi } from 'vitest';
import { openStaffEnvPg } from './removed-staff-env-kit';
import { describeRemovedStaff } from './removed-staff-suite';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。讀取政策呼叫會暫時換組織脈絡的函式，要在真的資料庫確認。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeRemovedStaff('被移出組織的人', () => openStaffEnvPg(adminUrl!));
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
