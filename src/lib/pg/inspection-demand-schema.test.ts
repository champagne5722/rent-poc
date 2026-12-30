import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { seedCases, testCaseId } from './test-cases';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-136：migration 0110_inspections_and_repairs 的催告表、視為完成的守門與台北日期函式。寫入都從 app_rw 發出，用原始 SQL，測的是資料庫自己的防線。
// 資料庫的「今天」固定在 2026-12-10：app_owner 覆寫 org.inspection_today()，測試不依賴真實時鐘。

const CASE_A = testCaseId('MVQTA1');
const CASE_OTHER = testCaseId('MVQTA2');
const CASE_B = testCaseId('MVQTB1');
const TODAY = '2026-12-10';

describe('退租點交的催告與視為完成', () => {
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

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());

  const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => inOrg(orgA, fn);
  const asParty = <T>(partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'party', partyId }, fn as never) as Promise<T>;

  /** 把資料庫的「今天」固定在某一天。測試專用：正式環境的函式讀系統時間。 */
  const setToday = (date: string) =>
    asRole(db, 'app_owner', () =>
      db.exec(`CREATE OR REPLACE FUNCTION org.inspection_today() RETURNS date LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT DATE '${date}' $$`),
    );

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
    });
    await setToday(TODAY);
    await seedCases(withTx, [orgA], [CASE_A, CASE_OTHER]);
    await seedCases(withTx, [orgB], [CASE_B]);
    await inA(async (tx) => {
      for (const [i, id] of [lessor, lessee1, lessee2, owner, outsider].entries()) {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [id, `mvout${i}@example.com`, `p${i}`]);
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
    });
  });

  async function newRecord(tx: OrgTx, over: { caseId?: string; kind?: string } = {}): Promise<string> {
    const id = newUlid();
    await tx.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, $4, $5)`, [
      id,
      orgA,
      over.caseId ?? CASE_A,
      over.kind ?? 'move_out',
      lessor,
    ]);
    return id;
  }

  const submit = (tx: OrgTx, id: string) =>
    tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, lessor]);

  async function newNotice(
    tx: OrgTx,
    recordId: string,
    over: { noticedOn?: string; deadlineOn?: string; method?: string; content?: string; caseId?: string; orgId?: string } = {},
  ): Promise<string> {
    const id = newUlid();
    await tx.query(
      `INSERT INTO org.inspection_demand_notices (id, org_id, case_id, record_id, noticed_on, deadline_on, method, content, recorded_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, over.orgId ?? orgA, over.caseId ?? CASE_A, recordId, over.noticedOn ?? TODAY, over.deadlineOn ?? '2026-12-15', over.method ?? 'email', over.content ?? '請於期限內會同點交', lessor],
    );
    return id;
  }

  const deem = (tx: OrgTx, recordId: string, noticeId: string) =>
    tx.query(
      `UPDATE org.inspection_records SET state = 'deemed_completed', deemed_completed_at = now(), deemed_by_party_id = $2, deemed_notice_id = $3 WHERE id = $1`,
      [recordId, lessor, noticeId],
    );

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

  /** 送出的退租點交，加一筆催告，所定期限在今天之後。 */
  async function pendingWithNotice(deadlineOn = '2026-12-15', caseId = CASE_A): Promise<{ id: string; noticeId: string }> {
    const id = await inA((tx) => newRecord(tx, { caseId }));
    await inA((tx) => submit(tx, id));
    const noticeId = await inA((tx) => newNotice(tx, id, { deadlineOn, caseId }));
    return { id, noticeId };
  }

  describe('台北日期函式', () => {
    it('預設讀系統時間，格式是日期；測試覆寫後固定', async () => {
      expect((await inA((tx) => tx.query<{ d: string }>(`SELECT to_char(org.inspection_today(), 'YYYY-MM-DD') AS d`))).rows[0].d).toBe(TODAY);
    });
  });

  describe('記催告', () => {
    it('退租點交送出後能記催告，資料庫填記錄時間', async () => {
      const { id } = await pendingWithNotice();
      const { rows } = await inA((tx) => tx.query<{ method: string; created_at: Date }>(`SELECT method, created_at FROM org.inspection_demand_notices WHERE record_id = $1`, [id]));
      expect(rows).toHaveLength(1);
      expect(rows[0].created_at).toBeInstanceOf(Date);
    });

    it.each(['registered_letter', 'email', 'sms', 'other'])('送達方式 %s 可以', async (method) => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newNotice(tx, id, { method }))).resolves.toBeTruthy();
    });

    it('送達方式只收四種，內容不得是空白，也不得超過 2000 字', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newNotice(tx, id, { method: 'phone' }))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => newNotice(tx, id, { content: '   ' }))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => newNotice(tx, id, { content: 'x'.repeat(2001) }))).rejects.toThrow(/check constraint/i);
    });

    it('草稿不能記催告', async () => {
      const id = await inA((tx) => newRecord(tx));
      await expect(inA((tx) => newNotice(tx, id))).rejects.toThrow(/不在待承租人確認/);
    });

    it('入住點交不能記催告', async () => {
      const id = await inA((tx) => newRecord(tx, { kind: 'move_in' }));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newNotice(tx, id))).rejects.toThrow(/只有退租點交能記催告/);
    });

    it('已確認與已視為完成的點交不能再記催告', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await inA((tx) => confirm(tx, id, lessee1));
      await inA((tx) => confirm(tx, id, lessee2, 'co_lessee'));
      await inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]));
      await expect(inA((tx) => newNotice(tx, id))).rejects.toThrow(/不在待承租人確認/);

      const second = await pendingWithNotice('2026-12-15', CASE_OTHER);
      await setToday('2026-12-20');
      await inA((tx) => deem(tx, second.id, second.noticeId));
      await expect(inA((tx) => newNotice(tx, second.id, { noticedOn: '2026-12-20', deadlineOn: '2026-12-30', caseId: CASE_OTHER }))).rejects.toThrow(/不在待承租人確認/);
    });

    it('所定期限必須在催告日之後，也必須在今天之後', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newNotice(tx, id, { noticedOn: TODAY, deadlineOn: TODAY }))).rejects.toThrow(/check constraint|必須在今天之後/i);
      await expect(inA((tx) => newNotice(tx, id, { noticedOn: '2026-12-01', deadlineOn: '2026-12-01' }))).rejects.toThrow(/check constraint|必須在今天之後/i);
      // 期限已過才記：等於事後補一筆沒有經過期間的催告
      await expect(inA((tx) => newNotice(tx, id, { noticedOn: '2026-12-01', deadlineOn: '2026-12-08' }))).rejects.toThrow(/必須在今天之後/);
      await expect(inA((tx) => newNotice(tx, id, { noticedOn: '2026-12-01', deadlineOn: TODAY }))).rejects.toThrow(/必須在今天之後/);
      await expect(inA((tx) => newNotice(tx, id, { noticedOn: '2026-12-01', deadlineOn: '2026-12-11' }))).resolves.toBeTruthy();
    });

    it('催告日不得晚於今天', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inA((tx) => newNotice(tx, id, { noticedOn: '2026-12-11', deadlineOn: '2026-12-20' }))).rejects.toThrow(/催告日不得晚於今天/);
    });

    it('只增不改，不得刪除，也不得清空', async () => {
      const { noticeId } = await pendingWithNotice();
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_demand_notices SET content = '改' WHERE id = $1`, [noticeId]))).rejects.toThrow(/permission denied/);
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_demand_notices WHERE id = $1`, [noticeId]))).rejects.toThrow(/permission denied/);
      await expect(inA((tx) => tx.query(`TRUNCATE org.inspection_demand_notices`))).rejects.toThrow(/permission denied/);
    });

    it('別的組織的脈絡不能把催告掛到這個組織的紀錄', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(inOrg(orgB, (tx) => newNotice(tx, id, { orgId: orgB, caseId: CASE_B }))).rejects.toThrow(/violates foreign key|點交紀錄不存在/);
      await expect(inA((tx) => newNotice(tx, id, { orgId: orgB }))).rejects.toThrow(/row-level security|點交紀錄不存在/);
    });
  });

  describe('標記視為完成', () => {
    it('所定期限還沒屆至：期限當天也不行', async () => {
      const { id, noticeId } = await pendingWithNotice('2026-12-15');
      await expect(inA((tx) => deem(tx, id, noticeId))).rejects.toThrow(/還沒屆至/);
      await setToday('2026-12-14');
      await expect(inA((tx) => deem(tx, id, noticeId))).rejects.toThrow(/還沒屆至/);
      await setToday('2026-12-15');
      await expect(inA((tx) => deem(tx, id, noticeId))).rejects.toThrow(/還沒屆至/);
    });

    it('所定期限過了之後可以，狀態與依據的催告一起記下', async () => {
      const { id, noticeId } = await pendingWithNotice('2026-12-15');
      await setToday('2026-12-16');
      await inA((tx) => deem(tx, id, noticeId));
      const { rows } = await inA((tx) =>
        tx.query<{ state: string; deemed_notice_id: string; confirmed_at: Date | null; deemed_by_party_id: string }>(
          `SELECT state, deemed_notice_id, confirmed_at, deemed_by_party_id FROM org.inspection_records WHERE id = $1`,
          [id],
        ),
      );
      expect(rows[0]).toMatchObject({ state: 'deemed_completed', deemed_notice_id: noticeId, confirmed_at: null, deemed_by_party_id: lessor });
    });

    it('沒有催告就不能視為完成，也不能亂指一筆催告', async () => {
      const id = await inA((tx) => newRecord(tx));
      await inA((tx) => submit(tx, id));
      await expect(
        inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'deemed_completed', deemed_completed_at = now(), deemed_by_party_id = $2 WHERE id = $1`, [id, lessor])),
      ).rejects.toThrow(/check constraint|必須記下依據的催告/i);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'deemed_completed' WHERE id = $1`, [id]))).rejects.toThrow(
        /check constraint|必須記下依據的催告/i,
      );
      // 依據的催告不存在
      await expect(inA((tx) => deem(tx, id, newUlid()))).rejects.toThrow(/violates foreign key|不屬於這份點交紀錄/);
      // 依據的催告屬於別的點交紀錄
      const other = await inA((tx) => newRecord(tx, { caseId: CASE_OTHER }));
      await inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [other, lessor]));
      const foreign = await inA((tx) => newNotice(tx, other, { caseId: CASE_OTHER }));
      await setToday('2026-12-30');
      await expect(inA((tx) => deem(tx, id, foreign))).rejects.toThrow(/不屬於這份點交紀錄/);
    });

    it('依據的催告必須是所定期限最晚的那一筆', async () => {
      const { id, noticeId: first } = await pendingWithNotice('2026-12-15');
      const second = await inA((tx) => newNotice(tx, id, { deadlineOn: '2026-12-25', content: '延長期限' }));
      await setToday('2026-12-20');
      // 第一筆期限已過，但第二筆還沒到
      await expect(inA((tx) => deem(tx, id, first))).rejects.toThrow(/所定期限更晚/);
      await expect(inA((tx) => deem(tx, id, second))).rejects.toThrow(/還沒屆至/);
      await setToday('2026-12-26');
      await inA((tx) => deem(tx, id, second));
    });

    it('入住點交不能視為完成', async () => {
      const id = await inA((tx) => newRecord(tx, { kind: 'move_in' }));
      await inA((tx) => submit(tx, id));
      // 入住點交記不了催告，所以拿別的退租點交的催告來指也不行
      const { noticeId } = await pendingWithNotice();
      await setToday('2026-12-30');
      await expect(inA((tx) => deem(tx, id, noticeId))).rejects.toThrow(/只有退租點交能標記視為完成|check constraint/i);
    });

    it('草稿不能直接視為完成', async () => {
      const { noticeId } = await pendingWithNotice();
      const draft = await inA((tx) => newRecord(tx, { caseId: CASE_OTHER }));
      await setToday('2026-12-30');
      await expect(inA((tx) => deem(tx, draft, noticeId))).rejects.toThrow(/草稿只能送出/);
    });

    it('全部承租人都確認之後，不能標記視為完成', async () => {
      const { id, noticeId } = await pendingWithNotice();
      await inA((tx) => confirm(tx, id, lessee1));
      await inA((tx) => confirm(tx, id, lessee2, 'co_lessee'));
      await setToday('2026-12-30');
      await expect(inA((tx) => deem(tx, id, noticeId))).rejects.toThrow(/全部承租人已確認/);
    });

    it('只有一位承租人確認時，期限過了仍能標記視為完成', async () => {
      const { id, noticeId } = await pendingWithNotice();
      await inA((tx) => confirm(tx, id, lessee1));
      await setToday('2026-12-30');
      await inA((tx) => deem(tx, id, noticeId));
    });

    it('視為完成不得同時標為已確認，確認也不能改成視為完成的紀錄', async () => {
      const { id, noticeId } = await pendingWithNotice();
      await setToday('2026-12-30');
      await expect(
        inA((tx) =>
          tx.query(
            `UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now(), deemed_completed_at = now(), deemed_by_party_id = $2, deemed_notice_id = $3 WHERE id = $1`,
            [id, lessor, noticeId],
          ),
        ),
      ).rejects.toThrow(/check constraint|不得同時記錄/i);
      await inA((tx) => deem(tx, id, noticeId));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]))).rejects.toThrow(
        /已確認的點交紀錄不得修改|check constraint/i,
      );
    });

    it('待確認時不能單獨寫入視為完成的欄位', async () => {
      const { id, noticeId } = await pendingWithNotice();
      await expect(
        inA((tx) => tx.query(`UPDATE org.inspection_records SET deemed_completed_at = now(), deemed_by_party_id = $2, deemed_notice_id = $3 WHERE id = $1`, [id, lessor, noticeId])),
      ).rejects.toThrow(/check constraint|只有標記視為完成/i);
    });

    it('視為完成之後：內容、狀態、依據都凍結，承租人不能再確認，補充紀錄仍可以', async () => {
      const { id, noticeId } = await pendingWithNotice();
      await setToday('2026-12-30');
      await inA((tx) => deem(tx, id, noticeId));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET note = '偷改' WHERE id = $1`, [id]))).rejects.toThrow(/送出後內容不得修改/);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation' WHERE id = $1`, [id]))).rejects.toThrow(/不得修改|check constraint/i);
      await expect(
        inA((tx) => tx.query(`UPDATE org.inspection_records SET deemed_completed_at = now() - interval '1 day' WHERE id = $1`, [id])),
      ).rejects.toThrow(/不得修改/);
      await expect(inA((tx) => confirm(tx, id, lessee1))).rejects.toThrow(/不在待承租人確認/);
      await inA((tx) =>
        tx.query(
          `INSERT INTO org.inspection_supplements (id, org_id, case_id, record_id, author_party_id, author_side, stance, body)
           VALUES ($1, $2, $3, $4, $5, 'lessee_side', 'disagree', '我不同意')`,
          [newUlid(), orgA, CASE_A, id, lessee1],
        ),
      );
    });

    it('不得刪除催告的依據：外鍵與只增不改一起擋', async () => {
      const { noticeId } = await pendingWithNotice();
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_demand_notices WHERE id = $1`, [noticeId]))).rejects.toThrow(/permission denied/);
    });
  });

  describe('案件成員的讀取（party 脈絡）', () => {
    const count = (partyId: string) =>
      asParty(partyId, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_demand_notices`)).then((r) => r.rows[0].n);

    it('出租人、承租人、共同承租人讀得到催告，所有權人與外人讀不到', async () => {
      await pendingWithNotice();
      for (const partyId of [lessor, lessee1, lessee2]) expect({ partyId, n: await count(partyId) }).toEqual({ partyId, n: 1 });
      for (const partyId of [owner, outsider]) expect({ partyId, n: await count(partyId) }).toEqual({ partyId, n: 0 });
    });

    it('別的組織的脈絡讀不到', async () => {
      await pendingWithNotice();
      const { rows } = await inOrg(orgB, (tx) => tx.query(`SELECT 1 FROM org.inspection_demand_notices`));
      expect(rows).toEqual([]);
    });

    it('party 脈絡不能寫入催告，也不能標記視為完成', async () => {
      const { id, noticeId } = await pendingWithNotice();
      await expect(asParty(lessor, (tx) => newNotice(tx, id))).rejects.toThrow(/row-level security|點交紀錄不存在/);
      await setToday('2026-12-30');
      const updated = await asParty(lessee1, (tx) =>
        tx.query(
          `UPDATE org.inspection_records SET state = 'deemed_completed', deemed_completed_at = now(), deemed_by_party_id = $2, deemed_notice_id = $3 WHERE id = $1 RETURNING id`,
          [id, lessee1, noticeId],
        ),
      );
      expect(updated.rows).toEqual([]);
    });
  });
});
