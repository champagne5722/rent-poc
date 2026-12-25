import { describe, expect, it } from 'vitest';
import { openPgMovableEnv } from '../movables/movable-test-env';
import { describeCustodyFunctions } from './functions-suite';

// 真實 PostgreSQL 版。只在有 TEST_DATABASE_URL 時執行。
const adminUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!adminUrl)('真實 PostgreSQL', () => {
  describeCustodyFunctions('定義者函式的讀取界線', () => openPgMovableEnv(adminUrl!));
  it('有連線資料庫', () => expect(adminUrl).toBeTruthy());
});
