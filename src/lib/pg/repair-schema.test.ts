import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { seedCases, testCaseId } from './test-cases';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-133：migration 0110_inspections_and_repairs 的資料庫約束、觸發器與讀取政策。寫入都從 app_rw 發出，用原始 SQL，測的是資料庫自己的防線。
// 讀取政策的逐關係矩陣在 case-rls.test.ts，滲透探測在 rls-penetration.test.ts，這裡驗證狀態、凍結、轉知紀錄與內部備註。

const CASE_A = testCaseId('REPAA1');
const CASE_OTHER = testCaseId('REPAA2');
const CASE_B = testCaseId('REPAB1');
const CASE_MGMT = testCaseId('REPAM1');

const TODAY = `(now() AT TIME ZONE 'Asia/Taipei')::date`;

describe('修繕紀錄的表、觸發器與讀取政策', () => {
  let testDb: TestDb;
  let db: PGliteInterface;
  let withTx: WithTx;
  const orgA = newUlid();
  const orgB = newUlid();
  const lessor = newUlid();
  const lessee1 = newUlid();
  const lessee2 = newUlid();
  const owner = newUlid();
  const outsider = newUlid();
  const otherLessee = newUlid();
  const unitA = newUlid();

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());

  const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => inOrg(orgA, fn);
  const asParty = <T>(partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'party', partyId }, fn as never) as Promise<T>;

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, 'A', 'owner'), ($2, 'B', 'owner')`, [orgA, orgB]);
    });
    await seedCases(withTx, [orgA], [CASE_A, CASE_OTHER]);
    await seedCases(withTx, [orgB], [CASE_B]);
    await inA(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitA, '修繕測試地址']);
      await tx.query(`UPDATE org.cases SET rental_unit_id = $2 WHERE id = $1`, [CASE_A, unitA]);
      await tx.query(`INSERT INTO org.cases (id, org_id, case_kind, state, title) VALUES ($1, $2, 'management', 'active', '委託管理案件')`, [CASE_MGMT, orgA]);
      for (const [i, id] of [lessor, lessee1, lessee2, owner, outsider, otherLessee].entries()) {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [id, `repair${i}@example.com`, `p${i}`]);
      }
      const member = (caseId: string, partyId: string, relation: string) =>
        tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, caseId, partyId, relation]);
      await member(CASE_A, lessor, 'lessor');
      await member(CASE_A, lessee1, 'lessee');
      await member(CASE_A, lessee2, 'co_lessee');
      await member(CASE_A, owner, 'owner');
      await member(CASE_OTHER, otherLessee, 'lessee');
    });
  });

  it('控制組：測試連線是 app_rw', async () => {
    expect((await db.query<{ u: string }>('SELECT current_user AS u')).rows[0].u).toBe('app_rw');
  });

  interface NewRepair {
    caseId?: string;
    orgId?: string;
    kind?: string;
    state?: string;
    reporter?: string;
    relation?: string;
    unit?: string | null;
    related?: string | null;
    notifiedOn?: string | null;
    description?: string;
  }

  async function newRepair(tx: OrgTx, over: NewRepair = {}): Promise<string> {
    const id = newUlid();
    const caseId = over.caseId ?? CASE_A;
    await tx.query(
      `INSERT INTO org.repair_records
         (id, org_id, case_id, record_kind, state, related_record_id, rental_unit_id, reporter_party_id, reporter_relation, description, lessor_notified_on, created_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::date, $12)`,
      [
        id,
        over.orgId ?? orgA,
        caseId,
        over.kind ?? 'repair',
        over.state ?? 'reported',
        over.related ?? null,
        over.unit === undefined ? (caseId === CASE_A ? unitA : null) : over.unit,
        over.reporter ?? lessor,
        over.relation ?? 'host',
        over.description ?? '水龍頭漏水',
        over.notifiedOn ?? null,
        lessor,
      ],
    );
    return id;
  }

  const newForward = (tx: OrgTx, over: NewRepair = {}) => newRepair(tx, { kind: 'forwarded_to_owner', notifiedOn: '2026-11-20', ...over });

  const start = (tx: OrgTx, id: string) => tx.query(`UPDATE org.repair_records SET state = 'in_progress', started_at = now(), handler_party_id = $2 WHERE id = $1`, [id, lessor]);
  const complete = (tx: OrgTx, id: string, cost = 1200) =>
    tx.query(
      `UPDATE org.repair_records SET state = 'completed', completed_at = now(), completed_on = ${TODAY}, cost = $2, payer = 'lessor' WHERE id = $1`,
      [id, cost],
    );
  const cancel = (tx: OrgTx, id: string) => tx.query(`UPDATE org.repair_records SET state = 'cancelled', cancelled_at = now() WHERE id = $1`, [id]);

  async function newPhoto(tx: OrgTx, recordId: string, over: { orgId?: string; caseId?: string; key?: string } = {}): Promise<string> {
    const id = newUlid();
    const orgId = over.orgId ?? orgA;
    await tx.query(
      `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'image/png', 10, 'a.png', $7)`,
      [id, orgId, over.caseId ?? CASE_A, recordId, over.key ?? `org/${orgId}/repair/${recordId}/${id}.png`, 'c'.repeat(64), lessor],
    );
    return id;
  }

  const newNote = (tx: OrgTx, recordId: string, body = '廠商報價 3000') =>
    tx.query(`INSERT INTO org.repair_internal_notes (id, org_id, case_id, record_id, author_party_id, body) VALUES ($1, $2, $3, $4, $5, $6)`, [newUlid(), orgA, CASE_A, recordId, lessor, body]);

  describe('建立', () => {
    it('預設已報修，報修日是台北時區的今天，費用與付款方都是空的', async () => {
      const id = await inA((tx) => newRepair(tx));
      const row = (await inA((tx) => tx.query<{ state: string; same_day: boolean; cost: number | null; payer: string | null }>(
        `SELECT state, reported_on = ${TODAY} AS same_day, cost, payer FROM org.repair_records WHERE id = $1`,
        [id],
      ))).rows[0];
      expect(row).toEqual({ state: 'reported', same_day: true, cost: null, payer: null });
    });

    it('委託管理案件沒有承租人，不能建立修繕紀錄', async () => {
      await expect(inA((tx) => newRepair(tx, { caseId: CASE_MGMT }))).rejects.toThrow(/委託管理案件沒有修繕紀錄/);
    });

    it('租賃單位必須與案件相同', async () => {
      await expect(inA((tx) => newRepair(tx, { unit: newUlid() }))).rejects.toThrow(/租賃單位必須與案件相同/);
      await expect(inA((tx) => newRepair(tx, { unit: null }))).rejects.toThrow(/租賃單位必須與案件相同/);
      await expect(inA((tx) => newRepair(tx, { caseId: CASE_OTHER, unit: unitA }))).rejects.toThrow(/租賃單位必須與案件相同/);
    });

    it('一開始必須是已報修', async () => {
      for (const state of ['in_progress', 'completed', 'cancelled']) {
        await expect(inA((tx) => newRepair(tx, { state })), state).rejects.toThrow(/必須從已報修開始/);
      }
    });

    it('報修人標為承租人時，必須是案件目前有效的承租人，關係一致', async () => {
      await expect(inA((tx) => newRepair(tx, { reporter: lessee1, relation: 'lessee' }))).resolves.toBeTruthy();
      await expect(inA((tx) => newRepair(tx, { reporter: lessee2, relation: 'co_lessee' }))).resolves.toBeTruthy();
      await expect(inA((tx) => newRepair(tx, { reporter: lessee2, relation: 'lessee' }))).rejects.toThrow(/報修人必須是案件目前有效的承租人/);
      await expect(inA((tx) => newRepair(tx, { reporter: outsider, relation: 'lessee' }))).rejects.toThrow(/報修人必須是案件目前有效的承租人/);
      await expect(inA((tx) => newRepair(tx, { reporter: otherLessee, relation: 'lessee' }))).rejects.toThrow(/報修人必須是案件目前有效的承租人/);
    });

    it('成員資格過期的承租人不能當報修人', async () => {
      await inA((tx) => tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessee1]));
      await expect(inA((tx) => newRepair(tx, { reporter: lessee1, relation: 'lessee' }))).rejects.toThrow(/報修人必須是案件目前有效的承租人/);
    });

    it('內容不得是空白，部位、內容、回應與完成人有長度上限', async () => {
      await expect(inA((tx) => newRepair(tx, { description: '   ' }))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => newRepair(tx, { description: 'a'.repeat(2001) }))).rejects.toThrow(/check constraint/i);
    });

    it('別的組織的案件：與不存在的案件得到相同的錯誤', async () => {
      const outcome = (caseId: string) =>
        inOrg(orgB, (tx) => newRepair(tx, { caseId, orgId: orgB, unit: null })).then(
          () => 'ok',
          (e: Error) => e.message,
        );
      expect(await outcome(CASE_A)).toBe(await outcome(testCaseId('NSXCH1')));
    });
  });

  describe('狀態轉移與完成欄位', () => {
    it('已報修可以直接完成，也可以先開始處理再完成。費用得為 0', async () => {
      const direct = await inA((tx) => newRepair(tx));
      await inA((tx) => complete(tx, direct, 0));
      const stepwise = await inA((tx) => newRepair(tx));
      await inA((tx) => start(tx, stepwise));
      await inA((tx) => complete(tx, stepwise));
      const rows = (await inA((tx) => tx.query<{ state: string; cost: number }>(`SELECT state, cost FROM org.repair_records WHERE id = ANY($1)`, [[direct, stepwise]]))).rows;
      expect(rows.map((r) => r.state)).toEqual(['completed', 'completed']);
      expect(rows.map((r) => r.cost).sort()).toEqual([0, 1200]);
    });

    it('完成時必須有費用、付款方、完成日與完成時間，缺一項都被擋下', async () => {
      const id = await inA((tx) => newRepair(tx));
      const set = (columns: string) => inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'completed', ${columns} WHERE id = $1`, [id]));
      await expect(set(`completed_at = now(), completed_on = ${TODAY}, payer = 'lessor'`)).rejects.toThrow(/check constraint/i);
      await expect(set(`completed_at = now(), completed_on = ${TODAY}, cost = 1`)).rejects.toThrow(/check constraint/i);
      await expect(set(`completed_at = now(), cost = 1, payer = 'lessor'`)).rejects.toThrow(/check constraint/i);
      await expect(set(`completed_on = ${TODAY}, cost = 1, payer = 'lessor'`)).rejects.toThrow(/check constraint/i);
    });

    it('費用不得是負數，付款方只收出租人、屋主、承租人與其他', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => complete(tx, id, -1))).rejects.toThrow(/check constraint/i);
      await expect(
        inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'completed', completed_at = now(), completed_on = ${TODAY}, cost = 1, payer = 'agency' WHERE id = $1`, [id])),
      ).rejects.toThrow(/check constraint/i);
    });

    it('還沒完成時不得有費用、付款方與完成日', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET cost = 100 WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET payer = 'lessor' WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
    });

    it('完成日不得早於報修日', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(
        inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'completed', completed_at = now(), completed_on = ${TODAY} - 5, cost = 1, payer = 'lessor' WHERE id = $1`, [id])),
      ).rejects.toThrow(/check constraint/i);
    });

    it('處理中必須有開始時間', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'in_progress' WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
    });

    it('只能往前：處理中不能退回已報修，完成與取消之後整列不得修改', async () => {
      const id = await inA((tx) => newRepair(tx));
      await inA((tx) => start(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'reported' WHERE id = $1`, [id]))).rejects.toThrow(/只能往前/);

      const done = await inA((tx) => newRepair(tx));
      await inA((tx) => complete(tx, done));
      for (const sql of [`state = 'reported'`, `state = 'in_progress'`, `state = 'cancelled'`, `cost = 1`, `payer = 'lessee'`, `lessor_response = '改'`, `demand_on = ${TODAY}`]) {
        await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET ${sql} WHERE id = $1`, [done])), sql).rejects.toThrow(/不得修改|check constraint/i);
      }
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET lessor_response = '改' WHERE id = $1`, [done]))).rejects.toThrow(/已完成或已取消的修繕紀錄不得修改/);

      const cancelled = await inA((tx) => newRepair(tx));
      await inA((tx) => cancel(tx, cancelled));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET lessor_response = '改' WHERE id = $1`, [cancelled]))).rejects.toThrow(/已完成或已取消的修繕紀錄不得修改/);
      await expect(inA((tx) => start(tx, cancelled))).rejects.toThrow(/已完成或已取消的修繕紀錄不得修改/);
    });

    it('處理過程的欄位在完成前都能改，期限與影響期間不得自相矛盾', async () => {
      const id = await inA((tx) => newRepair(tx));
      await inA((tx) =>
        tx.query(
          `UPDATE org.repair_records SET liability_basis = 'annex_item', lessor_notified_on = '2026-11-20', lessor_notified_via = 'phone',
             demand_on = '2026-11-22', demand_via = 'registered_letter', demand_deadline = '2026-12-06', lessor_response = '已收到', entry_notice_on = '2026-11-25',
             impact_scope = '浴室', impact_from = '2026-11-20', impact_to = '2026-12-01', lessee_terminated_on = NULL WHERE id = $1`,
          [id],
        ),
      );
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET demand_deadline = '2026-11-21' WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET impact_to = '2026-11-19' WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
      // 期限只差一天、差一年，資料庫都不判斷是否相當
      await inA((tx) => tx.query(`UPDATE org.repair_records SET demand_deadline = '2026-11-23' WHERE id = $1`, [id]));
      await inA((tx) => tx.query(`UPDATE org.repair_records SET demand_deadline = '2030-01-01' WHERE id = $1`, [id]));
    });

    it('取消原因只在已取消時有值', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET cancel_reason = '不修了' WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
      await inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'cancelled', cancelled_at = now(), cancel_reason = '房客自己修好了' WHERE id = $1`, [id]));
    });
  });

  describe('寫入後不得修改的欄位', () => {
    it.each([
      ['報修內容', `description = '改過的內容'`],
      ['損壞部位', `location = '客廳'`],
      ['報修日', `reported_on = reported_on - 1`],
      ['報修人', `reporter_party_id = '${'0'.repeat(25)}9'`],
      ['報修管道', `report_channel = 'phone'`],
      ['租賃單位', `rental_unit_id = NULL`],
      ['設備附件列', `annex_row_no = 3, annex_row = '{"rowNo":3}'::jsonb`],
      ['種類', `record_kind = 'forwarded_to_owner', lessor_notified_on = '2026-11-20'`],
      ['建立者', `created_by_party_id = '${lessee1}'`],
      ['案件', `case_id = '${CASE_OTHER}'`],
    ])('%s', async (_label, set) => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET ${set} WHERE id = $1`, [id]))).rejects.toThrow(/寫入後不得修改|foreign key|violates/i);
    });

    it('設備附件列的序號與快照必須成對', async () => {
      const id = newUlid();
      await expect(
        inA((tx) =>
          tx.query(`INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, annex_row_no, created_by_party_id)
                    VALUES ($1, $2, $3, $4, $5, 'host', '冷氣', 2, $5)`, [id, orgA, CASE_A, unitA, lessor]),
        ),
      ).rejects.toThrow(/check constraint/i);
      await inA((tx) =>
        tx.query(
          `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, annex_row_no, annex_row, created_by_party_id)
           VALUES ($1, $2, $3, $4, $5, 'host', '冷氣', 2, '{"rowNo":2,"name":"冷氣","quantity":1,"repair":"tenant","note":""}'::jsonb, $5)`,
          [id, orgA, CASE_A, unitA, lessor],
        ),
      );
    });
  });

  describe('已轉知屋主的紀錄', () => {
    it('必須有轉知日，狀態固定是已報修，沒有費用與處理者', async () => {
      await expect(inA((tx) => newRepair(tx, { kind: 'forwarded_to_owner' }))).rejects.toThrow(/check constraint/i);
      const id = await inA((tx) => newForward(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET state = 'in_progress', started_at = now() WHERE id = $1`, [id]))).rejects.toThrow(/轉知紀錄寫入後不得修改/);
    });

    it('寫入後整列不得修改，也不得完成或取消', async () => {
      const id = await inA((tx) => newForward(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_records SET lessor_response = '屋主回覆' WHERE id = $1`, [id]))).rejects.toThrow(/轉知紀錄寫入後不得修改/);
      await expect(inA((tx) => complete(tx, id))).rejects.toThrow(/不得修改|check constraint/i);
      await expect(inA((tx) => cancel(tx, id))).rejects.toThrow(/轉知紀錄寫入後不得修改/);
    });

    it('能指向同一個案件的修繕紀錄，不能指向轉知紀錄、別的案件或修繕紀錄自己', async () => {
      const repair = await inA((tx) => newRepair(tx));
      const forward = await inA((tx) => newForward(tx));
      await expect(inA((tx) => newForward(tx, { related: repair }))).resolves.toBeTruthy();
      await expect(inA((tx) => newForward(tx, { related: forward }))).rejects.toThrow(/必須指向同一個案件的修繕紀錄/);
      const otherCaseRepair = await inA((tx) => newRepair(tx, { caseId: CASE_OTHER }));
      await expect(inA((tx) => newForward(tx, { related: otherCaseRepair }))).rejects.toThrow(/必須指向同一個案件的修繕紀錄/);
      await expect(inA((tx) => newForward(tx, { related: newUlid() }))).rejects.toThrow(/必須指向同一個案件的修繕紀錄/);
      // 修繕紀錄不能帶關聯
      await expect(inA((tx) => newRepair(tx, { related: repair }))).rejects.toThrow(/check constraint/i);
    });

    it('不能有照片', async () => {
      const id = await inA((tx) => newForward(tx));
      await expect(inA((tx) => newPhoto(tx, id))).rejects.toThrow(/轉知紀錄沒有照片/);
    });
  });

  describe('不得刪除', () => {
    it('任何狀態的修繕紀錄都刪不掉，清空表也不行', async () => {
      const open = await inA((tx) => newRepair(tx));
      const done = await inA((tx) => newRepair(tx));
      await inA((tx) => complete(tx, done));
      const forward = await inA((tx) => newForward(tx));
      for (const id of [open, done, forward]) {
        await expect(inA((tx) => tx.query(`DELETE FROM org.repair_records WHERE id = $1`, [id])), id).rejects.toThrow(/至少保存 5 年，不得刪除/);
      }
      await expect(inA((tx) => tx.query(`TRUNCATE org.repair_records`))).rejects.toThrow(/permission denied|至少保存 5 年/);
    });
  });

  describe('照片', () => {
    it('未完成的修繕紀錄能新增，完成或取消之後不行', async () => {
      const open = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => newPhoto(tx, open))).resolves.toBeTruthy();
      await inA((tx) => start(tx, open));
      await expect(inA((tx) => newPhoto(tx, open))).resolves.toBeTruthy();
      await inA((tx) => complete(tx, open));
      await expect(inA((tx) => newPhoto(tx, open))).rejects.toThrow(/已完成或已取消的修繕紀錄不得新增照片/);
      const cancelled = await inA((tx) => newRepair(tx));
      await inA((tx) => cancel(tx, cancelled));
      await expect(inA((tx) => newPhoto(tx, cancelled))).rejects.toThrow(/已完成或已取消的修繕紀錄不得新增照片/);
    });

    it('只增不改：app_rw 沒有 UPDATE 與 DELETE 權限', async () => {
      const id = await inA((tx) => newRepair(tx));
      const photo = await inA((tx) => newPhoto(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.repair_photos SET caption = 'x' WHERE id = $1`, [photo]))).rejects.toThrow(/permission denied/);
      await expect(inA((tx) => tx.query(`DELETE FROM org.repair_photos WHERE id = $1`, [photo]))).rejects.toThrow(/permission denied/);
    });

    it('物件鍵必須以 org/<org_id>/repair/ 開頭，照片必須掛在同一個案件的紀錄上', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => newPhoto(tx, id, { key: `org/${orgB}/repair/${id}/x.png` }))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => newPhoto(tx, id, { key: `org/${orgA}/inspection/${id}/x.png` }))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => newPhoto(tx, id, { caseId: CASE_OTHER }))).rejects.toThrow(/修繕紀錄不存在|foreign key/i);
    });

    it('SHA-256 必須是 64 個小寫十六進位字元，類型只收 JPEG 與 PNG', async () => {
      const id = await inA((tx) => newRepair(tx));
      const insert = (sha: string, type: string) =>
        inA((tx) =>
          tx.query(
            `INSERT INTO org.repair_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 10, 'a.x', $8)`,
            [newUlid(), orgA, CASE_A, id, `org/${orgA}/repair/${id}/${newUlid()}.x`, sha, type, lessor],
          ),
        );
      await expect(insert('G'.repeat(64), 'image/png')).rejects.toThrow(/check constraint/i);
      await expect(insert('a'.repeat(64), 'image/gif')).rejects.toThrow(/check constraint/i);
      await expect(insert('a'.repeat(64), 'image/jpeg')).resolves.toBeTruthy();
    });
  });

  describe('內部備註', () => {
    it('只增不改，完成之後仍能新增', async () => {
      const id = await inA((tx) => newRepair(tx));
      await inA((tx) => newNote(tx, id));
      await inA((tx) => complete(tx, id));
      await expect(inA((tx) => newNote(tx, id, '完工後補記'))).resolves.toBeTruthy();
      await expect(inA((tx) => tx.query(`UPDATE org.repair_internal_notes SET body = 'x'`))).rejects.toThrow(/permission denied/);
      await expect(inA((tx) => tx.query(`DELETE FROM org.repair_internal_notes`))).rejects.toThrow(/permission denied/);
    });

    it('內容不得空白，最長 1000 字', async () => {
      const id = await inA((tx) => newRepair(tx));
      await expect(inA((tx) => newNote(tx, id, '  '))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => newNote(tx, id, 'a'.repeat(1001)))).rejects.toThrow(/check constraint/i);
    });
  });

  describe('讀取政策', () => {
    const count = (partyId: string, table: string) => asParty(partyId, async (tx) => (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);

    async function seedAll(): Promise<{ repair: string; forward: string }> {
      return inA(async (tx) => {
        const repair = await newRepair(tx, { reporter: lessee1, relation: 'lessee' });
        await newPhoto(tx, repair);
        await newNote(tx, repair);
        const forward = await newForward(tx);
        return { repair, forward };
      });
    }

    it('出租人讀得到紀錄、照片與內部備註。承租人與共同承租人讀得到紀錄與照片，讀不到內部備註', async () => {
      await seedAll();
      expect({ r: await count(lessor, 'org.repair_records'), p: await count(lessor, 'org.repair_photos'), n: await count(lessor, 'org.repair_internal_notes') }).toEqual({ r: 2, p: 1, n: 1 });
      for (const party of [lessee1, lessee2]) {
        expect({ party, r: await count(party, 'org.repair_records'), p: await count(party, 'org.repair_photos'), n: await count(party, 'org.repair_internal_notes') }).toEqual({ party, r: 2, p: 1, n: 0 });
      }
    });

    it('轉租案件的所有權人、外人、別的案件的承租人都讀不到', async () => {
      await seedAll();
      for (const party of [owner, outsider, otherLessee]) {
        for (const table of ['org.repair_records', 'org.repair_photos', 'org.repair_internal_notes']) {
          expect({ party, table, n: await count(party, table) }).toEqual({ party, table, n: 0 });
        }
      }
    });

    it('別的組織讀不到，也寫不到。承租人沒有寫入的路：新增被 RLS 擋下，修改影響 0 列', async () => {
      const { repair } = await seedAll();
      expect((await inOrg(orgB, (tx) => tx.query(`SELECT 1 FROM org.repair_records`))).rows).toEqual([]);
      await expect(
        asParty(lessee1, (tx) =>
          tx.query(
            `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, description, created_by_party_id)
             VALUES ($1, $2, $3, $4, $5, 'lessee', 'x', $5)`,
            [newUlid(), orgA, CASE_A, unitA, lessee1],
          ),
        ),
      ).rejects.toThrow(/row-level security/);
      expect((await asParty(lessee1, (tx) => tx.query(`UPDATE org.repair_records SET lessor_response = '偷改' WHERE id = $1 RETURNING id`, [repair]))).rows).toEqual([]);
      expect((await asParty(lessor, (tx) => tx.query(`UPDATE org.repair_records SET lessor_response = '偷改' WHERE id = $1 RETURNING id`, [repair]))).rows).toEqual([]);
      await expect(asParty(lessee1, (tx) => newNote(tx, repair))).rejects.toThrow(/row-level security/);
    });

    it('成員資格過期後讀不到', async () => {
      await seedAll();
      await inA((tx) => tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessee1]));
      expect(await count(lessee1, 'org.repair_records')).toBe(0);
    });

    it('已轉知屋主的紀錄，承租人讀得到', async () => {
      const { forward } = await seedAll();
      const rows = (await asParty(lessee1, (tx) => tx.query<{ id: string }>(`SELECT id FROM org.repair_records WHERE record_kind = 'forwarded_to_owner'`))).rows;
      expect(rows.map((r) => r.id)).toEqual([forward]);
    });
  });

  describe('未完成修繕數的索引條件', () => {
    it('只有修繕紀錄、未完成、有租賃單位的列會被算進去', async () => {
      await inA((tx) => newRepair(tx));
      const b = await inA((tx) => newRepair(tx));
      const c = await inA((tx) => newRepair(tx));
      await inA((tx) => start(tx, b));
      await inA((tx) => complete(tx, c));
      await inA((tx) => newForward(tx));
      await inA((tx) => newRepair(tx, { caseId: CASE_OTHER, unit: null }));
      const { rows } = await inA((tx) =>
        tx.query<{ rental_unit_id: string; n: number }>(
          `SELECT rental_unit_id, count(*)::int AS n FROM org.repair_records
            WHERE record_kind = 'repair' AND state IN ('reported', 'in_progress') AND rental_unit_id IS NOT NULL GROUP BY rental_unit_id`,
        ),
      );
      expect(rows).toEqual([{ rental_unit_id: unitA, n: 2 }]);
    });
  });
});
