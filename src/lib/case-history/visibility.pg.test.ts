import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeCaseHistoryVisibility } from './visibility-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCaseHistoryVisibility('出租履歷：誰讀得到哪幾筆、原因文字給誰', () => openPgMovableEnv(adminUrl!));
});
