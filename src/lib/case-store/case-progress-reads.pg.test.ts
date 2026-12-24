import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeCaseProgressReads } from './case-progress-reads-suite';

// 真實 PostgreSQL 版（#1378，migration 0463）。PGlite 的權限、角色與脈絡切換和真實 PostgreSQL 不同，所以同一份測試本體再跑一次。
// 只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCaseProgressReads('案件成員與主辦組織讀到同一個到簽約的進度', () => openPgMovableEnv(adminUrl!));
});
