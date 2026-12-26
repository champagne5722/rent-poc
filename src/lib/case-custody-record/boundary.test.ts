import { afterAll, beforeAll } from 'vitest';
import { createTestDb, type TestDb } from '../pg/test-harness';
import { describeActorOfActions } from './actor-suite';
import { describeCustodyBoundary } from './boundary-suite';
import { describeHandedOverRecord } from './record-suite';
import { openPgliteEnv } from './test-env';

// PGlite 版。真實 PostgreSQL 版在 boundary.pg.test.ts。
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

describeCustodyBoundary('前一手的讀取界線（PGlite）', () => openPgliteEnv(testDb));
describeActorOfActions('換手之後的動作記在誰那裡（PGlite）', () => openPgliteEnv(testDb));
describeHandedOverRecord('前一手讀得到的紀錄（PGlite）', () => openPgliteEnv(testDb));
