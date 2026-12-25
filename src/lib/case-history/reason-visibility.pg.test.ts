import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeCaseHistoryReasonVisibility } from './reason-visibility-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCaseHistoryReasonVisibility('結束原因文字：屋主不是當事人的案件不給', () => openPgMovableEnv(adminUrl!));
});
