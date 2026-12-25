import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, MIGRATIONS_DIR, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { describeCaseCustodies, ownerTransactions } from './case-custodies-suite';

// PGlite 版。真實 PostgreSQL 版在 case-custodies.pg.test.ts。
let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());
afterEach(() => vi.useRealTimers());

async function openDb() {
  const db = await testDb.fresh();
  const [orgA, orgB] = [newUlid(), newUlid()];
  await asRole(db, 'app_owner', () => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]));
  return { db, orgA, orgB, withTx: createWithTx(pgliteDriver(db)), asOwner: ownerTransactions((sql, params) => db.query(sql, params)) };
}

describeCaseCustodies('經手紀錄（PGlite）', async () => {
  const { db, ...env } = await openDb();
  return { ...env, close: () => db.close() };
});

it('部署時補既有案件：每件剛好一筆，起日是案件建立的時間。重跑不多寫', async () => {
  const { db, orgA, orgB, withTx, asOwner } = await openDb();
  const backfill = readFileSync(path.join(MIGRATIONS_DIR, '0531_case_custodies_backfill.sql'), 'utf8');
  const cases = [
    { id: newUlid(), orgId: orgA, state: 'active' },
    { id: newUlid(), orgId: orgA, state: 'closed' },
    { id: newUlid(), orgId: orgB, state: 'draft' },
  ];
  // 模擬上線前就有的案件：關掉觸發器再寫
  await asOwner((query) => query('ALTER TABLE org.cases DISABLE TRIGGER cases_first_custody'));
  for (const c of cases) {
    await withTx({ kind: 'org', orgId: c.orgId }, (tx) =>
      tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', $3, 'self_managed', '舊案件')`, [c.id, c.orgId, c.state]),
    );
  }
  await asOwner((query) => query('ALTER TABLE org.cases ENABLE TRIGGER cases_first_custody'));

  for (let run = 0; run < 2; run += 1) await asRole(db, 'app_owner', () => db.exec(backfill));

  for (const orgId of [orgA, orgB]) {
    const rows = await asOwner(async (query) => {
      await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
      return (
        await query<{ case_id: string; ok: boolean }>(
          `SELECT u.case_id, u.handler_org_id = k.org_id AND u.basis = 'case_created' AND u.ended_at IS NULL AND u.started_at = k.created_at AS ok
             FROM org.case_custodies u JOIN org.cases k ON k.org_id = u.org_id AND k.id = u.case_id ORDER BY 1`,
        )
      ).rows;
    });
    expect(rows).toEqual(cases.filter((c) => c.orgId === orgId).map((c) => ({ case_id: c.id, ok: true })).sort((a, b) => (a.case_id < b.case_id ? -1 : 1)));
  }
});

it('資料庫的時鐘被校正到建立案件之前：案件仍由建立它的組織經手，不會變成沒有人', async () => {
  const { db, orgA, orgB, withTx } = await openDb();
  const caseId = newUlid();
  const handledBy = (orgId: string) =>
    withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<{ at: string | null }>('SELECT org.handled_case_org($1, $2) AS at', [orgId, caseId])).rows[0].at);
  await withTx({ kind: 'org', orgId: orgA }, (tx) =>
    tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '案件')`, [caseId, orgA]),
  );
  // PGlite 的時鐘跟著 Date 走
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 60 * 60 * 1000 });
  expect([await handledBy(orgA), await handledBy(orgB)]).toEqual([orgA, null]);
  vi.useRealTimers();
  await db.close();
});
