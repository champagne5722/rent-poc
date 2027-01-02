import { vi } from 'vitest';
import { openStaffEnvPglite } from '@/lib/case-store/removed-staff-env-kit';
import { describeRemovedStaff } from '@/lib/case-store/removed-staff-suite';

// 被移出組織的人讀不到原組織的案件（migration 0610），PGlite 版。真實 PostgreSQL 的版本是 src/lib/case-store/removed-staff.pg.test.ts。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

describeRemovedStaff('被移出組織的人（PGlite）', openStaffEnvPglite);
