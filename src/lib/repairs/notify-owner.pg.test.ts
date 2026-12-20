import { describe } from 'vitest';
import { openPgMovableEnv } from '@/lib/movables/movable-test-env';
import { describeNotifyRepairToOwner } from './notify-owner-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeNotifyRepairToOwner('報修通知屋主的函式', () => openPgMovableEnv(adminUrl!));
});
