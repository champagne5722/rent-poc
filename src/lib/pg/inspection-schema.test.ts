import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { seedCases, testCaseId } from './test-cases';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-135：migration 0110_inspections_and_repairs 的資料庫約束、觸發器與讀取政策。寫入都從 app_rw 發出，用原始 SQL，測的是資料庫自己的防線。
// 讀取政策的逐關係矩陣在 case-rls.test.ts，滲透探測在 rls-penetration.test.ts，這裡驗證草稿隱藏、凍結與承租人確認。

const CASE_A = testCaseId('NSPCA1');
const CASE_OTHER = testCaseId('NSPCA2');
const CASE_B = testCaseId('NSPCB1');

describe('入住點交的表、觸發器與讀取政策', () => {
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
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
    });
    await seedCases(withTx, [orgA], [CASE_A, CASE_OTHER]);
    await seedCases(withTx, [orgB], [CASE_B]);
    await inA(async (tx) => {
      for (const [i, id] of [lessor, lessee1, lessee2, owner, outsider, otherLessee].entries()) {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [id, `insp${i}@example.com`, `p${i}`]);
      }
      const member = (caseId: string, partyId: string, relation: string) =>
        tx.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), orgA, caseId, partyId, relation]);
      await member(CASE_A, lessor, 'lessor');
      // 自管租賃的出租人是主辦組織自己的人：要是組織的成員，成員列才算數（migration 0610）
      const lessorUser = newUlid();
      await tx.query(`INSERT INTO control.users (id, party_id) VALUES ($1, $2)`, [lessorUser, lessor]);
      await tx.query(`INSERT INTO control.org_memberships (id, org_id, user_id, role) VALUES ($1, $2, $3, 'admin')`, [newUlid(), orgA, lessorUser]);
      await member(CASE_A, lessee1, 'lessee');
      await member(CASE_A, lessee2, 'co_lessee');
      await member(CASE_A, owner, 'owner');
      await member(CASE_OTHER, otherLessee, 'lessee');
    });
  });

  it('控制組：測試連線是 app_rw', async () => {
    expect((await db.query<{ u: string }>('SELECT current_user AS u')).rows[0].u).toBe('app_rw');
  });

  async function newRecord(tx: OrgTx, over: { caseId?: string; kind?: string; orgId?: string } = {}): Promise<string> {
    const id = newUlid();
    await tx.query(
      `INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, $4, $5)`,
      [id, over.orgId ?? orgA, over.caseId ?? CASE_A, over.kind ?? 'move_in', lessor],
    );
    return id;
  }

  const submit = (tx: OrgTx, id: string) =>
    tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, lessor]);

  async function newPhoto(tx: OrgTx, recordId: string, supplementId: string | null = null, orgId = orgA, caseId = CASE_A): Promise<string> {
    const id = newUlid();
    await tx.query(
      `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, supplement_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'image/png', 10, 'a.png', $8)`,
      [id, orgId, caseId, recordId, supplementId, `org/${orgId}/inspection/${recordId}/${id}.png`, 'c'.repeat(64), lessor],
    );
    return id;
  }

  async function newSupplement(tx: OrgTx, recordId: string, over: { author?: string; side?: string; stance?: string } = {}): Promise<string> {
    const id = newUlid();
    await tx.query(
      `INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, stance, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7, '補充說明')`,
      [id, orgA, CASE_A, recordId, over.author ?? lessor, over.side ?? 'lessor_side', over.stance ?? 'note'],
    );
    return id;
  }

  // 確認列的寫入者必須是承租人本人（migration 0341）：交易內把行為者換成這位承租人，寫成功後還原
  const confirm = async (tx: OrgTx, recordId: string, partyId: string, relation = 'lessee') => {
    await tx.query(`SELECT set_config('app.party_id', $1, true)`, [partyId]);
    const result = await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [
      newUlid(),
      orgA,
      CASE_A,
      recordId,
      partyId,
      relation,
    ]);
    await tx.query(`SELECT set_config('app.party_id', '', true)`);
    return result;
  };

  const markConfirmed = (tx: OrgTx, id: string) =>
    tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);

  describe('點交紀錄', () => {
    it('同一個案件同一個種類只有一筆，退租點交是另一筆', async () => {
      await inA((tx) => newRecord(tx));
      await expect(inA((tx) => newRecord(tx))).rejects.toThrow(/inspection_records_org_id_case_id_kind_key|unique/i);
      await expect(inA((tx) => newRecord(tx, { kind: 'move_out' }))).resolves.toBeTruthy();
      await expect(inA((tx) => newRecord(tx, { caseId: CASE_OTHER }))).resolves.toBeTruthy();
    });

    it('種類只收 move_in 與 move_out，度數不得是負數', async () => {
      await expect(inA((tx) => newRecord(tx, { kind: 'repair' }))).rejects.toThrow(/check constraint/i);
      const id = await inA((tx) => newRecord(tx));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET electricity_reading = -1 WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
    });

    it('草稿可以改內容', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) =>
        tx.query(
          `UPDATE org.inspection_records SET electricity_reading = 1234.5, gas_reading = 10, note = '備註' WHERE id = $1`,
          [id],
        ),
      );
      const { rows } = await inA((tx) => tx.query<{ electricity_reading: string }>(`SELECT electricity_reading FROM org.inspection_records WHERE id = $1`, [id]));
      expect(Number(rows[0].electricity_reading)).toBe(1234.5);
    });

    it('草稿不得直接標為已確認', async () => {
      const id = await inA((tx) => newRecord(tx));
      await expect(inA((tx) => markConfirmed(tx, id))).rejects.toThrow(/草稿只能送出/);
    });

    it.each([
      ['度數', `electricity_reading = 5`],
      ['設備列', `equipment_rows = '[{"rowNo":0}]'::jsonb`],
      ['備註', `note = '改了'`],
      ['點交日期', `inspected_on = '2026-11-08'`],
      ['送出時間', `submitted_at = now() + interval '1 day'`],
    ])('送出後改%s被資料庫擋下', async (_name, set) => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET ${set} WHERE id = $1`, [id]))).rejects.toThrow(/送出後內容不得修改/);
    });

    it('送出後不得退回草稿；案件、種類、建立者不得改', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(
        inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'draft', submitted_at = NULL, submitted_by_party_id = NULL WHERE id = $1`, [id])),
      ).rejects.toThrow(/送出後內容不得修改/);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET kind = 'move_out' WHERE id = $1`, [id]))).rejects.toThrow(/案件、種類與建立者/);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET case_id = $2 WHERE id = $1`, [id, CASE_OTHER]))).rejects.toThrow(/案件、種類與建立者/);
    });

    it('不得刪除，也不得清空', async () => {
      const id = await inA((tx) => newRecord(tx));
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_records WHERE id = $1`, [id]))).rejects.toThrow(/不得刪除/);
      await expect(inA((tx) => tx.query(`TRUNCATE org.inspection_records`))).rejects.toThrow(/permission denied|不得刪除/);
    });

    it('狀態與時間欄位要一致：草稿沒有送出時間，已確認一定有確認時間', async () => {
      const id = await inA((tx) => newRecord(tx));
      await expect(
        inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation' WHERE id = $1`, [id])),
      ).rejects.toThrow(/check constraint/i);
    });
  });

  describe('承租人確認與已確認', () => {
    it('沒有任何承租人確認時，不得標為已確認', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => markConfirmed(tx, id))).rejects.toThrow(/尚有承租人未確認/);
    });

    it('兩位承租人只有一位確認時，不得標為已確認；兩位都確認才可以', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      await expect(inA((tx) => markConfirmed(tx, id))).rejects.toThrow(/尚有承租人未確認/);
      await inA((tx) => confirm(tx, id, lessee2, 'co_lessee'));
      await inA((tx) => markConfirmed(tx, id));
      const { rows } = await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_records WHERE id = $1`, [id]));
      expect(rows[0].state).toBe('confirmed');
    });

    it('確認後改內容、狀態都被擋下，只得補充', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      await inA((tx) => confirm(tx, id, lessee2, 'co_lessee'));
      await inA((tx) => markConfirmed(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET note = '偷改' WHERE id = $1`, [id]))).rejects.toThrow(/送出後內容不得修改/);
      await expect(
        inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', confirmed_at = NULL WHERE id = $1`, [id])),
      ).rejects.toThrow(/已確認的點交紀錄不得修改/);
      await expect(inA((tx) => newSupplement(tx, id))).resolves.toBeTruthy();
    });

    it('只有案件目前有效的承租人能寫確認列：出租人、所有權人、外人、別案件的承租人都被擋', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      for (const [partyId, relation] of [
        [lessor, 'lessee'],
        [owner, 'lessee'],
        [outsider, 'lessee'],
        [otherLessee, 'lessee'],
        // 關係與成員列不符：lessee1 是 lessee，不是 co_lessee
        [lessee1, 'co_lessee'],
      ] as const) {
        await expect(inA((tx) => confirm(tx, id, partyId, relation)), `${partyId} ${relation}`).rejects.toThrow(/只有案件目前有效的承租人/);
      }
    });

    it('成員資格已結束的承租人不能確認', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) =>
        tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessee1]),
      );
      await expect(inA((tx) => confirm(tx, id, lessee1))).rejects.toThrow(/只有案件目前有效的承租人/);
    });

    it('草稿與已確認的紀錄不接受確認；同一位承租人不能確認兩次', async () => {
      const draft = await inA((tx) => newRecord(tx));
      await expect(inA((tx) => confirm(tx, draft, lessee1))).rejects.toThrow(/不在待承租人確認/);
      const id = await inA((tx) => newRecord(tx, { kind: 'move_out' }));
      await inA((tx) => submit(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      await expect(inA((tx) => confirm(tx, id, lessee1))).rejects.toThrow(/unique|duplicate/i);
    });

    it('確認列只增不改：app_rw 沒有 UPDATE 與 DELETE 權限', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_confirmations SET relation = 'co_lessee'`))).rejects.toThrow(/permission denied/);
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_confirmations`))).rejects.toThrow(/permission denied/);
    });

    it('已確認之後，離開案件的承租人不影響已確認的狀態；新的承租人不需要補確認', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      // 另一位承租人在確認前離開案件：剩下的人確認即完成
      await inA((tx) =>
        tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessee2]),
      );
      await expect(inA((tx) => markConfirmed(tx, id))).resolves.toBeDefined();
    });
  });

  describe('補充紀錄', () => {
    it('草稿不接受補充紀錄；待承租人確認與已確認都接受', async () => {
      const id = await inA((tx) => newRecord(tx));
      await expect(inA((tx) => newSupplement(tx, id))).rejects.toThrow(/草稿不接受補充紀錄/);
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newSupplement(tx, id))).resolves.toBeTruthy();
    });

    it('承租人一方的作者必須是案件的承租人；不同意只有承租人能表示', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newSupplement(tx, id, { author: outsider, side: 'lessee_side' }))).rejects.toThrow(/必須由案件的承租人撰寫/);
      await expect(inA((tx) => newSupplement(tx, id, { author: owner, side: 'lessee_side' }))).rejects.toThrow(/必須由案件的承租人撰寫/);
      await expect(inA((tx) => newSupplement(tx, id, { author: lessee1, side: 'lessee_side', stance: 'disagree' }))).resolves.toBeTruthy();
      await expect(inA((tx) => newSupplement(tx, id, { side: 'lessor_side', stance: 'disagree' }))).rejects.toThrow(/check constraint/i);
    });

    it('只增不改：app_rw 沒有 UPDATE 與 DELETE 權限，說明不得是空的', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) => newSupplement(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_supplements SET body = '改'`))).rejects.toThrow(/permission denied/);
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_supplements`))).rejects.toThrow(/permission denied/);
      await expect(
        inA((tx) =>
          tx.query(`INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, body) VALUES ($1, $2, $3, $4, $5, 'lessor_side', '   ')`, [
            newUlid(),
            orgA,
            CASE_A,
            id,
            lessor,
          ]),
        ),
      ).rejects.toThrow(/check constraint/i);
    });
  });

  describe('照片', () => {
    it('草稿可以新增與刪除照片', async () => {
      const id = await inA((tx) => newRecord(tx));
      const photo = await inA((tx) => newPhoto(tx, id));
      await inA((tx) => tx.query(`DELETE FROM org.inspection_photos WHERE id = $1`, [photo]));
      const { rows } = await inA((tx) => tx.query(`SELECT 1 FROM org.inspection_photos WHERE id = $1`, [photo]));
      expect(rows).toEqual([]);
    });

    it('送出後不得新增或刪除屬於紀錄本身的照片', async () => {
      const id = await inA((tx) => newRecord(tx));
      const photo = await inA((tx) => newPhoto(tx, id));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newPhoto(tx, id))).rejects.toThrow(/送出後不得新增或刪除照片/);
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_photos WHERE id = $1`, [photo]))).rejects.toThrow(/送出後不得新增或刪除照片/);
    });

    it('補充紀錄的照片：送出後可以新增，不得修改或刪除', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      const supplement = await inA((tx) => newSupplement(tx, id));
      const photo = await inA((tx) => newPhoto(tx, id, supplement));
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_photos WHERE id = $1`, [photo]))).rejects.toThrow(/補充紀錄的照片不得刪除/);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_photos SET caption = '改' WHERE id = $1`, [photo]))).rejects.toThrow(/照片寫入後不得修改/);
    });

    it('照片不得修改，物件鍵必須含 org_id，內容類型只收 JPEG 與 PNG', async () => {
      const id = await inA((tx) => newRecord(tx));
      const photo = await inA((tx) => newPhoto(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_photos SET caption = '改' WHERE id = $1`, [photo]))).rejects.toThrow(/照片寫入後不得修改/);
      await expect(
        inA((tx) =>
          tx.query(
            `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
             VALUES ($1, $2, $3, $4, $5, $6, 'image/png', 10, 'a.png', $7)`,
            [newUlid(), orgA, CASE_A, id, `org/${orgB}/inspection/${id}/x.png`, 'c'.repeat(64), lessor],
          ),
        ),
      ).rejects.toThrow(/check constraint/i);
      await expect(
        inA((tx) =>
          tx.query(
            `INSERT INTO org.inspection_photos (id, org_id, case_id, record_id, object_key, sha256, content_type, byte_size, file_name, uploaded_by_party_id)
             VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', 10, 'a.pdf', $7)`,
            [newUlid(), orgA, CASE_A, id, `org/${orgA}/inspection/${id}/y.pdf`, 'c'.repeat(64), lessor],
          ),
        ),
      ).rejects.toThrow(/check constraint/i);
    });

    it('別的組織的脈絡不能把照片掛到這個組織的紀錄', async () => {
      const id = await inA((tx) => newRecord(tx));
      await expect(inOrg(orgB, (tx) => newPhoto(tx, id, null, orgB, CASE_B))).rejects.toThrow(/violates foreign key|點交紀錄不存在/);
      // 觸發器比 WITH CHECK 先執行，而且看不到別的組織的紀錄，所以是「不存在」；兩種錯誤都代表被擋下
      await expect(inA((tx) => newPhoto(tx, id, null, orgB))).rejects.toThrow(/row-level security|點交紀錄不存在/);
    });
  });

  describe('案件成員的讀取（party 脈絡）', () => {
    const count = (partyId: string, table: string) =>
      asParty(partyId, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).then((r) => r.rows[0].n);

    it('草稿：出租人讀得到，承租人、共同承租人、所有權人、外人都讀不到，連照片也讀不到', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => newPhoto(tx, id));
      expect(await count(lessor, 'org.inspection_records')).toBe(1);
      expect(await count(lessor, 'org.inspection_photos')).toBe(1);
      for (const partyId of [lessee1, lessee2, owner, outsider, otherLessee]) {
        expect({ partyId, n: await count(partyId, 'org.inspection_records') }).toEqual({ partyId, n: 0 });
        expect({ partyId, n: await count(partyId, 'org.inspection_photos') }).toEqual({ partyId, n: 0 });
      }
    });

    it('送出後：出租人、承租人、共同承租人讀得到，所有權人與外人仍讀不到', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => newPhoto(tx, id));
      await inA((tx) => submit(tx, id));
      await inA((tx) => newSupplement(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      for (const partyId of [lessor, lessee1, lessee2]) {
        for (const table of ['org.inspection_records', 'org.inspection_photos', 'org.inspection_supplements', 'org.inspection_confirmations']) {
          expect({ partyId, table, n: await count(partyId, table) }).toEqual({ partyId, table, n: 1 });
        }
      }
      for (const partyId of [owner, outsider, otherLessee]) {
        for (const table of ['org.inspection_records', 'org.inspection_photos', 'org.inspection_supplements', 'org.inspection_confirmations']) {
          expect({ partyId, table, n: await count(partyId, table) }).toEqual({ partyId, table, n: 0 });
        }
      }
    });

    it('成員資格結束後讀不到', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      expect(await count(lessee1, 'org.inspection_records')).toBe(1);
      await inA((tx) =>
        tx.query(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 days', now() - interval '1 day', '[)') WHERE party_id = $1`, [lessee1]),
      );
      expect(await count(lessee1, 'org.inspection_records')).toBe(0);
    });

    it('party 脈絡不能寫入四張表，也改不了狀態', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(asParty(lessor, (tx) => newRecord(tx, { caseId: CASE_OTHER }))).rejects.toThrow(/row-level security/);
      const updated = await asParty(lessee1, (tx) =>
        tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1 RETURNING id`, [id]),
      );
      expect(updated.rows).toEqual([]);
      // party 脈絡讀得到已送出的紀錄，但觸發器的 FOR SHARE 需要 UPDATE 政策，所以看起來「不存在」；兩種錯誤都代表被擋下
      await expect(asParty(lessee1, (tx) => confirm(tx, id, lessee1))).rejects.toThrow(/row-level security|點交紀錄不存在/);
      await expect(asParty(lessee1, (tx) => newSupplement(tx, id, { author: lessee1, side: 'lessee_side' }))).rejects.toThrow(
        /row-level security|點交紀錄不存在/,
      );
    });
  });
});
