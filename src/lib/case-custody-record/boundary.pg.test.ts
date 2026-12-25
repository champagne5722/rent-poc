import { describe, expect, it } from 'vitest';
import { describeActorOfActions } from './actor-suite';
import { describeCustodyBoundary } from './boundary-suite';
import { openPgEnv } from './test-env';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCustodyBoundary('前一手的讀取界線', () => openPgEnv(adminUrl!));
  describeActorOfActions('換手之後的動作記在誰那裡', () => openPgEnv(adminUrl!));
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
