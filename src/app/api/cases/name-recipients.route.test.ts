import { vi } from 'vitest';
import { describeNameRecipients } from '@/lib/case-store/name-recipients-suite';
import { openStaffEnvPglite } from '@/lib/case-store/removed-staff-env-kit';

// 拿到姓名的人現在有沒有資格（#1783），PGlite 版。真實 PostgreSQL 的版本是 src/lib/case-store/name-recipients.pg.test.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

describeNameRecipients('拿到姓名的人現在有沒有資格（PGlite）', openStaffEnvPglite);
