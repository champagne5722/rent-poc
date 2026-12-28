import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { copyContractAsDraft } from '@/lib/contracts/repository';
import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type OrgTx, type WithTx } from './with-tx';

// MIL-212 資料段二（migration 0085_request_grants_and_cases）。連線是 PGlite 的 app_rw，RLS 與觸發器生效。看 registry 的列、直接寫資料時才換成 app_owner。
// 分四組：
//   1. registry.on_behalf_mandate：代操作事實的資料來源。逐條驗證「為什麼是零列」。
//   2. 業者新增的分租單位列入清單，清單與案件的目前合約在申請完成之後凍結。
//   3. 業者修改自己建的分租單位列：內容欄位能改，來源欄位與其他有來源的列不能改。
//   4. registry.notify_mandate_ended：只通知一次，只寫屋主組織，別人呼叫零效果。標題不提移交（#252，migration 0085_request_grants_and_cases）。
//   5. registry.notify_mandator_fill_contact：業者擬好委託管理合約草稿，委託人三項資料還沒填，通知屋主一次。代辦帳號不通知（#252）。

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
const { owner, seedUnit, seedRequest, seedCase, setCaseState, setRequestStatus } = kit;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await kit.seedBase([rivalOrg]);
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'rival-onbehalf@example.com', '乙業者員工')`, [rivalParty]);
  });
});

const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn);
const asRival = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: rivalOrg, partyId: rivalParty }, fn);
const asOwnerOrg = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: ownerOrg, partyId: ownerParty }, fn);

async function failure(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    const e = error as { code?: string; message?: string };
    return { code: e.code, message: e.message };
  }
  return null;
}

const scopesOf = (run: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, caseId: string) =>
  run(async (tx) => (await tx.query<{ scopes: string[] }>('SELECT scopes FROM registry.on_behalf_mandate($1)', [caseId])).rows.map((r) => r.scopes));

const currentContractOf = (caseId: string) =>
  asPractice(async (tx) => (await tx.query<{ current_contract_id: string }>('SELECT org.case_contract_id(org_id, id) AS current_contract_id FROM org.cases WHERE id = $1', [caseId])).rows[0].current_contract_id);

/** 業者（app_rw）設定清單的委託範圍。只能在申請完成之前。 */
const setScopes = (contractId: string, scopes: string[]) =>
  asPractice((tx) => tx.query(`UPDATE org.contract_mandate_items SET scopes = $2::jsonb WHERE contract_id = $1`, [contractId, JSON.stringify(scopes)]));

/** 合約全員簽完、案件生效、申請完成。順序與正式流程一致：合約先完成，案件生效，最後申請轉已完成。 */
async function complete(contractId: string, caseId: string, requestId: string) {
  await owner(async () => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
    try {
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contractId]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
  await setCaseState(practiceOrg, caseId, 'active');
  await setRequestStatus(requestId, 'completed');
}

/** 一個單位的申請、委託管理案件（草稿，清單有這個單位）、代管的租賃案件（草稿）。尚未完成。 */
/** withLease 是 false 時只有委託管理案件，底下沒有租賃案件。 */
async function seedMandate(scopes: string[] = ['repair', 'handover'], withLease = true) {
  const unit = await seedUnit();
  const requestId = await seedRequest('accepted', [unit.unitId], { contractSent: true });
  const mandateCase = await seedCase(requestId, unit.unitId, { caseKind: 'management' });
  const contractId = await currentContractOf(mandateCase);
  await setScopes(contractId, scopes);
  const leaseCase = withLease ? await seedCase(requestId, unit.unitId, { caseKind: 'lease' }) : '';
  return { unit, requestId, mandateCase, contractId, leaseCase };
}

describe('on_behalf_mandate：生效中的委託回委託範圍', () => {
  it('委託生效：回清單存的範圍字串，依字母排序', async () => {
    const m = await seedMandate(['repair', 'handover', 'rent_collection']);
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['handover', 'rent_collection', 'repair']]);
  });

  it('清單的範圍是空陣列：回一列空陣列（有委託，但範圍什麼都不含）', async () => {
    const m = await seedMandate([]);
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([[]]);
  });

  it('尚未完成（申請只是已接受、案件在草稿）：零列', async () => {
    const m = await seedMandate();
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([]);
  });

  it.each(['draft', 'signing', 'terminated', 'expired', 'aborted'])('委託管理案件在 %s：零列', async (state) => {
    const m = await seedMandate();
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await scopesOf(asPractice, m.leaseCase)).toHaveLength(1);
    // 業者把案件狀態改成非生效中：申請仍是已完成，但案件不在生效中，沒有委託
    await setCaseState(practiceOrg, m.mandateCase, state);
    expect({ state, rows: await scopesOf(asPractice, m.leaseCase) }).toEqual({ state, rows: [] });
  });

  it('完成之後業者不能把合約狀態改回草稿，改成已撤回也不影響：委託範圍來自完成時的快照', async () => {
    const m = await seedMandate(['repair']);
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect((await failure(() => asPractice((tx) => tx.query(`UPDATE org.contracts SET status = 'draft' WHERE id = $1`, [m.contractId]))))?.code).toBe('42501');
    await asPractice((tx) => tx.query(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [m.contractId]));
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['repair']]);
  });

  it('合約沒有完成就把申請轉成已完成（沒有快照）：零列', async () => {
    const m = await seedMandate(['repair']);
    await setCaseState(practiceOrg, m.mandateCase, 'active');
    await setRequestStatus(m.requestId, 'completed');
    expect(await owner(async () => (await db.query('SELECT 1 FROM registry.request_mandate_scopes WHERE request_id = $1', [m.requestId])).rows)).toEqual([]);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([]);
  });

  it('快照在申請完成的那一刻寫入，之後清單怎麼變都不影響（app_rw 看不到也寫不到快照）', async () => {
    const m = await seedMandate(['repair', 'handover']);
    await complete(m.contractId, m.mandateCase, m.requestId);
    const snapshot = await owner(async () => (await db.query<{ scopes: string[]; case_id: string }>('SELECT scopes, case_id FROM registry.request_mandate_scopes WHERE request_id = $1', [m.requestId])).rows);
    expect(snapshot).toEqual([{ scopes: ['repair', 'handover'], case_id: m.mandateCase }]);
    expect((await failure(() => asPractice((tx) => tx.query('SELECT 1 FROM registry.request_mandate_scopes')))) !== null).toBe(true);
    expect((await failure(() => asPractice((tx) => tx.query(`UPDATE registry.request_mandate_scopes SET scopes = '["rent_collection"]'::jsonb`)))) !== null).toBe(true);
    // 即使用最高權限把清單改掉（模擬業者找到繞過觸發器的辦法），代操作仍讀快照
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      await db.query('ALTER TABLE org.contract_mandate_items DISABLE TRIGGER contract_mandate_items_guard');
      try {
        await db.query(`UPDATE org.contract_mandate_items SET scopes = '["rent_collection","deposit_management","repair","handover"]'::jsonb WHERE contract_id = $1`, [m.contractId]);
      } finally {
        await db.query('ALTER TABLE org.contract_mandate_items ENABLE TRIGGER contract_mandate_items_guard');
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['handover', 'repair']]);
  });

  it('申請被屋主結束、或屋主賣掉房子：零列', async () => {
    const ended = await seedMandate();
    await complete(ended.contractId, ended.mandateCase, ended.requestId);
    await kit.endRequest(ended.requestId);
    expect(await scopesOf(asPractice, ended.leaseCase)).toEqual([]);

    const sold = await seedMandate();
    await complete(sold.contractId, sold.mandateCase, sold.requestId);
    expect(await scopesOf(asPractice, sold.leaseCase)).toHaveLength(1);
    await kit.removeOwnerKey(sold.unit.anchorId);
    expect(await scopesOf(asPractice, sold.leaseCase)).toEqual([]);
  });

  it('租賃案件的單位不在清單上：零列，借不到同一份申請裡別的單位的委託', async () => {
    const a = await seedUnit();
    const b = await seedUnit();
    const requestId = await seedRequest('accepted', [a.unitId, b.unitId], { contractSent: true });
    const mandateCase = await seedCase(requestId, a.unitId, { caseKind: 'management' });
    const contractId = await currentContractOf(mandateCase);
    await setScopes(contractId, ['repair']);
    const leaseA = await seedCase(requestId, a.unitId, { caseKind: 'lease' });
    const leaseB = await seedCase(requestId, b.unitId, { caseKind: 'lease' });
    await complete(contractId, mandateCase, requestId);
    expect(await scopesOf(asPractice, leaseA)).toEqual([['repair']]);
    // b 在申請裡，但不在清單上：沒有委託
    expect(await scopesOf(asPractice, leaseB)).toEqual([]);
  });

  it('清單上多個單位，各有各的委託範圍', async () => {
    const a = await seedUnit();
    const b = await seedUnit();
    const requestId = await seedRequest('accepted', [a.unitId, b.unitId], { contractSent: true });
    const mandateCase = await seedCase(requestId, a.unitId, { caseKind: 'management' });
    const contractId = await currentContractOf(mandateCase);
    await asPractice((tx) =>
      tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, 1, $4, '物件', '地址', '["rent_collection"]'::jsonb, $5)`,
        [newUlid(), practiceOrg, contractId, newUlid(), b.unitId],
      ),
    );
    await asPractice((tx) => tx.query(`UPDATE org.contract_mandate_items SET scopes = '["repair"]'::jsonb WHERE contract_id = $1 AND rental_unit_id = $2`, [contractId, a.unitId]));
    const leaseA = await seedCase(requestId, a.unitId, { caseKind: 'lease' });
    const leaseB = await seedCase(requestId, b.unitId, { caseKind: 'lease' });
    await complete(contractId, mandateCase, requestId);
    expect(await scopesOf(asPractice, leaseA)).toEqual([['repair']]);
    expect(await scopesOf(asPractice, leaseB)).toEqual([['rent_collection']]);
  });

  it('完成之前兩個委託管理案件同時涵蓋同一個單位：不抄快照，零列，寧可回沒有委託', async () => {
    const m = await seedMandate(['repair']);
    // 第二個案件涵蓋同一個單位（同一份申請，申請已接受時建得出來）
    const second = await seedCase(m.requestId, m.unit.unitId, { caseKind: 'management' });
    const secondContract = await currentContractOf(second);
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [secondContract]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    await setCaseState(practiceOrg, second, 'active');
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([]);
  });

  it('申請完成之後不能再建這份申請的委託管理案件（42501），所以不能靠第二個案件與自己填的清單改委託範圍', async () => {
    const m = await seedMandate(['inspection_only_is_not_a_scope']);
    await complete(m.contractId, m.mandateCase, m.requestId);
    const e = await failure(() => seedCase(m.requestId, m.unit.unitId, { caseKind: 'management' }));
    expect(e?.code).toBe('42501');
    // 租賃案件不受影響（它不是申請的主要案件）
    expect(await failure(() => seedCase(m.requestId, m.unit.unitId, { caseKind: 'lease' }))).toBeNull();
  });

  it('不是代管的租賃案件、不是租賃案件、不存在的案件：零列', async () => {
    const m = await seedMandate();
    await complete(m.contractId, m.mandateCase, m.requestId);
    // 委託管理案件本身、不存在的案件
    expect(await scopesOf(asPractice, m.mandateCase)).toEqual([]);
    expect(await scopesOf(asPractice, newUlid())).toEqual([]);
    // 同一個單位上的自管租賃案件與轉租案件（沒有來源申請，用 app_owner 寫入）：業務類型不是 managed，沒有委託
    const selfManaged = newUlid();
    const sublease = newUlid();
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(
          `INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title, rental_unit_id) VALUES ($1, $2, 'active', 'lease', 'self_managed', '自管', $3)`,
          [selfManaged, practiceOrg, m.unit.unitId],
        );
        await db.query(
          `INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title, rental_unit_id) VALUES ($1, $2, 'active', 'sublease', NULL, '轉租', $3)`,
          [sublease, practiceOrg, m.unit.unitId],
        );
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await scopesOf(asPractice, selfManaged)).toEqual([]);
    expect(await scopesOf(asPractice, sublease)).toEqual([]);
  });

  it('別的組織（業者乙、屋主）拿別人的案件 ID 問：零列，與不存在相同', async () => {
    const m = await seedMandate();
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await scopesOf(asRival, m.leaseCase)).toEqual([]);
    expect(await scopesOf(asOwnerOrg, m.leaseCase)).toEqual([]);
    expect(await scopesOf(asRival, newUlid())).toEqual([]);
  });

  it('沒有組織脈絡、營運者脈絡：零列', async () => {
    const m = await seedMandate();
    await complete(m.contractId, m.mandateCase, m.requestId);
    const noOrg = await withTx({ kind: 'party', partyId: practiceParty }, async (tx) =>
      (await tx.query('SELECT scopes FROM registry.on_behalf_mandate($1)', [m.leaseCase])).rows,
    );
    expect(noOrg).toEqual([]);
  });

  it('app_rw 以外的角色沒有執行權限：PUBLIC 已撤除', async () => {
    const { rows } = await owner(async () =>
      db.query<{ has: boolean }>(`SELECT has_function_privilege('public', 'registry.on_behalf_mandate(text)', 'EXECUTE') AS has`),
    );
    expect(rows[0].has).toBe(false);
  });
});

describe('業者新增的分租單位列入委託標的清單', () => {
  /** 業者在申請含的單位的錨點下新增分租單位。 */
  const addSublet = (sourceUnit: string, label = '301') =>
    asPractice(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnit, unitId, label]);
      return unitId;
    });

  const addItem = (contractId: string, unitId: string, position: number, scopes: string[] = ['repair']) =>
    asPractice((tx) =>
      tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, $4, $5, '分租單位', '地址', $6::jsonb, $7)`,
        [newUlid(), practiceOrg, contractId, position, newUlid(), JSON.stringify(scopes), unitId],
      ),
    );

  const mirror = (caseId: string) =>
    owner(async () => (await db.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM registry.request_case_units WHERE case_id = $1 ORDER BY rental_unit_id', [caseId])).rows.map((r) => r.rental_unit_id));

  it('分租單位進清單與鏡像；完成後在這個單位上建代管租賃案件，委託範圍讀得到', async () => {
    const m = await seedMandate(['repair']);
    const sublet = await addSublet(m.unit.unitId);
    await addItem(m.contractId, sublet, 1, ['rent_collection']);
    expect(await mirror(m.mandateCase)).toEqual([m.unit.unitId, sublet].sort());
    const subletLease = await seedCase(m.requestId, sublet, { caseKind: 'lease' });
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await scopesOf(asPractice, subletLease)).toEqual([['rent_collection']]);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['repair']]);
    // 擬約時平台也為分租單位帶入標示（建號與委託人的權利範圍），別的組織問不到
    const markUnits = async (run: typeof asPractice) => run(async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM registry.request_unit_marks($1)', [m.requestId])).rows.map((r) => r.rental_unit_id));
    expect(await markUnits(asPractice)).toEqual([m.unit.unitId, sublet].sort());
    expect(await markUnits(asRival)).toEqual([]);
    // request_valid_for_unit 對分租單位仍然是 false：它走分租單位自己的判定，不因為進了鏡像就多一條路
    expect(await owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.request_valid_for_unit($1, $2) AS ok', [m.requestId, sublet])).rows[0].ok)).toBe(false);
  });

  it('不是申請涵蓋的單位、也不是這份申請建的分租單位：加不進清單（23514）', async () => {
    const m = await seedMandate();
    const stranger = await seedUnit();
    const e = await failure(() => addItem(m.contractId, stranger.unitId, 1));
    expect(e?.code).toBe('23514');
  });

  it('別的組織建的分租單位（即使記了這份申請）：加不進清單', async () => {
    const m = await seedMandate();
    const rivalSublet = newUlid();
    await owner(async () => {
      const { rows } = await db.query<{ anchor_id: string }>('SELECT anchor_id FROM registry.rental_units WHERE id = $1', [m.unit.unitId]);
      await db.query(
        `INSERT INTO registry.rental_units (id, anchor_id, suffix, label, unit_type, status, created_by_org, created_via_request_id)
         VALUES ($1, $2, '0099', '乙的', 'sublet', 'active', $3, $4)`,
        [rivalSublet, rows[0].anchor_id, rivalOrg, m.requestId],
      );
    });
    const e = await failure(() => addItem(m.contractId, rivalSublet, 1));
    expect(e?.code).toBe('23514');
  });

  it('申請完成之後新增的分租單位：補不進已簽的清單（42501）', async () => {
    const m = await seedMandate();
    await complete(m.contractId, m.mandateCase, m.requestId);
    const late = await addSublet(m.unit.unitId, '401').catch((error: unknown) => error);
    // 完成之後業者仍能新增分租單位（申請有效）。但清單凍結
    expect(late).not.toBeInstanceOf(Error);
    const e = await failure(() => addItem(m.contractId, late as string, 1));
    expect(e?.code).toBe('42501');
    // 新單位沒有委託：在它上面建的代管租賃案件載入不到委託（unit_not_in_mandate 一律當沒有委託）
    expect(await scopesOf(asPractice, m.leaseCase)).toHaveLength(1);
  });
});

describe('清單與案件的目前合約在申請完成之後凍結（把業者能自己寫的範圍鎖住）', () => {
  it('完成之後：改範圍、刪列、換合約都被擋下，改合約狀態也沒用', async () => {
    const m = await seedMandate(['repair']);
    await complete(m.contractId, m.mandateCase, m.requestId);
    const codeOf = async (sql: string, params: unknown[]) => (await failure(() => asPractice((tx) => tx.query(sql, params))))?.code;
    expect(await codeOf(`UPDATE org.contract_mandate_items SET scopes = '["rent_collection","deposit_management","repair","handover"]'::jsonb WHERE contract_id = $1`, [m.contractId])).toBe('42501');
    expect(await codeOf('DELETE FROM org.contract_mandate_items WHERE contract_id = $1', [m.contractId])).toBe('42501');
    expect(await codeOf('DELETE FROM org.case_documents WHERE case_id = $1', [m.mandateCase])).toBe('42501');
    // 另建一份合約、填想要的範圍、把案件改指向它：新合約的清單寫不進去，案件也改不了
    const forged = newUlid();
    await asPractice((tx) => tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id, status) VALUES ($1, $2, 'management', '{}'::jsonb, '[]'::jsonb, $3, 'completed')`, [forged, practiceOrg, m.mandateCase]));
    expect(
      await codeOf(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, 0, $4, '物件', '地址', '["rent_collection","deposit_management","repair","handover"]'::jsonb, $5)`,
        [newUlid(), practiceOrg, forged, newUlid(), m.unit.unitId],
      ),
    ).toBe('42501');
    expect(await codeOf(ATTACH_CONTRACT_SQL, [m.mandateCase, forged])).toBe('42501');
    // 合約不能改回草稿（0317）。改成已撤回也一樣：看的是「哪個案件把它當目前合約」，仍然凍結
    expect(await codeOf(`UPDATE org.contracts SET status = 'draft' WHERE id = $1`, [m.contractId])).toBe('42501');
    await asPractice((tx) => tx.query(`UPDATE org.contracts SET status = 'voided' WHERE id = $1`, [m.contractId]));
    expect(await codeOf(`UPDATE org.contract_mandate_items SET scopes = '["rent_collection"]'::jsonb WHERE contract_id = $1`, [m.contractId])).toBe('42501');
    // 快照不受影響：委託範圍仍是完成當時的
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['repair']]);
  });

  it('完成之前仍然能改清單、能換合約（撤回、拒簽後複製為新草稿的路徑不受影響）', async () => {
    const m = await seedMandate(['repair']);
    await setScopes(m.contractId, ['repair', 'rent_collection']);
    const next = newUlid();
    await asPractice(async (tx) => {
      await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type, fields, signature_fields, case_id) VALUES ($1, $2, 'management', '{}'::jsonb, '[]'::jsonb, $3)`, [next, practiceOrg, m.mandateCase]);
      await tx.query(
        `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, scopes, rental_unit_id)
         VALUES ($1, $2, $3, 0, $4, '物件', '地址', '["handover"]'::jsonb, $5)`,
        [newUlid(), practiceOrg, next, newUlid(), m.unit.unitId],
      );
      await tx.query(ATTACH_CONTRACT_SQL, [m.mandateCase, next]);
    });
    await complete(next, m.mandateCase, m.requestId);
    expect(await scopesOf(asPractice, m.leaseCase)).toEqual([['handover']]);
  });
});

describe('業者修改自己建的分租單位列', () => {
  const setup = async () => {
    const m = await seedMandate();
    const sublet = await asPractice(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [m.unit.unitId, unitId, '301']);
      const propertyId = newUlid();
      await tx.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '分租 301', '某地址')`, [propertyId, practiceOrg, unitId]);
      return { unitId, propertyId };
    });
    return { ...m, sublet };
  };
  const propertyOf = (propertyId: string) =>
    asPractice(async (tx) => (await tx.query<{ name: string; source_request_id: string | null }>('SELECT name, source_request_id FROM org.properties WHERE id = $1', [propertyId])).rows[0]);

  it('名稱能改，來源不變', async () => {
    const m = await setup();
    const before = await propertyOf(m.sublet.propertyId);
    expect(before.source_request_id).toBe(m.requestId);
    await asPractice((tx) => tx.query(`UPDATE org.properties SET name = '分租 301（改）' WHERE id = $1`, [m.sublet.propertyId]));
    const after = await propertyOf(m.sublet.propertyId);
    expect(after).toMatchObject({ name: '分租 301（改）', source_request_id: m.requestId });
  });

  it('來源欄位不能改：清成空值、換成別的申請、換租賃單位、換組織，都是 42501 或被政策擋下', async () => {
    const m = await setup();
    const other = await seedUnit();
    const otherRequest = await seedRequest('accepted', [other.unitId], { contractSent: true });
    const codeOf = async (sql: string, params: unknown[]) => (await failure(() => asPractice((tx) => tx.query(sql, params))))?.code;
    expect(await codeOf('UPDATE org.properties SET source_request_id = NULL WHERE id = $1', [m.sublet.propertyId])).toBe('42501');
    expect(await codeOf('UPDATE org.properties SET source_request_id = $2 WHERE id = $1', [m.sublet.propertyId, otherRequest])).toBe('42501');
    // 改指向別的單位：先被 properties_a_origin_guard 擋下（與單位不存在的外鍵錯誤相同），不是自己建的單位
    expect(['42501', '23503']).toContain(await codeOf('UPDATE org.properties SET rental_unit_id = $2 WHERE id = $1', [m.sublet.propertyId, m.unit.unitId]));
    expect((await propertyOf(m.sublet.propertyId)).source_request_id).toBe(m.requestId);
  });

  it('接受時為申請含的單位建的來源列，仍然不能改', async () => {
    const m = await setup();
    // 業者組織自己那一列（接受時建）：用 app_owner 寫一列有來源的列，模擬 accept_mandate_request
    const sourceRow = newUlid();
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '地址', '地址', $4)`, [sourceRow, practiceOrg, m.unit.unitId, m.requestId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect((await failure(() => asPractice((tx) => tx.query(`UPDATE org.properties SET name = '改' WHERE id = $1`, [sourceRow]))))?.code).toBe('42501');
  });

  it('申請結束之後：分租單位列讀不到，也改不到', async () => {
    const m = await setup();
    await kit.endRequest(m.requestId);
    const result = await asPractice((tx) => tx.query(`UPDATE org.properties SET name = '改' WHERE id = $1`, [m.sublet.propertyId]));
    expect(result.rows).toEqual([]);
    expect(await asPractice(async (tx) => (await tx.query('SELECT id FROM org.properties WHERE id = $1', [m.sublet.propertyId])).rows)).toEqual([]);
  });

  it('刪除仍然不行', async () => {
    const m = await setup();
    expect(['42501', '55000']).toContain((await failure(() => asPractice((tx) => tx.query('DELETE FROM org.properties WHERE id = $1', [m.sublet.propertyId]))))?.code);
  });
});

describe('notify_mandate_ended：只通知屋主一次', () => {
  // 底下沒有租賃案件的委託：有租賃案件時，委託一結束就換手，屋主收到的是 mandate.handed_over，這一則不再寫（#1594）
  const ended = async (state: 'terminated' | 'expired') => {
    const m = await seedMandate(undefined, false);
    await complete(m.contractId, m.mandateCase, m.requestId);
    await setCaseState(practiceOrg, m.mandateCase, state);
    return m;
  };
  const notify = (run: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, caseId: string) =>
    run(async (tx) => (await tx.query<{ outcome: string }>('SELECT outcome FROM registry.notify_mandate_ended($1, $2)', [caseId, newUlid()])).rows[0].outcome);
  const ownerNotices = () =>
    asOwnerOrg(async (tx) => (await tx.query<{ kind: string; recipient_party_id: string | null; link_path: string; title: string }>(`SELECT kind, recipient_party_id, link_path, title FROM org.notifications WHERE kind = 'mandate.ended'`)).rows);

  it.each(['terminated', 'expired'] as const)('案件 %s：通知寫進屋主組織，收件人是送出申請的人，內容固定', async (state) => {
    const m = await ended(state);
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    const notices = await ownerNotices();
    expect(notices).toEqual([
      { kind: 'mandate.ended', recipient_party_id: ownerParty, link_path: `/owner/cases/${m.mandateCase}`, title: '委託管理已結束' },
    ]);
    // 標題與本文都不提移交。沒有進行中的租約要接手，所以不叫屋主做任何事；有租約時換手另外通知（#1594，mandate.handed_over）
    const texts = await asOwnerOrg(async (tx) => (await tx.query<{ title: string; body: string }>(`SELECT title, body FROM org.notifications WHERE kind = 'mandate.ended'`)).rows);
    expect(texts.map((t) => t.title + t.body).join('')).not.toContain('移交');
    expect(texts[0].body).not.toContain('結束此案件');
    // 同一個案件只通知一次
    expect(await notify(asPractice, m.mandateCase)).toBe('already_notified');
    expect(await ownerNotices()).toHaveLength(1);
    // 業者自己的組織沒有被寫入通知
    expect(await asPractice(async (tx) => (await tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'mandate.ended'`)).rows)).toEqual([]);
  });

  it('案件還在生效中：not_ended，不寫通知', async () => {
    const m = await seedMandate();
    await complete(m.contractId, m.mandateCase, m.requestId);
    expect(await notify(asPractice, m.mandateCase)).toBe('not_ended');
    expect(await ownerNotices()).toEqual([]);
  });

  it('別的業者、屋主、不存在的案件：not_found，不寫通知', async () => {
    const m = await ended('terminated');
    expect(await notify(asRival, m.mandateCase)).toBe('not_found');
    expect(await notify(asOwnerOrg, m.mandateCase)).toBe('not_found');
    expect(await notify(asPractice, newUlid())).toBe('not_found');
    expect(await ownerNotices()).toEqual([]);
  });

  it('沒有組織脈絡：42501', async () => {
    const m = await ended('terminated');
    const e = await failure(() => withTx({ kind: 'party', partyId: practiceParty }, (tx) => tx.query('SELECT * FROM registry.notify_mandate_ended($1, $2)', [m.mandateCase, newUlid()])));
    expect(e?.code).toBe('42501');
  });
});

describe('notify_mandator_fill_contact：擬約後通知屋主填三項資料（#252）', () => {
  const notify = (run: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>, caseId: string) =>
    run(async (tx) => (await tx.query<{ outcome: string }>('SELECT outcome FROM registry.notify_mandator_fill_contact($1, $2)', [caseId, newUlid()])).rows[0].outcome);
  const fillNotices = () =>
    asOwnerOrg(async (tx) =>
      (await tx.query<{ recipient_party_id: string | null; link_path: string; title: string; body: string }>(
        `SELECT recipient_party_id, link_path, title, body FROM org.notifications WHERE kind = 'mandate.fill_contact'`,
      )).rows,
    );
  /** 把案件目前合約的 mandatorContact 直接寫成指定的值（業者看不到屋主填的值，測試用 app_owner 寫）。 */
  async function setContact(caseId: string, contact: Record<string, string>) {
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(
          `UPDATE org.contracts SET fields = jsonb_build_object('mandatorContact', $2::jsonb)
            WHERE id = (SELECT org.case_contract_id(org_id, id) FROM org.cases WHERE id = $1)`,
          [caseId, JSON.stringify(contact)],
        );
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
  }
  const FILLED = { registeredAddress: '台北市某路 1 號', mailingAddress: '台北市某路 1 號', phone: '0912345678' };

  it('三項還沒填：通知寫進屋主組織，收件人是送出申請的人，連到案件頁，內容固定', async () => {
    const m = await seedMandate();
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    const notices = await fillNotices();
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ recipient_party_id: ownerParty, link_path: `/owner/cases/${m.mandateCase}`, title: '請填寫委託人資料' });
    // 本文固定，不含姓名、地址與電話，也不提移交
    expect(notices[0].body).toContain('戶籍地址');
    expect(notices[0].body).not.toContain('移交');
    // 業者自己的組織沒有被寫入通知
    expect(await asPractice(async (tx) => (await tx.query(`SELECT 1 FROM org.notifications WHERE kind = 'mandate.fill_contact'`)).rows)).toEqual([]);
  });

  it('只填了兩項也算沒填完：通知', async () => {
    const m = await seedMandate();
    await setContact(m.mandateCase, { registeredAddress: '台北市某路 1 號', mailingAddress: '', phone: '0912345678' });
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
  });

  it('同一份合約不重複通知：再呼叫回 already_notified，屋主只有一則', async () => {
    const m = await seedMandate();
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    expect(await notify(asPractice, m.mandateCase)).toBe('already_notified');
    expect(await notify(asPractice, m.mandateCase)).toBe('already_notified');
    expect(await fillNotices()).toHaveLength(1);
  });

  it('屋主讀過還沒處理：業者能再通知一次（#1321，mandate.fill_contact_again）；還沒讀的不重發', async () => {
    const m = await seedMandate();
    const kinds = () => asOwnerOrg(async (tx) => (await tx.query<{ kind: string; title: string }>(`SELECT kind, title FROM org.notifications WHERE link_path = $1 ORDER BY id`, [`/owner/cases/${m.mandateCase}`])).rows);
    const readAll = () => asOwnerOrg((tx) => tx.query(`UPDATE org.notifications SET read_at = now(), read_by_party_id = $1 WHERE link_path = $2`, [ownerParty, `/owner/cases/${m.mandateCase}`]));
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    expect(await notify(asPractice, m.mandateCase)).toBe('already_notified');
    await readAll();
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    expect(await notify(asPractice, m.mandateCase)).toBe('already_notified');
    expect(await fillNotices()).toHaveLength(1);
    expect(await kinds()).toEqual([
      { kind: 'mandate.fill_contact', title: '請填寫委託人資料' },
      { kind: 'mandate.fill_contact_again', title: '代管業者再次請你填寫委託人資料' },
    ]);
  });

  it('三項都填了，但範本 v3 起委託人還沒選電子通知：照樣通知；委託人本人選過才不用（#1321）', async () => {
    const m = await seedMandate();
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(`UPDATE org.contracts SET fields = jsonb_build_object('templateVersion', 6, 'mandatorContact', $2::jsonb) WHERE id = $1`, [m.contractId, JSON.stringify(FILLED)]);
        await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'mandator', tstzrange(now() - interval '1 day', NULL, '[)'))`, [newUlid(), practiceOrg, m.mandateCase, ownerParty]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    const choose = (run: <T>(fn: (tx: OrgTx) => Promise<T>) => Promise<T>) =>
      run((tx) => tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{managementTerms}', '{"electronicNotice":{"mandator":{"email":true,"platform":false,"textVersion":1}}}'::jsonb) WHERE id = $1`, [m.contractId]));
    // 業者代選：資料庫擋下
    expect((await failure(() => choose(asPractice)))?.code).toBe('42501');
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    // 委託人本人（party 脈絡切到案件所在的組織，與 withCaseMemberTx 相同）
    const asMandator = <T,>(fn: (tx: OrgTx) => Promise<T>) =>
      withTx({ kind: 'party', partyId: ownerParty }, async (tx) => {
        await tx.query("SELECT set_config('app.org_id', $1, true)", [practiceOrg]);
        return fn(tx as unknown as OrgTx);
      });
    expect(await failure(() => choose(asMandator))).toBeNull();
    const stored = await asPractice(async (tx) => (await tx.query<{ v: Record<string, unknown> }>(`SELECT fields #> '{managementTerms,electronicNotice,mandator}' AS v FROM org.contracts WHERE id = $1`, [m.contractId])).rows[0].v);
    expect(stored).toMatchObject({ email: true, platform: false, textVersion: 1, partyId: ownerParty });
    expect(typeof stored.chosenAt).toBe('string');
    expect(await notify(asPractice, m.mandateCase)).toBe('not_needed');

    // 換委託人：原委託人的成員資格結束、另一位成為委託人，草稿上原委託人的選擇清掉
    const other = newUlid();
    await owner(async () => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'next-mandator@example.com', '新委託人')`, [other]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(`UPDATE org.case_members SET valid_period = tstzrange(lower(valid_period), now(), '[)') WHERE case_id = $1 AND party_id = $2`, [m.mandateCase, ownerParty]);
        await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'mandator', tstzrange(now(), NULL, '[)'))`, [newUlid(), practiceOrg, m.mandateCase, other]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    const cleared = await asPractice(async (tx) => (await tx.query<{ v: unknown }>(`SELECT fields #> '{managementTerms,electronicNotice,mandator}' AS v FROM org.contracts WHERE id = $1`, [m.contractId])).rows[0].v);
    expect(cleared).toBeNull();
  });

  it('資料庫的唯一鍵擋住同一個案件的第二則（不靠函式的檢查）', async () => {
    const m = await seedMandate();
    expect(await notify(asPractice, m.mandateCase)).toBe('notified');
    const e = await failure(() =>
      asOwnerOrg((tx) =>
        tx.query(
          `INSERT INTO org.notifications (id, org_id, kind, title, body, link_path) VALUES ($1, $2, 'mandate.fill_contact', 't', 'b', $3)`,
          [newUlid(), ownerOrg, `/owner/cases/${m.mandateCase}`],
        ),
      ),
    );
    expect(e?.code).toBe('23505');
  });

  it('三項都已填：not_needed，不寫通知', async () => {
    const m = await seedMandate();
    await setContact(m.mandateCase, FILLED);
    expect(await notify(asPractice, m.mandateCase)).toBe('not_needed');
    expect(await fillNotices()).toEqual([]);
  });

  it('代辦申請的屋主沒有能登入的帳號：proxy_owner，不寫通知', async () => {
    const m = await seedMandate();
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET proxy_owner = '{"name":"陳先生"}'::jsonb WHERE id = $1`, [m.requestId]);
    });
    expect(await notify(asPractice, m.mandateCase)).toBe('proxy_owner');
    expect(await fillNotices()).toEqual([]);
  });

  it('合約已送簽（不是草稿）：not_needed，不寫通知', async () => {
    const m = await seedMandate();
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [m.contractId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await notify(asPractice, m.mandateCase)).toBe('not_needed');
    expect(await fillNotices()).toEqual([]);
  });

  it('申請沒有記錄送出者的舊申請：收件人是空值，屋主組織的成員都看得到', async () => {
    const unit = await seedUnit();
    const requestId = await seedRequest('accepted', [unit.unitId], { contractSent: true, submittedBy: null });
    const caseId = await seedCase(requestId, unit.unitId, { caseKind: 'management' });
    expect(await notify(asPractice, caseId)).toBe('notified');
    expect((await fillNotices()).map((n) => n.recipient_party_id)).toEqual([null]);
  });

  it('別的業者、屋主、不存在的案件：not_found，不寫通知', async () => {
    const m = await seedMandate();
    expect(await notify(asRival, m.mandateCase)).toBe('not_found');
    expect(await notify(asOwnerOrg, m.mandateCase)).toBe('not_found');
    expect(await notify(asPractice, newUlid())).toBe('not_found');
    expect(await fillNotices()).toEqual([]);
  });

  it('不是委託管理案件（代管租賃案件）：not_found', async () => {
    const m = await seedMandate();
    expect(await notify(asPractice, m.leaseCase)).toBe('not_found');
    expect(await fillNotices()).toEqual([]);
  });

  it('沒有組織脈絡：42501', async () => {
    const m = await seedMandate();
    const e = await failure(() => withTx({ kind: 'party', partyId: practiceParty }, (tx) => tx.query('SELECT * FROM registry.notify_mandator_fill_contact($1, $2)', [m.mandateCase, newUlid()])));
    expect(e?.code).toBe('42501');
  });
});

describe('委託人的電子通知同意：複製為新草稿（#1321）', () => {
  const PATH = '{managementTerms,electronicNotice,mandator}';
  async function chosenDraft() {
    const m = await seedMandate();
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'mandator', tstzrange(now() - interval '1 day', NULL, '[)'))`, [newUlid(), practiceOrg, m.mandateCase, ownerParty]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    await withTx({ kind: 'party', partyId: ownerParty }, async (tx) => {
      await tx.query("SELECT set_config('app.org_id', $1, true)", [practiceOrg]);
      await tx.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{managementTerms}', '{"electronicNotice":{"mandator":{"email":true,"platform":false,"textVersion":1}}}'::jsonb) WHERE id = $1`, [m.contractId]);
    });
    return m;
  }
  const stored = (contractId: string) => asPractice(async (tx) => (await tx.query<{ v: unknown }>(`SELECT fields #> '${PATH}' AS v FROM org.contracts WHERE id = $1`, [contractId])).rows[0].v);
  const copyAfter = async (contractId: string, status: 'voided' | 'declined') => {
    await asPractice((tx) => tx.query(`UPDATE org.contracts SET status = $2 WHERE id = $1`, [contractId, status]));
    return asPractice(async (tx) => (await copyContractAsDraft(tx, contractId))!);
  };

  it('撤回後修約（記衍生自）：委託人的選擇原樣帶過來', async () => {
    const m = await chosenDraft();
    const original = await stored(m.contractId);
    expect(original).toMatchObject({ partyId: ownerParty });
    expect(await stored(await copyAfter(m.contractId, 'voided'))).toEqual(original);
  });

  it('拒簽後複製（不記衍生自）：委託人的選擇拿掉，要委託人重選', async () => {
    const m = await chosenDraft();
    expect(await stored(await copyAfter(m.contractId, 'declined'))).toBeNull();
  });
});
