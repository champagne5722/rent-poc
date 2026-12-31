import { describe, expect, it, vi } from 'vitest';
import { describeNameRecipients } from './name-recipients-suite';
import { openStaffEnvPg } from './removed-staff-env-kit';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeNameRecipients('拿到姓名的人現在有沒有資格', () => openStaffEnvPg(adminUrl!));
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
