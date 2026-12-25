import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeOwnerReceiptReads } from './receipt-reads-suite';

// 真實 PostgreSQL 版（#1591，migration 0516）。PGlite 的權限、角色與脈絡切換和真實 PostgreSQL 不同，所以同一份測試本體再跑一次。
// 只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeOwnerReceiptReads('屋主讀業者登錄的入帳', () => openPgMovableEnv(adminUrl!));
});
