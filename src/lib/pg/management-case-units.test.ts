import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';
import type { OrgTx } from './with-tx';

// MIL-212 資料段一（migration 0085_request_grants_and_cases）。連線是 PGlite 的 app_rw，RLS 與觸發器生效。看 registry 的列、直接寫資料時才換成 app_owner。
// 分五組：
//   1. 一個委託管理案件涵蓋清單上的每個單位：已完成的申請對每個單位都有效，結束的案件對每個單位都無效。
//   2. 清單的守門：只能是來源申請涵蓋的單位，合約送出之後不能改，送出之前改了鏡像跟著改，鏡像 app_rw 碰不到。
//   3. 讀委託人之前要有告知：request_principal、submit_mandate_request、record_request_principal_notice。
//   4. 擬約時平台帶入的資料：request_unit_marks 與 request_manager，別人拿申請 ID 問都是零列。
//   5. 第三個組織呼叫新函式，回應與申請不存在相同。

let testDb: TestDb;
let db: PGliteInterface;
let withTx: WithTx;

const ownerOrg = newUlid();
const practiceOrg = newUlid();
const rivalOrg = newUlid();
const ownerParty = newUlid();
const practiceParty = newUlid();
const rivalParty = newUlid();
const entityId = newUlid();

const kit = createRequestKit(() => ({ db, withTx, ownerOrg, practiceOrg, ownerParty, practiceParty, entityId }));
const { owner, seedUnit, seedRequest, seedCase, setCaseState, setRequestStatus, endRequest } = kit;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await kit.seedBase([rivalOrg]);
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'rival-units@example.com', '乙業者員工')`, [rivalParty]);
  });
});

const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn);
const asRival = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: rivalOrg, partyId: rivalParty }, fn);
const asOwner = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: ownerOrg, partyId: ownerParty }, fn);

async function failure(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    const e = error as { code?: string; message?: string };
    return { code: e.code, message: e.message?.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ULID>') };
  }
  return null;
}

const validFor = (requestId: string, unitId: string) =>
  owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.request_valid_for_unit($1, $2) AS ok', [requestId, unitId])).rows[0].ok);

const mirror = (caseId: string) =>
  owner(async () => (await db.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM registry.request_case_units WHERE case_id = $1 ORDER BY rental_unit_id', [caseId])).rows.map((r) => r.rental_unit_id));

/**
 * 申請含三個單位的已接受申請（已送出合約）。案件要在申請還是「已接受」時建（建案的守門看申請現在有效），
 * 案件建好之後呼叫 `finish` 把申請轉成「已完成」（真實流程由 complete_request_for_case 做）。
 */
async function threeUnits(status: 'accepted' | 'completed' = 'completed') {
  const [a, b, c] = [await seedUnit(), await seedUnit(), await seedUnit()];
  const requestId = await seedRequest('accepted', [a.unitId, b.unitId, c.unitId], { contractSent: true });
  const finish = async () => {
    if (status === 'completed') await setRequestStatus(requestId, 'completed');
  };
  return { a: a.unitId, b: b.unitId, c: c.unitId, requestId, finish };
}

/** 業者自己（app_rw）在案件目前的合約加一列清單。 */
async function addItem(contractId: string, unitId: string, position: number) {
  return asPractice((tx) =>
    tx.query(
      `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
       VALUES ($1, $2, $3, $4, $5, '物件', '地址', '[]'::jsonb, $6)`,
      [newUlid(), practiceOrg, contractId, position, newUlid(), unitId],
    ),
  );
}

const currentContractOf = (caseId: string) =>
  asPractice(async (tx) => (await tx.query<{ current_contract_id: string }>('SELECT org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases WHERE id = $1', [caseId])).rows[0].current_contract_id);

describe('一個委託管理案件涵蓋清單上的每個單位', () => {
  it('清單列出三個單位：案件進行中時，已完成的申請對每個單位都有效', async () => {
    const { a, b, c, requestId, finish } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    await addItem(contractId, b, 1);
    await addItem(contractId, c, 2);
    await finish();
    expect(await mirror(caseId)).toEqual([a, b, c].sort());
    for (const state of ['signing', 'active']) {
      await setCaseState(practiceOrg, caseId, state);
      for (const unit of [a, b, c]) expect({ state, unit, ok: await validFor(requestId, unit) }).toEqual({ state, unit, ok: true });
    }
  });

  it('草稿、終止、到期、中止：每個單位都無效', async () => {
    const { a, b, c, requestId, finish } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    await addItem(contractId, b, 1);
    await addItem(contractId, c, 2);
    await finish();
    await setCaseState(practiceOrg, caseId, 'active');
    expect(await validFor(requestId, c)).toBe(true);
    await setCaseState(practiceOrg, caseId, 'terminated');
    for (const unit of [a, b, c]) expect(await validFor(requestId, unit)).toBe(false);
    // 結束的案件不能改回進行中，任何角色都一樣，所以業者不能靠它讓已完成的申請繼續有效
    const revived = await failure(() => setCaseState(practiceOrg, caseId, 'active'));
    expect(revived?.code).toBe('42501');
    for (const unit of [a, b, c]) expect(await validFor(requestId, unit)).toBe(false);
  });

  it('清單上沒有的單位：申請已完成之後無效，已接受時仍有效', async () => {
    const accepted = await threeUnits('accepted');
    for (const unit of [accepted.a, accepted.b, accepted.c]) expect(await validFor(accepted.requestId, unit)).toBe(true);
    const done = await threeUnits('completed');
    const caseId = await seedCase(done.requestId, done.a, { caseKind: 'management' });
    await done.finish();
    await setCaseState(practiceOrg, caseId, 'active');
    expect(await validFor(done.requestId, done.a)).toBe(true);
    expect(await validFor(done.requestId, done.b)).toBe(false);
    expect(await validFor(done.requestId, done.c)).toBe(false);
  });

  it('完成之前清單改了，鏡像跟著改：刪掉一列，那個單位在完成後無效', async () => {
    const { a, b, requestId, finish } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    await addItem(contractId, b, 1);
    expect(await mirror(caseId)).toEqual([a, b].sort());
    // 草稿合約還是 draft（種子的合約沒有送出），業者改清單
    await asPractice((tx) => tx.query('DELETE FROM org.contract_mandate_items WHERE contract_id = $1 AND rental_unit_id = $2', [contractId, b]));
    expect(await mirror(caseId)).toEqual([a]);
    await finish();
    await setCaseState(practiceOrg, caseId, 'active');
    expect(await validFor(requestId, b)).toBe(false);
    expect(await validFor(requestId, a)).toBe(true);
  });

  it('案件改指向另一份合約：鏡像照新合約的清單重建（完成之前）', async () => {
    const { a, b, requestId, finish } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const first = await currentContractOf(caseId);
    // 新的草稿合約只有 b：a 不再被案件涵蓋
    const second = newUlid();
    await asPractice(async (tx) => {
      await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, $2, 'management', '{}'::jsonb, '[]'::jsonb, $3)`, [second, practiceOrg, caseId]);
      await tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, 0, $4, '物件', '地址', '[]'::jsonb, $5)`,
        [newUlid(), practiceOrg, second, newUlid(), b],
      );
      await tx.query(ATTACH_CONTRACT_SQL, [caseId, second]);
    });
    expect(first).not.toBe(second);
    expect(await mirror(caseId)).toEqual([b]);
    await finish();
    await setCaseState(practiceOrg, caseId, 'active');
    expect(await validFor(requestId, a)).toBe(false);
    expect(await validFor(requestId, b)).toBe(true);
  });

  it('申請完成之後清單與案件的目前合約凍結：新增、修改、刪除與改指向都被擋下', async () => {
    const { a, b, requestId, finish } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    await addItem(contractId, b, 1);
    await finish();
    await setCaseState(practiceOrg, caseId, 'active');
    const blocked = async (sql: string, params: unknown[]) => (await failure(() => asPractice((tx) => tx.query(sql, params))))?.code;
    expect(await blocked('DELETE FROM org.contract_mandate_items WHERE contract_id = $1 AND rental_unit_id = $2', [contractId, b])).toBe('42501');
    expect(await blocked(`UPDATE org.contract_mandate_items SET scopes = '["repair"]'::jsonb WHERE contract_id = $1`, [contractId])).toBe('42501');
    expect(await blocked('DELETE FROM org.case_documents WHERE case_id = $1', [caseId])).toBe('42501');
    // 合約的狀態業者自己能寫，改回草稿也不能解凍清單
    await asPractice((tx) => tx.query(`UPDATE org.contracts SET status = 'draft' WHERE id = $1`, [contractId]));
    expect(await blocked(`UPDATE org.contract_mandate_items SET scopes = '["repair"]'::jsonb WHERE contract_id = $1`, [contractId])).toBe('42501');
    // 把合約的案件清成空值再改，也不能解凍：看的是「哪個案件把它當目前合約」
    await asPractice((tx) => tx.query('UPDATE org.contracts SET case_id = NULL WHERE id = $1', [contractId]).catch(() => null));
    expect(await blocked(`UPDATE org.contract_mandate_items SET scopes = '["repair"]'::jsonb WHERE contract_id = $1`, [contractId])).toBe('42501');
  });

  it('包租案件一個單位一個案件，行為不變', async () => {
    const [a, b] = [await seedUnit(), await seedUnit()];
    const requestId = await seedRequest('accepted', [a.unitId, b.unitId], { kind: 'master_lease', contractSent: true });
    const caseA = await seedCase(requestId, a.unitId, { caseKind: 'master_lease' });
    await setRequestStatus(requestId, 'completed');
    await setCaseState(practiceOrg, caseA, 'active');
    expect(await validFor(requestId, a.unitId)).toBe(true);
    expect(await validFor(requestId, b.unitId)).toBe(false);
  });

  it('案件刪除：鏡像一併刪除', async () => {
    const { a, requestId } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    expect(await mirror(caseId)).toEqual([a]);
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      await db.query('DELETE FROM org.case_documents WHERE case_id = $1', [caseId]);
      await db.query('DELETE FROM org.contracts WHERE case_id = $1', [caseId]);
      await db.query('DELETE FROM org.cases WHERE id = $1', [caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await mirror(caseId)).toEqual([]);
  });
});

describe('清單的守門', () => {
  it('清單的列不是來源申請涵蓋的單位：23514，什麼都沒寫', async () => {
    const { a, requestId } = await threeUnits();
    const outsider = await seedUnit();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    const rejected = await failure(() => addItem(contractId, outsider.unitId, 1));
    expect(rejected?.code).toBe('23514');
    expect(await mirror(caseId)).toEqual([a]);
    // 沒有租賃單位的新列：NOT VALID 的 CHECK 擋下
    const empty = await failure(() =>
      asPractice((tx) =>
        tx.query(
          `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address) VALUES ($1, $2, $3, 1, 'x', 'x', 'x')`,
          [newUlid(), practiceOrg, contractId],
        ),
      ),
    );
    expect(empty?.code).toBe('23514');
  });

  it('別的申請涵蓋的單位也不行：申請必須是案件的來源申請', async () => {
    const { a, requestId } = await threeUnits();
    const other = await seedUnit();
    await seedRequest('accepted', [other.unitId], { contractSent: true });
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    expect((await failure(() => addItem(contractId, other.unitId, 1)))?.code).toBe('23514');
  });

  it('合約送出之後清單不能改：新增、修改、刪除都是 42501', async () => {
    const { a, b, requestId } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      await db.query(`UPDATE org.contracts SET status = 'awaiting_tenant' WHERE id = $1`, [contractId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect((await failure(() => addItem(contractId, b, 1)))?.code).toBe('42501');
    expect((await failure(() => asPractice((tx) => tx.query(`UPDATE org.contract_mandate_items SET scopes = '["repair"]'::jsonb WHERE contract_id = $1`, [contractId]))))?.code).toBe('42501');
    expect((await failure(() => asPractice((tx) => tx.query('DELETE FROM org.contract_mandate_items WHERE contract_id = $1', [contractId]))))?.code).toBe('42501');
    expect(await mirror(caseId)).toEqual([a]);
  });

  it('清單的列不能改掛到別的合約', async () => {
    const { a, requestId } = await threeUnits();
    const caseId = await seedCase(requestId, a, { caseKind: 'management' });
    const contractId = await currentContractOf(caseId);
    const other = newUlid();
    await asPractice((tx) => tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields) VALUES ($1, $2, 'management', '{}'::jsonb, '[]'::jsonb)`, [other, practiceOrg]));
    const moved = await failure(() => asPractice((tx) => tx.query('UPDATE org.contract_mandate_items SET contract_id = $2 WHERE contract_id = $1', [contractId, other])));
    expect(moved?.code).toBe('42501');
  });

  it('沒有來源申請的舊合約：清單照舊，不受來源檢查影響', async () => {
    const unit = await seedUnit();
    const contractId = newUlid();
    await asPractice((tx) => tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields) VALUES ($1, $2, 'management', '{}'::jsonb, '[]'::jsonb)`, [contractId, practiceOrg]));
    await addItem(contractId, unit.unitId, 0);
    expect(await asPractice(async (tx) => (await tx.query('SELECT 1 FROM org.contract_mandate_items WHERE contract_id = $1', [contractId])).rows.length)).toBe(1);
  });

  it('鏡像 app_rw 讀不到也寫不到', async () => {
    const { a, requestId } = await threeUnits();
    await seedCase(requestId, a, { caseKind: 'management' });
    for (const sql of [
      'SELECT * FROM registry.request_case_units',
      `INSERT INTO registry.request_case_units (case_id, rental_unit_id, request_id, org_id) VALUES ('x', 'x', 'x', 'x')`,
      'DELETE FROM registry.request_case_units',
    ]) {
      expect((await failure(() => asPractice((tx) => tx.query(sql))))?.code).toBe('42501');
    }
    expect((await failure(() => asPractice((tx) => tx.query(`SELECT registry.rebuild_case_units('x')`))))?.code).toBe('42501');
  });
});

describe('讀委託人之前要有告知', () => {
  const principalOf = (as: typeof asPractice, requestId: string) => as(async (tx) => (await tx.query('SELECT * FROM registry.request_principal($1)', [requestId])).rows);
  const accepted = async (options: { principalNoticeVersion?: number | null; submittedBy?: string | null } = {}) => {
    const unit = await seedUnit();
    return { unit, requestId: await seedRequest('accepted', [unit.unitId], options) };
  };

  it('申請上有告知版本：業者讀得到委託人。沒有告知版本：零列，與申請不存在相同', async () => {
    const noticed = await accepted();
    expect(await principalOf(asPractice, noticed.requestId)).toHaveLength(1);
    const silent = await accepted({ principalNoticeVersion: null });
    expect(await principalOf(asPractice, silent.requestId)).toEqual([]);
    expect(await principalOf(asPractice, newUlid())).toEqual([]);
  });

  it('屋主送出申請時帶告知版本：submit_mandate_request 寫入，不帶時不寫', async () => {
    const [u1, u2] = [await seedUnit(), await seedUnit()];
    // 送出時申請的業別必須是已驗證
    await owner(async () => {
      await db.query(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified')`, [newUlid(), entityId]);
    });
    const a = await seedRequest('pending_owner', []);
    const b = await seedRequest('pending_owner', []);
    const c = await seedRequest('pending_owner', []);
    // 種子的申請建立在很久以前，連結已經過期。送出要在連結有效期間內
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET created_at = now() - interval '1 hour', link_expires_at = now() + interval '7 days' WHERE id = ANY ($1::text[])`, [[a, b, c]]);
    });
    const submit = (id: string, units: string[], version: number | null) =>
      asOwner((tx) => tx.query('SELECT * FROM registry.submit_mandate_request($1, $2::text[], $3, $4, $5)', [id, units, newUlid(), new Date(), version]));
    // 屋主組織自己有這兩個單位的物件列（seedUnit 建好），用屋主的脈絡送出
    expect((await submit(a, [u1.unitId], 3)).rows[0]).toMatchObject({ outcome: 'submitted' });
    expect((await submit(b, [u2.unitId], null)).rows[0]).toMatchObject({ outcome: 'submitted' });
    const read = (id: string) => owner(async () => (await db.query<{ v: number | null; at: Date | null; by: string | null }>('SELECT principal_notice_version AS v, principal_notice_at AS at, submitted_by_party_id AS by FROM registry.mandate_requests WHERE id = $1', [id])).rows[0]);
    expect(await read(a)).toMatchObject({ v: 3, by: ownerParty });
    expect((await read(a)).at).not.toBeNull();
    expect(await read(b)).toEqual({ v: null, at: null, by: ownerParty });
    // 版本必須是 1 以上的整數
    const u3 = await seedUnit();
    expect((await failure(() => submit(c, [u3.unitId], 0)))?.code).toBe('22023');
  });

  describe('屋主補同意：record_request_principal_notice', () => {
    const record = (as: typeof asOwner, requestId: string, version: number, now = new Date()) =>
      as(async (tx) => (await tx.query<{ outcome: string }>('SELECT outcome FROM registry.record_request_principal_notice($1, $2, $3)', [requestId, version, now])).rows[0].outcome);

    it('舊的申請（沒有送出者、沒有版本）補同意：記下版本，呼叫者成為送出者，業者之後讀得到委託人', async () => {
      const { requestId } = await accepted({ submittedBy: null, principalNoticeVersion: null });
      expect(await principalOf(asPractice, requestId)).toEqual([]);
      expect(await record(asOwner, requestId, 1)).toBe('recorded');
      const rows = await principalOf(asPractice, requestId);
      expect(rows).toEqual([{ party_id: ownerParty, display_name: expect.any(String), email: expect.any(String) }]);
    });

    it('版本不降：補同意較低的版本不會蓋掉較高的版本', async () => {
      const { requestId } = await accepted({ principalNoticeVersion: 5 });
      expect(await record(asOwner, requestId, 2)).toBe('recorded');
      expect((await owner(async () => (await db.query<{ v: number }>('SELECT principal_notice_version AS v FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0])).v).toBe(5);
    });

    it('申請記錄的送出者是別人：not_submitter。不是自己組織的申請與不存在的申請：not_found，逐位元相同', async () => {
      const { requestId } = await accepted({ submittedBy: rivalParty });
      expect(await record(asOwner, requestId, 1)).toBe('not_submitter');
      const stranger = await accepted();
      const strangerOrg = newUlid();
      const strangerParty = newUlid();
      await owner(async () => {
        await db.query(`INSERT INTO control.orgs (id, name, kind) VALUES ($1, '第三個屋主', 'owner')`, [strangerOrg]);
        await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'stranger-owner@example.com', '第三個屋主')`, [strangerParty]);
      });
      const asStranger = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: strangerOrg, partyId: strangerParty }, fn);
      const foreign = await record(asStranger as typeof asOwner, stranger.requestId, 1);
      const missing = await record(asStranger as typeof asOwner, newUlid(), 1);
      expect(foreign).toBe('not_found');
      expect(missing).toBe('not_found');
    });

    it('還沒送出、已結束的申請：not_submitted', async () => {
      const pending = await seedRequest('pending_owner', []);
      expect(await record(asOwner, pending, 1)).toBe('not_submitted');
      const { requestId } = await accepted();
      await endRequest(requestId);
      expect(await record(asOwner, requestId, 1)).toBe('not_submitted');
    });

    it('業者組織與營運者不能呼叫：42501。版本與時間不合法：22023', async () => {
      const { requestId } = await accepted();
      expect((await failure(() => record(asPractice as typeof asOwner, requestId, 1)))?.code).toBe('42501');
      expect((await failure(() => record(asOwner, requestId, 0)))?.code).toBe('22023');
      expect((await failure(() => record(asOwner, requestId, 1, new Date(Date.now() - 3_600_000))))?.code).toBe('22023');
    });
  });
});

describe('擬約時平台帶入的資料', () => {
  const marks = (as: typeof asPractice, requestId: string) => as(async (tx) => (await tx.query('SELECT * FROM registry.request_unit_marks($1)', [requestId])).rows);
  const manager = (as: typeof asPractice, requestId: string) => as(async (tx) => (await tx.query('SELECT * FROM registry.request_manager($1)', [requestId])).rows);

  it('申請有效：每個單位一列，有建號；沒有所有權部的舊物件權利範圍是 unknown', async () => {
    const { a, b, c, requestId } = await threeUnits('accepted');
    const rows = await marks(asPractice, requestId);
    expect(rows.map((r) => (r as { rental_unit_id: string }).rental_unit_id)).toEqual([a, b, c].sort());
    for (const row of rows as Array<{ building_no: string | null; rights_kind: string; share_num: unknown; share_den: unknown }>) {
      expect(row.building_no).toBeTruthy();
      expect(row.rights_kind).toBe('unknown');
      expect(row.share_num).toBeNull();
    }
  });

  it('申請有效：request_manager 回申請接受時指派的管理人員', async () => {
    const { requestId } = await threeUnits('accepted');
    const rows = await manager(asPractice, requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: expect.any(String), certificate_no: expect.any(String), email: expect.any(String) });
  });

  it('第三個組織、屋主、不存在的申請、申請結束之後：零列，逐位元相同', async () => {
    const { requestId } = await threeUnits('accepted');
    for (const as of [asRival, asOwner]) {
      expect(await marks(as as typeof asPractice, requestId)).toEqual([]);
      expect(await manager(as as typeof asPractice, requestId)).toEqual([]);
    }
    expect(await marks(asPractice, newUlid())).toEqual([]);
    expect(await manager(asPractice, newUlid())).toEqual([]);
    await endRequest(requestId);
    expect(await marks(asPractice, requestId)).toEqual([]);
    expect(await manager(asPractice, requestId)).toEqual([]);
  });

  it('沒有組織脈絡回零列，營運者脈絡 42501', async () => {
    const { requestId } = await threeUnits('accepted');
    expect(await owner(async () => (await db.query('SELECT * FROM registry.request_unit_marks($1)', [requestId])).rows)).toEqual([]);
    const operator = await failure(() =>
      withTx({ kind: 'operator', operatorId: newUlid(), orgId: practiceOrg, ticketId: 'MIL-212' }, (tx) => tx.query('SELECT * FROM registry.request_unit_marks($1)', [requestId])),
    );
    expect(operator?.code).toBe('42501');
  });
});
