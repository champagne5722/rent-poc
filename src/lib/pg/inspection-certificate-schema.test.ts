import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { seedCases, testCaseId } from './test-cases';
import { asRole, createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-138 段二：migration 0110_inspections_and_repairs 的點交證明表。寫入都從 app_rw 發出，用原始 SQL，測的是資料庫自己的防線：
// 插入條件、狀態機、內容快照凍結、同時只有一列有效的證明、讀取政策（承租人看不到還沒送簽的）。
// 簽章紀錄與失效紀錄的形狀與外鍵在 signature-subject-certificate.test.ts，滲透探測在 rls-penetration.test.ts。

const CASE_A = testCaseId('CRTCA1');
const CASE_OTHER = testCaseId('CRTCA2');
const CASE_B = testCaseId('CRTCB1');

describe('點交證明的表、觸發器與讀取政策', () => {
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
  let recordId: string;

  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());

  const inOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId }, fn);
  const inA = <T>(fn: (tx: OrgTx) => Promise<T>) => inOrg(orgA, fn);
  const asParty = <T>(partyId: string, fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'party', partyId }, fn as never) as Promise<T>;

  async function newRecord(tx: OrgTx, opts: { caseId?: string; kind?: string; orgId?: string; state?: 'draft' | 'pending' | 'confirmed' } = {}): Promise<string> {
    const id = newUlid();
    const orgId = opts.orgId ?? orgA;
    const caseId = opts.caseId ?? CASE_A;
    await tx.query(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, created_by_party_id) VALUES ($1, $2, $3, $4, $5)`, [id, orgId, caseId, opts.kind ?? 'move_in', lessor]);
    const state = opts.state ?? 'confirmed';
    if (state === 'draft') return id;
    await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, lessor]);
    if (state === 'pending') return id;
    for (const [party, relation] of [[lessee1, 'lessee'], [lessee2, 'co_lessee']] as const) {
      await tx.query(`SELECT set_config('app.party_id', $1, true)`, [party]); // 寫入者必須是承租人本人（0341）
      await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, $6)`, [newUlid(), orgId, caseId, id, party, relation]);
      await tx.query(`SELECT set_config('app.party_id', '', true)`);
    }
    await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
    return id;
  }

  async function newCertificate(tx: OrgTx, inspectionId: string, over: { kind?: string; orgId?: string; caseId?: string; state?: string } = {}): Promise<string> {
    const id = newUlid();
    await tx.query(
      `INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, state, content, content_sha256, generated_by_party_id)
       VALUES ($1, $2, $3, $4, $5, $6, '{"version":1}'::jsonb, $7, $8)`,
      [id, over.orgId ?? orgA, over.caseId ?? CASE_A, inspectionId, over.kind ?? 'move_in', over.state ?? 'generated', 'd'.repeat(64), lessor],
    );
    return id;
  }

  const send = (tx: OrgTx, id: string) => tx.query(`UPDATE org.inspection_certificates SET state = 'signing', sent_at = now(), rule_id = 'handover_certificate.managed', rule_version = 3 WHERE id = $1`, [id]);
  const complete = (tx: OrgTx, id: string) => tx.query(`UPDATE org.inspection_certificates SET state = 'completed', completed_at = now() WHERE id = $1`, [id]);
  const lapse = (tx: OrgTx, id: string, reason: string) =>
    tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapse_reason = $2, lapsed_at = now() WHERE id = $1`, [id, reason]);
  const stateOf = async (id: string) => (await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_certificates WHERE id = $1`, [id]))).rows[0].state;

  beforeEach(async () => {
    db = await testDb.fresh();
    withTx = createWithTx(pgliteDriver(db));
    await asRole(db, 'app_owner', async () => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'A'), ($2, 'B')`, [orgA, orgB]);
    });
    await seedCases(withTx, [orgA], [CASE_A, CASE_OTHER]);
    await seedCases(withTx, [orgB], [CASE_B]);
    await inA(async (tx) => {
      for (const [i, id] of [lessor, lessee1, lessee2, owner, outsider].entries()) {
        await tx.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, $3)`, [id, `cert${i}@example.com`, `p${i}`]);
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
      recordId = await newRecord(tx);
    });
  });

  it('控制組：測試連線是 app_rw', async () => {
    expect((await db.query<{ u: string }>('SELECT current_user AS u')).rows[0].u).toBe('app_rw');
  });

  describe('插入', () => {
    it('從已確認的點交紀錄產出，初始狀態是 generated', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      expect(await stateOf(id)).toBe('generated');
    });

    it('點交紀錄還在草稿或待承租人確認時不能產出', async () => {
      const draft = await inA((tx) => newRecord(tx, { caseId: CASE_OTHER, state: 'draft' }));
      await expect(inA((tx) => newCertificate(tx, draft, { caseId: CASE_OTHER }))).rejects.toThrow(/尚未完成確認，不能產出點交證明/);
      const pending = await inA((tx) => newRecord(tx, { kind: 'move_out', state: 'pending' }));
      await expect(inA((tx) => newCertificate(tx, pending, { kind: 'move_out' }))).rejects.toThrow(/尚未完成確認，不能產出點交證明/);
    });

    it('種類必須與點交紀錄相同；入住與退租點交各自能產出', async () => {
      await expect(inA((tx) => newCertificate(tx, recordId, { kind: 'move_out' }))).rejects.toThrow(/種類必須與點交紀錄相同/);
      const moveOut = await inA((tx) => newRecord(tx, { kind: 'move_out' }));
      await expect(inA((tx) => newCertificate(tx, moveOut, { kind: 'move_out' }))).resolves.toBeTruthy();
    });

    it('初始狀態只能是 generated', async () => {
      await expect(inA((tx) => newCertificate(tx, recordId, { state: 'signing' }))).rejects.toThrow(/必須從已產出的狀態開始|check constraint/i);
      await expect(inA((tx) => newCertificate(tx, recordId, { state: 'completed' }))).rejects.toThrow(/必須從已產出的狀態開始|check constraint/i);
    });

    it('案件必須是點交紀錄的案件：複合外鍵擋下', async () => {
      await expect(inA((tx) => newCertificate(tx, recordId, { caseId: CASE_OTHER }))).rejects.toThrow(/foreign key|點交紀錄不存在/i);
    });

    it('點交紀錄必須是同一個組織的：別的組織的紀錄擋下', async () => {
      const recordB = await inOrg(orgB, (tx) => newRecord(tx, { orgId: orgB, caseId: CASE_B, state: 'draft' }));
      await expect(inA((tx) => newCertificate(tx, recordB, { caseId: CASE_B }))).rejects.toThrow(/row-level security|foreign key|點交紀錄不存在/i);
    });

    it('寫入別的組織：RLS 的 WITH CHECK 擋下', async () => {
      await expect(inA((tx) => newCertificate(tx, recordId, { orgId: orgB }))).rejects.toThrow(/row-level security|點交紀錄不存在/);
    });

    it('內容必須是 JSON 物件，雜湊必須是 64 位小寫十六進位', async () => {
      await expect(
        inA((tx) =>
          tx.query(`INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id) VALUES ($1, $2, $3, $4, 'move_in', '[]'::jsonb, $5, $6)`, [newUlid(), orgA, CASE_A, recordId, 'd'.repeat(64), lessor]),
        ),
      ).rejects.toThrow(/check constraint/i);
      await expect(
        inA((tx) =>
          tx.query(`INSERT INTO org.inspection_certificates (id, org_id, case_id, inspection_id, kind, content, content_sha256, generated_by_party_id) VALUES ($1, $2, $3, $4, 'move_in', '{}'::jsonb, $5, $6)`, [newUlid(), orgA, CASE_A, recordId, 'D'.repeat(64), lessor]),
        ),
      ).rejects.toThrow(/check constraint/i);
    });
  });

  describe('同一筆點交紀錄同時只有一列有效的證明', () => {
    it('已有有效的證明時，再產出一列被唯一索引擋下', async () => {
      await inA((tx) => newCertificate(tx, recordId));
      await expect(inA((tx) => newCertificate(tx, recordId))).rejects.toThrow(/inspection_certificates_one_live|unique|duplicate/i);
    });

    it('簽署中與已完成的證明也算有效', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => send(tx, id));
      await expect(inA((tx) => newCertificate(tx, recordId))).rejects.toThrow(/unique|duplicate/i);
      await inA((tx) => complete(tx, id));
      await expect(inA((tx) => newCertificate(tx, recordId))).rejects.toThrow(/unique|duplicate/i);
    });

    it('失效之後可以重新產出新的一列，舊的列留著（每次產出一列新的證明）', async () => {
      const first = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => send(tx, first));
      await inA((tx) => lapse(tx, first, 'voided'));
      const second = await inA((tx) => newCertificate(tx, recordId));
      expect(second).not.toBe(first);
      const { rows } = await inA((tx) => tx.query<{ state: string }>(`SELECT state FROM org.inspection_certificates WHERE inspection_id = $1 ORDER BY id`, [recordId]));
      expect(rows.map((r) => r.state).sort()).toEqual(['generated', 'lapsed']);
    });

    it('不同的點交紀錄各有自己的證明；兩個組織互不影響', async () => {
      const moveOut = await inA((tx) => newRecord(tx, { kind: 'move_out' }));
      await expect(inA((tx) => newCertificate(tx, recordId))).resolves.toBeTruthy();
      await expect(inA((tx) => newCertificate(tx, moveOut, { kind: 'move_out' }))).resolves.toBeTruthy();
    });
  });

  describe('狀態機與欄位組合', () => {
    it('generated、signing、completed 一路往前，送簽時凍結規則列與版本', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => send(tx, id));
      const { rows } = await inA((tx) => tx.query<{ rule_id: string; rule_version: number }>(`SELECT rule_id, rule_version FROM org.inspection_certificates WHERE id = $1`, [id]));
      expect(rows[0]).toEqual({ rule_id: 'handover_certificate.managed', rule_version: 3 });
      await inA((tx) => complete(tx, id));
      expect(await stateOf(id)).toBe('completed');
    });

    it('不得跳過簽署中：generated 不能直接變 completed', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await expect(inA((tx) => complete(tx, id))).rejects.toThrow(/不得從 generated 變成 completed|check constraint/i);
    });

    it('不得倒退：signing 不能回 generated，completed 與 lapsed 是終態', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => send(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_certificates SET state = 'generated', sent_at = NULL, rule_id = NULL, rule_version = NULL WHERE id = $1`, [id]))).rejects.toThrow(/送簽時凍結|不得從 signing 變成 generated/);
      await inA((tx) => complete(tx, id));
      await expect(inA((tx) => lapse(tx, id, 'voided'))).rejects.toThrow(/不得從 completed 變成 lapsed/);
      const other = await inA((tx) => newRecord(tx, { kind: 'move_out' }));
      const second = await inA((tx) => newCertificate(tx, other, { kind: 'move_out' }));
      await inA((tx) => lapse(tx, second, 'discarded'));
      await expect(inA((tx) => send(tx, second))).rejects.toThrow(/不得從 lapsed 變成 signing/);
    });

    it('欄位組合：送簽的證明必須帶規則列與版本；失效必須有原因；送簽前作廢不得有送出時間，拒簽與撤回必須有', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_certificates SET state = 'signing', sent_at = now() WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_certificates SET state = 'lapsed', lapsed_at = now() WHERE id = $1`, [id]))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => lapse(tx, id, 'declined'))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => lapse(tx, id, 'discarded'))).resolves.toBeDefined();
      const other = await inA((tx) => newRecord(tx, { kind: 'move_out' }));
      const second = await inA((tx) => newCertificate(tx, other, { kind: 'move_out' }));
      await inA((tx) => send(tx, second));
      await expect(inA((tx) => lapse(tx, second, 'discarded'))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => lapse(tx, second, 'expired'))).rejects.toThrow(/check constraint/i);
      await expect(inA((tx) => lapse(tx, second, 'declined'))).resolves.toBeDefined();
    });

    it('狀態沒有變時，其他欄位不得修改', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => send(tx, id));
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_certificates SET rule_version = 4 WHERE id = $1`, [id]))).rejects.toThrow(/送簽時凍結/);
      await expect(inA((tx) => tx.query(`UPDATE org.inspection_certificates SET sent_at = now() - interval '1 day' WHERE id = $1`, [id]))).rejects.toThrow(/送簽時凍結/);
    });
  });

  describe('內容快照凍結', () => {
    it('案件、紀錄、種類、內容、雜湊、產出者與建立時間寫入後不得修改，任何狀態都一樣', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      const update = (set: string, params: unknown[] = []) => inA((tx) => tx.query(`UPDATE org.inspection_certificates SET ${set} WHERE id = $1`, [id, ...params]));
      await expect(update(`content = '{"version":2}'::jsonb`)).rejects.toThrow(/寫入後不得修改/);
      await expect(update('content_sha256 = $2', ['e'.repeat(64)])).rejects.toThrow(/寫入後不得修改/);
      await expect(update('inspection_id = $2', [newUlid()])).rejects.toThrow(/寫入後不得修改|foreign key/i);
      await expect(update(`kind = 'move_out'`)).rejects.toThrow(/寫入後不得修改/);
      await expect(update('generated_by_party_id = $2', [lessee1])).rejects.toThrow(/寫入後不得修改/);
      await expect(update(`created_at = now() - interval '1 day'`)).rejects.toThrow(/寫入後不得修改/);
      await expect(update('case_id = $2', [CASE_OTHER])).rejects.toThrow(/寫入後不得修改|foreign key/i);
      await inA((tx) => send(tx, id));
      await inA((tx) => complete(tx, id));
      await expect(update(`content = '{"version":2}'::jsonb`)).rejects.toThrow(/寫入後不得修改/);
    });

    it('點交證明不得刪除，也不得清空', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await expect(inA((tx) => tx.query(`DELETE FROM org.inspection_certificates WHERE id = $1`, [id]))).rejects.toThrow(/不得刪除或清空/);
      await expect(inA((tx) => tx.query(`TRUNCATE org.inspection_certificates`))).rejects.toThrow(/permission denied/);
    });

    it('別的組織改不到也刪不到：RLS 讓它看不到，0 列', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      const updated = await inOrg(orgB, (tx) => tx.query(`UPDATE org.inspection_certificates SET state = state WHERE id = $1 RETURNING id`, [id]));
      expect(updated.rows).toEqual([]);
      const deleted = await inOrg(orgB, (tx) => tx.query(`DELETE FROM org.inspection_certificates WHERE id = $1 RETURNING id`, [id]));
      expect(deleted.rows).toEqual([]);
    });
  });

  describe('讀取政策', () => {
    const count = (partyId: string) =>
      asParty(partyId, (tx) => tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM org.inspection_certificates`)).then((r) => r.rows[0].n);

    it('出租人讀得到全部，包含尚未送簽的', async () => {
      await inA((tx) => newCertificate(tx, recordId));
      expect(await count(lessor)).toBe(1);
    });

    it('承租人與共同承租人讀不到尚未送簽的證明，送簽之後讀得到，失效後仍讀得到已送簽的', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      expect(await count(lessee1)).toBe(0);
      expect(await count(lessee2)).toBe(0);
      await inA((tx) => send(tx, id));
      expect(await count(lessee1)).toBe(1);
      expect(await count(lessee2)).toBe(1);
      await inA((tx) => lapse(tx, id, 'voided'));
      expect(await count(lessee1)).toBe(1);
    });

    it('送簽前作廢的證明，承租人始終讀不到', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => lapse(tx, id, 'discarded'));
      expect(await count(lessor)).toBe(1);
      expect(await count(lessee1)).toBe(0);
    });

    it('轉租案件的所有權人（owner）與不是成員的人讀不到', async () => {
      const id = await inA((tx) => newCertificate(tx, recordId));
      await inA((tx) => send(tx, id));
      expect(await count(owner)).toBe(0);
      expect(await count(outsider)).toBe(0);
    });

    it('別的組織的脈絡讀不到', async () => {
      await inA((tx) => newCertificate(tx, recordId));
      const { rows } = await inOrg(orgB, (tx) => tx.query(`SELECT 1 FROM org.inspection_certificates`));
      expect(rows).toEqual([]);
    });

    it('成員的政策只開 SELECT：承租人寫不進來', async () => {
      await expect(asParty(lessee1, (tx) => newCertificate(tx, recordId))).rejects.toThrow(/row-level security|點交紀錄不存在/);
    });
  });
});
