import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { insertCaseEvent } from '../case-store';
import { handOver, ownerTransactions } from '../case-store/case-custodies-suite';
import { buildCaseEvent } from '../cases';
import { pgliteDriver } from '../pg/drivers';
import { asRole, createTestDb, MIGRATIONS_DIR, type TestDb } from '../pg/test-harness';
import { newUlid } from '../pg/ulid';
import { createWithTx } from '../pg/with-tx';
import { capturedTables } from './boundary-suite';
import { getHandedOverCase } from './index';

// 部署時補既有資料的版本（migration 0533）。

let testDb: TestDb;
beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

it('上線前就有的案件資料各補一版；重跑不多寫；換手之後前一手讀得到上線前的內容，連帳務也在', async () => {
  const db = await testDb.fresh();
  const [orgA, orgB, caseA, caseB, journal] = Array.from({ length: 5 }, () => newUlid());
  const asOwner = ownerTransactions((sql, params) => db.query(sql, params));
  const withTx = createWithTx(pgliteDriver(db));
  await asOwner((query) => query(`INSERT INTO control.orgs (id, name) VALUES ($1, '甲'), ($2, '乙')`, [orgA, orgB]));
  const triggers = (action: 'DISABLE' | 'ENABLE') =>
    asOwner(async (query) => {
      for (const t of await capturedTables(query)) await query(`ALTER TABLE org.${t.table} ${action} TRIGGER zz_capture_case_record`);
    });
  // 模擬上線前就有的資料：關掉觸發器再寫
  await triggers('DISABLE');
  for (const [orgId, caseId] of [[orgA, caseA], [orgB, caseB]]) {
    await withTx({ kind: 'org', orgId }, async (tx) => {
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title) VALUES ($1, $2, 'lease', 'active', 'self_managed', '舊案件')`, [caseId, orgId]);
      await insertCaseEvent(tx, caseId, { event: buildCaseEvent('member_added', new Date(), { note: '上線前' }), actorPartyId: null });
    });
  }
  await withTx({ kind: 'org', orgId: orgA }, async (tx) => {
    await tx.query(`INSERT INTO org.ledger_journals (id, org_id, case_id, business_event_type, business_event_id, effective_date) VALUES ($1, $2, $3, 'receipt_confirmed', $1, '2026-11-08')`, [journal, orgA, caseA]);
    await tx.query(
      `INSERT INTO org.ledger_entries (id, org_id, case_id, journal_id, line_no, account, debit, credit) VALUES ($1, $2, $3, $4, 1, 'asset.bank.x', 500, 0), ($5, $2, $3, $4, 2, $6, 0, 500)`,
      [newUlid(), orgA, caseA, journal, newUlid(), `liability.deposit.${caseA}`],
    );
  });
  await triggers('ENABLE');

  const versions = async () => {
    const out: string[] = [];
    for (const orgId of [orgA, orgB]) {
      const rows = await asOwner(async (query) => {
        await query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
        return (await query<{ line: string }>(`SELECT source_table || ' ' || (id < 0) || ' ' || recorded_at AS line FROM org.case_record_versions ORDER BY 1`)).rows;
      });
      out.push(...rows.map((r) => r.line));
    }
    return out;
  };
  expect(await versions()).toEqual([]);
  const backfill = readFileSync(path.join(MIGRATIONS_DIR, '0533_case_record_versions_backfill.sql'), 'utf8');
  for (let run = 0; run < 2; run += 1) {
    await asRole(db, 'app_owner', () => db.exec(backfill));
    expect(await versions(), `第 ${run + 1} 次`).toEqual(
      ['case_events', 'cases', 'ledger_entries', 'ledger_entries', 'ledger_journals', 'case_events', 'cases'].map((t) => `${t} true -infinity`),
    );
  }

  await asOwner((query) => handOver(query, { orgId: orgA, caseId: caseA, to: orgB }));
  const record = await withTx({ kind: 'org', orgId: orgA }, (tx) => getHandedOverCase(tx, caseA));
  expect(record).toMatchObject({ title: '舊案件', deposit: { balance: 500 } });
  expect(record!.events.map((e) => e.note)).toEqual(['上線前']);
  await db.close();
});
