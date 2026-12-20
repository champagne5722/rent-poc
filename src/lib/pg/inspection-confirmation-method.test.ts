import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { seedCases, testCaseId } from './test-cases';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// #1035（R6）：migration 0340_inspection_confirmation_method 與 0341_inspection_confirmation_writer_guard 的資料庫約束。
// 確認列記下方式（link 或 on_site）與現場確認時記錄的人。on_site 必須有記錄的人，link 不得有。寫入從 app_rw 發出，測的是資料庫自己的防線。

const CASE_A = testCaseId('NSPCM1');

describe('承租人確認的方式與記錄的人', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  const orgA = newUlid();
  const lessor = newUlid();
  const lessee = newUlid();
  let recordId: string;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());

  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA }, fn);
  /** 組織交易，行為者是 partyId（app.party_id）。 */
  const actingAs = <T>(partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: orgA, partyId }, fn);

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A')`, [orgA]);
    });
    await seedCases(withTx, [orgA], [CASE_A]);
    recordId = newUlid();
    await inA(async (tx) => {
      await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'cm0@example.com', '出租人'), ($2, 'cm1@example.com', '承租人')`, [lessor, lessee]);
      for (const [party, relation] of [[lessor, 'lessor'], [lessee, 'lessee']]) {
        await tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, CASE_A, party, relation]);
      }
      await tx.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, 'move_in', $4)`, [recordId, orgA, CASE_A, lessor]);
      await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [recordId, lessor]);
    });
  });

  const insert = (tx: OrgTx, method: string | null, recordedBy: string | null) =>
    method === null
      ? tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, recorded_by_party_id) VALUES ($1, $2, $3, $4, $5, 'lessee', $6)`, [newUlid(), orgA, CASE_A, recordId, lessee, recordedBy])
      : tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, method, recorded_by_party_id) VALUES ($1, $2, $3, $4, $5, 'lessee', $6, $7)`, [newUlid(), orgA, CASE_A, recordId, lessee, method, recordedBy]);

  it('沒指定方式時是 link，沒有記錄的人：承租人本人寫入', async () => {
    await actingAs(lessee, (tx) => insert(tx, null, null));
    const { rows } = await inA((tx) => tx.query<{ method: string; recorded_by_party_id: string | null }>(`SELECT method, recorded_by_party_id FROM org.inspection_confirmations`));
    expect(rows).toEqual([{ method: 'link', recorded_by_party_id: null }]);
  });

  it('link 由別人寫入被擋下：出租方的組織交易不得用 link 代承租人確認，沒有行為者也不行', async () => {
    await expect(actingAs(lessor, (tx) => insert(tx, null, null))).rejects.toThrow(/寫入者必須是承租人本人/);
    await expect(inA((tx) => insert(tx, 'link', null))).rejects.toThrow(/必須有行為者/);
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_confirmations`))).rows).toHaveLength(0);
  });

  it('on_site 加記錄的人：記錄的人就是寫入者才寫得進去，確認的人仍必須是案件目前的承租人', async () => {
    await actingAs(lessor, (tx) => insert(tx, 'on_site', lessor));
    const { rows } = await inA((tx) => tx.query<{ method: string; recorded_by_party_id: string }>(`SELECT method, recorded_by_party_id FROM org.inspection_confirmations`));
    expect(rows).toEqual([{ method: 'on_site', recorded_by_party_id: lessor }]);
  });

  it('on_site 記錄的人不是寫入者（冒用別人的名字）、沒有記錄的人、link 卻有記錄的人、不認得的方式：都被擋下', async () => {
    await expect(actingAs(lessee, (tx) => insert(tx, 'on_site', lessor))).rejects.toThrow(/記錄人必須是寫入者本人/);
    await expect(actingAs(lessor, (tx) => insert(tx, 'on_site', null))).rejects.toThrow(/inspection_confirmations_method_recorder/);
    await expect(actingAs(lessee, (tx) => insert(tx, 'link', lessor))).rejects.toThrow(/inspection_confirmations_method_recorder/);
    await expect(actingAs(lessor, (tx) => insert(tx, 'phone', lessor))).rejects.toThrow();
    expect((await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_confirmations`))).rows).toHaveLength(0);
  });

  it('現場確認的觸發器照舊：記錄的人不能替非承租人確認，寫入後 app_rw 不能改（沒有 UPDATE 權限）', async () => {
    await expect(
      actingAs(lessor, (tx) =>
        tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation, method, recorded_by_party_id) VALUES ($1, $2, $3, $4, $5, 'lessee', 'on_site', $5)`, [newUlid(), orgA, CASE_A, recordId, lessor]),
      ),
    ).rejects.toThrow(/只有案件目前有效的承租人能確認點交/);
    await actingAs(lessor, (tx) => insert(tx, 'on_site', lessor));
    await expect(inA((tx) => tx.query(`UPDATE org.inspection_confirmations SET method = 'link', recorded_by_party_id = NULL`))).rejects.toThrow(/permission denied/);
  });
});
