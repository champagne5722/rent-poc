import { pgliteDriver } from './drivers';
import { describeLayoutDiagram } from './layout-diagram-suite';
import { asRole, createTestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx } from './with-tx';

// #1337：位置格局示意圖的並行寫入（migration 0520）。真實 PostgreSQL 版本在 layout-diagram.pg.test.ts。

describeLayoutDiagram(async () => {
  const testDb = await createTestDb();
  const db = await testDb.fresh();
  const org = newUlid();
  await asRole(db, 'app_owner', () => db.query("INSERT INTO control.orgs (id, name) VALUES ($1, '甲')", [org]));
  return { withTx: createWithTx(pgliteDriver(db)), org, close: () => testDb.close() };
});
