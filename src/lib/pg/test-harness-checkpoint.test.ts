import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './test-harness';

// 副本由母體的資料目錄複製而來（PGlite clone）。母體跑完 migration 後若沒有 checkpoint，
// 每個副本啟動時都要重放那段 WAL，每個測試案例多付一次（#845：CI 約佔每案例的三成）。

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

it('母體建好後已做過 checkpoint：副本啟動時沒有待重放的 WAL', async () => {
  const { rows } = await db.base.query<{ pending: string }>(
    `SELECT (pg_current_wal_insert_lsn() - redo_lsn)::bigint::text AS pending FROM pg_control_checkpoint()`,
  );
  expect(Number(rows[0].pending)).toBeLessThan(1024 * 1024);
});

it('副本仍是 app_rw，且帶得到 migration 的結果', async () => {
  const copy = await db.fresh();
  const { rows } = await copy.query<{ u: string; n: string }>(`SELECT current_user AS u, count(*)::text AS n FROM pg_namespace WHERE nspname = 'org'`);
  expect(rows[0]).toEqual({ u: 'app_rw', n: '1' });
});
