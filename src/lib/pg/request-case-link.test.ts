import type { PGliteInterface } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LINK_CASES } from '../mandate-requests/link-cases';
import { pgliteDriver } from './drivers';
import { createRequestKit } from './request-test-kit';
import { createTestDb, type TestDb } from './test-harness';
import { newUlid } from './ulid';
import { createWithTx, type WithTx } from './with-tx';
import type { OrgTx } from './with-tx';

// MIL-239：申請與案件的連結（migration 0104）。連線是 PGlite 的 app_rw，RLS 與觸發器生效。看 registry 的列、直接寫資料時才換成 app_owner。
// 分七組：
//   1. 種類對應：registry.request_case_link_allowed 與 requestMayLinkCase 跑同一份 LINK_CASES。
//   2. 寫入守門：案件帶來源申請，什麼情況能建，什麼情況被擋。被擋的回應與申請不存在逐位元相同。
//   3. 建立之後：來源申請不得修改，結束的案件不得復活，鏡像跟著案件。
//   4. registry.request_principal：業者讀委託人。
//   5. registry.mark_request_contract_sent。
//   6. registry.complete_request_for_case，與完成之後的有效判定。
//   7. 第三個組織呼叫三個函式，回應與申請不存在相同。
// 真實 PostgreSQL 的版本在 request-case-link.pg.test.ts。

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
const { owner, seedUnit, seedRequest, seedCase, setCaseState, attachContract } = kit;

beforeAll(async () => {
  testDb = await createTestDb();
});
afterAll(() => testDb.close());

beforeEach(async () => {
  db = await testDb.fresh();
  withTx = createWithTx(pgliteDriver(db));
  await kit.seedBase([rivalOrg]);
  await owner(async () => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'rival-link@example.com', '乙業者員工')`, [rivalParty]);
  });
});

const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: practiceOrg, partyId: practiceParty }, fn);
const asRival = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: rivalOrg, partyId: rivalParty }, fn);
const asOwner = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: ownerOrg, partyId: ownerParty }, fn);

/** 錯誤的形狀。訊息可能含被探測的 ID，比對前換成固定字樣。 */
async function failure(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    const e = error as { code?: string; message?: string; detail?: string; constraint?: string; table?: string; schema?: string };
    const clean = (text: string | undefined) => text?.replace(/[0-9A-HJKMNP-TV-Z]{26}/g, '<ULID>');
    return { code: e.code, message: clean(e.message), detail: clean(e.detail), constraint: e.constraint, table: e.table, schema: e.schema };
  }
  return null;
}

type CaseKind = 'lease' | 'management' | 'master_lease' | 'sublease';

/** 以呼叫者組織的身分（app_rw）建案件。 */
function insertCaseAs(
  as: typeof asPractice,
  orgId: string,
  input: { requestId: string | null; unitId: string | null; caseKind?: CaseKind; businessType?: string | null; state?: string },
) {
  const caseKind = input.caseKind ?? 'management';
  const businessType = input.businessType === undefined ? (caseKind === 'lease' ? 'managed' : null) : input.businessType;
  const id = newUlid();
  return as((tx) =>
    tx.query(
      `INSERT INTO org.cases (id, org_id, kind, state, case_kind, business_type, title, rental_unit_id, source_request_id)
       VALUES ($1, $2, $3, $4, $5, $6, '案件', $7, $8)`,
      [id, orgId, caseKind === 'management' ? 'management' : 'lease', input.state ?? 'draft', caseKind, businessType, input.unitId, input.requestId],
    ),
  ).then(() => id);
}
const insertPracticeCase = (input: Parameters<typeof insertCaseAs>[2]) => insertCaseAs(asPractice, practiceOrg, input);

const caseCount = () => owner(async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.request_cases')).rows[0].n);
const mirrorRows = () =>
  owner(async () => (await db.query<{ case_id: string; request_id: string; org_id: string; state: string; case_kind: string }>('SELECT case_id, request_id, org_id, state, case_kind FROM registry.request_cases ORDER BY case_id')).rows);
const requestRow = (id: string) =>
  owner(async () => (await db.query<{ status: string; contract_sent_at: Date | null }>('SELECT status, contract_sent_at FROM registry.mandate_requests WHERE id = $1', [id])).rows[0]);
const validForUnit = (requestId: string, unitId: string) =>
  owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.request_valid_for_unit($1, $2) AS ok', [requestId, unitId])).rows[0].ok);

/** 一份已接受的申請，含一個已成立的物件的租賃單位。 */
async function acceptedOn(kind: 'management' | 'master_lease' = 'management', options: { hoursSinceAccepted?: number; contractSent?: boolean; submittedBy?: string | null } = {}) {
  const unit = await seedUnit();
  const requestId = await seedRequest('accepted', [unit.unitId], { kind, ...options });
  return { unit, requestId };
}

describe('registry.request_case_link_allowed 與 requestMayLinkCase 跑同一份案例', () => {
  it.each(LINK_CASES.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const allowed = await owner(
      async () =>
        (await db.query<{ ok: boolean }>('SELECT registry.request_case_link_allowed($1, $2, $3, $4) AS ok', [c.requestKind, c.caseKind, c.businessType, c.unitRelation])).rows[0].ok,
    );
    expect(allowed).toBe(c.expected);
  });

  it('不認得的值一律 false', async () => {
    const ask = (...args: (string | null)[]) =>
      owner(async () => (await db.query<{ ok: boolean }>('SELECT registry.request_case_link_allowed($1, $2, $3, $4) AS ok', args)).rows[0].ok);
    expect(await ask('unknown', 'management', null, 'request_unit')).toBe(false);
    expect(await ask('management', 'management', null, null)).toBe(false);
    expect(await ask(null, 'management', null, 'request_unit')).toBe(false);
  });
});

describe('寫入守門：案件帶來源申請', () => {
  it('申請有效、種類對應、租賃單位在申請裡：建得起來，來源記在案件，鏡像跟著建立', async () => {
    const { unit, requestId } = await acceptedOn('management');
    const id = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    const rows = await asPractice(async (tx) => (await tx.query('SELECT source_request_id FROM org.cases WHERE id = $1', [id])).rows);
    expect(rows).toEqual([{ source_request_id: requestId }]);
    expect(await mirrorRows()).toEqual([{ case_id: id, request_id: requestId, org_id: practiceOrg, state: 'draft', case_kind: 'management' }]);
  });

  it('沒有來源申請的案件不受影響，沒有鏡像', async () => {
    const unit = await seedUnit();
    await insertPracticeCase({ requestId: null, unitId: unit.unitId, caseKind: 'master_lease' });
    expect(await caseCount()).toBe(0);
  });

  it('被擋下的七種情況，回應都與「申請不存在」逐欄相同，而且什麼都沒寫', async () => {
    const { unit, requestId } = await acceptedOn('management');
    const other = await seedUnit();
    const pending = await seedRequest('pending_practice', [other.unitId]);
    const ended = await seedRequest('ended', [(await seedUnit()).unitId]);
    const expiredUnit = await seedUnit();
    const expired = await seedRequest('accepted', [expiredUnit.unitId], { hoursSinceAccepted: 31 * 24 });
    const missing = await failure(() => insertPracticeCase({ requestId: newUlid(), unitId: unit.unitId }));
    expect(missing).toMatchObject({ code: '23503', constraint: 'cases_source_request_id_fkey', table: 'cases', schema: 'org' });

    const attempts = {
      別組織的申請: () => failure(() => insertCaseAs(asRival, rivalOrg, { requestId, unitId: unit.unitId })),
      種類不對應_包租案件連委託管理申請: () => failure(() => insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'master_lease' })),
      種類不對應_自管租賃案件連委託管理申請: () => failure(() => insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'lease', businessType: 'self_managed' })),
      申請還沒接受: () => failure(() => insertPracticeCase({ requestId: pending, unitId: other.unitId })),
      申請已結束: () => failure(() => insertPracticeCase({ requestId: ended, unitId: expiredUnit.unitId })),
      申請已失效: () => failure(() => insertPracticeCase({ requestId: expired, unitId: expiredUnit.unitId })),
      租賃單位不在申請裡: () => failure(() => insertPracticeCase({ requestId, unitId: other.unitId })),
      案件沒有租賃單位: () => failure(() => insertPracticeCase({ requestId, unitId: null })),
      案件不是草稿: () => failure(() => insertPracticeCase({ requestId, unitId: unit.unitId, state: 'active' })),
    };
    for (const [name, attempt] of Object.entries(attempts)) {
      expect(await attempt(), name).toEqual(missing);
    }
    expect(await caseCount()).toBe(0);
  });

  it('管理者身分（app_owner）也受守門：帶別人的申請一樣被擋', async () => {
    const { unit, requestId } = await acceptedOn('management');
    await expect(seedCase(requestId, unit.unitId, { caseKind: 'management', orgId: rivalOrg })).rejects.toThrow(/cases_source_request_id_fkey/);
  });

  it('申請在建案的同時被屋主結束：後到的建案被擋', async () => {
    const { unit, requestId } = await acceptedOn('management');
    await kit.endRequest(requestId);
    expect(await failure(() => insertPracticeCase({ requestId, unitId: unit.unitId }))).toMatchObject({ code: '23503' });
  });

  it('包租申請：包租案件與轉租案件能連，委託管理案件與租賃案件不能', async () => {
    const { unit, requestId } = await acceptedOn('master_lease');
    expect(await failure(() => insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' }))).not.toBeNull();
    expect(await failure(() => insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'lease', businessType: 'managed' }))).not.toBeNull();
    await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'master_lease' });
    await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'sublease', businessType: null });
    expect(await caseCount()).toBe(2);
  });

  it('委託管理申請：委託管理案件與代管租賃案件能連', async () => {
    const { unit, requestId } = await acceptedOn('management');
    await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'lease', businessType: 'managed' });
    expect(await caseCount()).toBe(2);
  });

  describe('業者因為申請建的分租單位', () => {
    const makeSublet = (sourceUnitId: string) =>
      asPractice(async (tx) => {
        const unitId = newUlid();
        await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [sourceUnitId, unitId, '301']);
        return unitId;
      });

    it('委託管理申請：代管租賃案件能建在分租單位上，委託管理案件與轉租案件不能', async () => {
      const { unit, requestId } = await acceptedOn('management');
      const sublet = await makeSublet(unit.unitId);
      await insertPracticeCase({ requestId, unitId: sublet, caseKind: 'lease', businessType: 'managed' });
      expect(await failure(() => insertPracticeCase({ requestId, unitId: sublet, caseKind: 'management' }))).not.toBeNull();
      expect(await failure(() => insertPracticeCase({ requestId, unitId: sublet, caseKind: 'sublease', businessType: null }))).not.toBeNull();
      expect(await caseCount()).toBe(1);
    });

    it('包租申請：轉租案件能建在分租單位上，包租案件不能', async () => {
      const { unit, requestId } = await acceptedOn('master_lease');
      const sublet = await makeSublet(unit.unitId);
      await insertPracticeCase({ requestId, unitId: sublet, caseKind: 'sublease', businessType: null });
      expect(await failure(() => insertPracticeCase({ requestId, unitId: sublet, caseKind: 'master_lease', businessType: null }))).not.toBeNull();
      expect(await caseCount()).toBe(1);
    });

    it('別份申請建的分租單位、與別人的分租單位都不行', async () => {
      const first = await acceptedOn('management');
      const second = await acceptedOn('management');
      const subletOfFirst = await makeSublet(first.unit.unitId);
      expect(await failure(() => insertPracticeCase({ requestId: second.requestId, unitId: subletOfFirst, caseKind: 'lease', businessType: 'managed' }))).not.toBeNull();
      // 屋主自己建的分租單位：業者的申請不涵蓋它
      const ownersSublet = await asOwner(async (tx) => {
        const unitId = newUlid();
        await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [first.unit.unitId, unitId, '201']);
        return unitId;
      });
      expect(await failure(() => insertPracticeCase({ requestId: first.requestId, unitId: ownersSublet, caseKind: 'lease', businessType: 'managed' }))).not.toBeNull();
    });

    it('申請結束之後，分租單位也不能再建案件', async () => {
      const { unit, requestId } = await acceptedOn('management');
      const sublet = await makeSublet(unit.unitId);
      await kit.endRequest(requestId);
      expect(await failure(() => insertPracticeCase({ requestId, unitId: sublet, caseKind: 'lease', businessType: 'managed' }))).not.toBeNull();
    });
  });

  describe('預檢 registry.request_may_source_case', () => {
    const may = (as: typeof asPractice, requestId: string, unitId: string, caseKind: string, businessType: string | null = null) =>
      as(async (tx) => (await tx.query<{ ok: boolean }>('SELECT registry.request_may_source_case($1, $2, $3, $4) AS ok', [requestId, unitId, caseKind, businessType])).rows[0].ok);

    it('與守門同一個判定：對應的種類 true，不對應的 false', async () => {
      const { unit, requestId } = await acceptedOn('management');
      expect(await may(asPractice, requestId, unit.unitId, 'management')).toBe(true);
      expect(await may(asPractice, requestId, unit.unitId, 'lease', 'managed')).toBe(true);
      expect(await may(asPractice, requestId, unit.unitId, 'master_lease')).toBe(false);
      expect(await may(asPractice, requestId, unit.unitId, 'lease', 'self_managed')).toBe(false);
    });

    it('別的組織、屋主、不存在的申請，與申請無效，回應都是 false', async () => {
      const { unit, requestId } = await acceptedOn('management');
      expect(await may(asRival, requestId, unit.unitId, 'management')).toBe(false);
      expect(await may(asOwner, requestId, unit.unitId, 'management')).toBe(false);
      expect(await may(asPractice, newUlid(), unit.unitId, 'management')).toBe(false);
      await kit.endRequest(requestId);
      expect(await may(asPractice, requestId, unit.unitId, 'management')).toBe(false);
    });
  });
});

describe('建立之後：來源申請不得修改，結束的案件不得復活', () => {
  async function linkedCase(state?: string) {
    const { unit, requestId } = await acceptedOn('management');
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    if (state) await setCaseState(practiceOrg, caseId, state);
    return { unit, requestId, caseId };
  }
  const updateCase = (caseId: string, set: string, params: unknown[] = []) =>
    failure(() => asPractice((tx) => tx.query(`UPDATE org.cases SET ${set} WHERE id = $1`, [caseId, ...params])));

  it('來源申請不能改成空值、別份申請或別的值（app_rw 與 app_owner 都一樣）', async () => {
    const { caseId } = await linkedCase();
    const another = await acceptedOn('management');
    expect(await updateCase(caseId, 'source_request_id = NULL')).toMatchObject({ code: '42501' });
    expect(await updateCase(caseId, 'source_request_id = $2', [another.requestId])).toMatchObject({ code: '42501' });
    await expect(
      owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
        try {
          await db.query('UPDATE org.cases SET source_request_id = NULL WHERE id = $1', [caseId]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
        }
      }),
    ).rejects.toThrow(/不得修改/);
  });

  it('沒有來源申請的案件不能事後掛上來源申請', async () => {
    const { unit, requestId } = await acceptedOn('management');
    const caseId = await insertPracticeCase({ requestId: null, unitId: unit.unitId, caseKind: 'management' });
    expect(await updateCase(caseId, 'source_request_id = $2', [requestId])).toMatchObject({ code: '42501' });
  });

  it('租賃單位、案件種類、業務類型與組織不能改', async () => {
    const { caseId } = await linkedCase();
    const other = await seedUnit();
    expect(await updateCase(caseId, 'rental_unit_id = $2', [other.unitId])).toMatchObject({ code: '42501' });
    expect(await updateCase(caseId, "case_kind = 'master_lease', kind = 'lease'")).not.toBeNull();
    expect(await updateCase(caseId, "rental_unit_id = NULL")).toMatchObject({ code: '42501' });
  });

  it('案件的狀態往前走：鏡像跟著改', async () => {
    const { caseId } = await linkedCase();
    await setCaseState(practiceOrg, caseId, 'signing');
    expect((await mirrorRows())[0].state).toBe('signing');
    await setCaseState(practiceOrg, caseId, 'active');
    expect((await mirrorRows())[0].state).toBe('active');
  });

  it.each(['closed', 'aborted'])('租賃類案件：%s 之後不能改回進行中', async (terminal) => {
    const { unit, requestId } = await acceptedOn('master_lease');
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'master_lease' });
    await setCaseState(practiceOrg, caseId, terminal);
    expect(await updateCase(caseId, "state = 'active'")).toMatchObject({ code: '42501' });
    expect(await updateCase(caseId, "state = 'draft'")).toMatchObject({ code: '42501' });
    expect((await mirrorRows())[0].state).toBe(terminal);
  });

  it.each(['terminated', 'expired', 'aborted'])('委託管理案件：%s 之後不能改回進行中，案件的其他欄位仍能改', async (terminal) => {
    const { caseId } = await linkedCase(terminal);
    expect(await updateCase(caseId, "state = 'active'")).toMatchObject({ code: '42501' });
    expect(await updateCase(caseId, "title = '新標題'")).toBeNull();
  });

  it('案件刪除時鏡像一併刪除', async () => {
    const { caseId } = await linkedCase();
    expect(await caseCount()).toBe(1);
    await owner(async () => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
      try {
        await db.query('DELETE FROM org.cases WHERE id = $1', [caseId]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    expect(await caseCount()).toBe(0);
  });

  it('app_rw 讀不到鏡像表，也寫不進去', async () => {
    await linkedCase();
    await expect(asPractice((tx) => tx.query('SELECT * FROM registry.request_cases'))).rejects.toThrow(/permission denied/);
    await expect(asPractice((tx) => tx.query(`UPDATE registry.request_cases SET state = 'active'`))).rejects.toThrow(/permission denied/);
    await expect(asPractice((tx) => tx.query('DELETE FROM registry.request_cases'))).rejects.toThrow(/permission denied/);
  });
});

describe('registry.request_principal：業者讀委託人', () => {
  const principal = (as: typeof asPractice, requestId: string) =>
    as(async (tx) => (await tx.query('SELECT * FROM registry.request_principal($1)', [requestId])).rows);

  it('申請有效：回送出者的 party ID、姓名與 email，只有這三欄', async () => {
    const { requestId } = await acceptedOn('management');
    const rows = await principal(asPractice, requestId);
    expect(rows).toEqual([{ party_id: ownerParty, display_name: '王大明', email: 'owner-kit@example.com' }]);
    expect(Object.keys(rows[0]).sort()).toEqual(['display_name', 'email', 'party_id']);
  });

  it('屋主組織的其他成員不會被回傳：送出者是誰就回誰', async () => {
    const colleague = newUlid();
    await owner(async () => {
      await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'colleague@example.com', '王太太')`, [colleague]);
    });
    const { requestId } = await acceptedOn('management', { submittedBy: colleague });
    expect(await principal(asPractice, requestId)).toEqual([{ party_id: colleague, display_name: '王太太', email: 'colleague@example.com' }]);
  });

  it('下列情況都與申請不存在逐位元相同（零列）：還沒接受、未接受、已收回、已結束、已失效、舊的申請沒有記錄送出者', async () => {
    const missing = await principal(asPractice, newUlid());
    expect(missing).toEqual([]);
    const cases: Array<[string, () => Promise<string>]> = [
      ['待業者接受', async () => seedRequest('pending_practice', [(await seedUnit()).unitId])],
      ['未接受', async () => seedRequest('declined', [(await seedUnit()).unitId])],
      ['已收回', async () => seedRequest('withdrawn', [(await seedUnit()).unitId])],
      ['已結束', async () => seedRequest('ended', [(await seedUnit()).unitId])],
      ['已失效', async () => seedRequest('accepted', [(await seedUnit()).unitId], { hoursSinceAccepted: 31 * 24 })],
      ['舊的申請', async () => (await acceptedOn('management', { submittedBy: null })).requestId],
    ];
    for (const [name, make] of cases) {
      expect(await principal(asPractice, await make()), name).toEqual(missing);
    }
  });

  it('屋主賣掉房子之後（申請對所有單位都無效）：與申請不存在相同', async () => {
    const { unit, requestId } = await acceptedOn('management');
    expect(await principal(asPractice, requestId)).toHaveLength(1);
    await kit.removeOwnerKey(unit.anchorId);
    expect(await principal(asPractice, requestId)).toEqual([]);
  });

  it('申請含兩個單位，只賣掉一個：仍然有效', async () => {
    const a = await seedUnit();
    const b = await seedUnit();
    const requestId = await seedRequest('accepted', [a.unitId, b.unitId]);
    await kit.removeOwnerKey(a.anchorId);
    expect(await principal(asPractice, requestId)).toHaveLength(1);
    await kit.removeOwnerKey(b.anchorId);
    expect(await principal(asPractice, requestId)).toEqual([]);
  });

  it('已完成的申請：看連結的主要案件。案件生效中有，案件結案後沒有', async () => {
    const { unit, requestId } = await acceptedOn('management', { contractSent: true });
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    // 委託管理案件涵蓋的單位由目前合約的清單決定（MIL-212）
    await attachContract(practiceOrg, caseId, 'draft');
    await setCaseState(practiceOrg, caseId, 'active');
    await kit.setRequestStatus(requestId, 'completed');
    expect(await principal(asPractice, requestId)).toHaveLength(1);
    await setCaseState(practiceOrg, caseId, 'terminated');
    expect(await principal(asPractice, requestId)).toEqual([]);
  });

  it('第三個組織、屋主自己、沒有組織脈絡：零列，與申請不存在相同', async () => {
    const { requestId } = await acceptedOn('management');
    expect(await principal(asRival, requestId)).toEqual([]);
    expect(await principal(asOwner, requestId)).toEqual([]);
    const noContext = await owner(async () => (await db.query('SELECT * FROM registry.request_principal($1)', [requestId])).rows);
    expect(noContext).toEqual([]);
  });

  it('平台營運者的脈絡被拒（42501）', async () => {
    const { requestId } = await acceptedOn('management');
    const denied = await failure(() =>
      owner(async () => {
        await db.query(`SELECT set_config('app.org_id', $1, false)`, [practiceOrg]);
        await db.query(`SELECT set_config('app.operator_id', 'op-1', false)`);
        try {
          await db.query('SELECT * FROM registry.request_principal($1)', [requestId]);
        } finally {
          await db.query(`SELECT set_config('app.org_id', '', false)`);
          await db.query(`SELECT set_config('app.operator_id', '', false)`);
        }
      }),
    );
    expect(denied?.code).toBe('42501');
  });

  it('app_rw 不能直接讀 submitted_by_party_id（申請表沒有權限）', async () => {
    await expect(asPractice((tx) => tx.query('SELECT submitted_by_party_id FROM registry.mandate_requests'))).rejects.toThrow(/permission denied/);
  });
});

describe('registry.mark_request_contract_sent', () => {
  const mark = (as: typeof asPractice, requestId: string, caseId: string, now: Date = new Date()) =>
    as(async (tx) => (await tx.query<{ outcome: string }>('SELECT * FROM registry.mark_request_contract_sent($1, $2, $3)', [requestId, caseId, now])).rows[0].outcome);

  async function sendable(kind: 'management' | 'master_lease' = 'management', options: { hoursSinceAccepted?: number } = {}) {
    const { unit, requestId } = await acceptedOn(kind, options);
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: kind });
    await setCaseState(practiceOrg, caseId, 'signing');
    return { unit, requestId, caseId };
  }

  it('第一次寫入：記下時間，申請不再因為 30 天沒送約而失效', async () => {
    const { unit, requestId, caseId } = await sendable('management', { hoursSinceAccepted: 700 });
    const now = new Date();
    expect(await mark(asPractice, requestId, caseId, now)).toBe('marked');
    expect((await requestRow(requestId)).contract_sent_at?.toISOString()).toBe(now.toISOString());
    // 接受後 800 小時，已送出合約的申請仍然有效
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '800 hours' WHERE id = $1`, [requestId]);
    });
    expect(await validForUnit(requestId, unit.unitId)).toBe(true);
  });

  it('重複呼叫：回 already_marked，值不變', async () => {
    const { requestId, caseId } = await sendable();
    const first = new Date();
    await mark(asPractice, requestId, caseId, first);
    expect(await mark(asPractice, requestId, caseId, new Date(first.getTime() + 60_000))).toBe('already_marked');
    expect((await requestRow(requestId)).contract_sent_at?.toISOString()).toBe(first.toISOString());
  });

  it('住宅包租申請同樣適用', async () => {
    const { requestId, caseId } = await sendable('master_lease');
    expect(await mark(asPractice, requestId, caseId)).toBe('marked');
  });

  it('案件還是草稿：case_not_sent，什麼都不寫（草稿案件不能用來延長申請）', async () => {
    const { unit, requestId } = await acceptedOn('management');
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    expect(await mark(asPractice, requestId, caseId)).toBe('case_not_sent');
    expect((await requestRow(requestId)).contract_sent_at).toBeNull();
  });

  it('案件不是申請的主要案件：not_primary_case', async () => {
    const { unit, requestId } = await acceptedOn('management');
    const leaseCase = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'lease', businessType: 'managed' });
    await setCaseState(practiceOrg, leaseCase, 'signing');
    expect(await mark(asPractice, requestId, leaseCase)).toBe('not_primary_case');
    expect((await requestRow(requestId)).contract_sent_at).toBeNull();
  });

  it('已失效的申請不能靠它復活，傳過去的時間也不行', async () => {
    const { requestId, caseId } = await sendable('management', { hoursSinceAccepted: 1 });
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '800 hours' WHERE id = $1`, [requestId]);
    });
    expect(await mark(asPractice, requestId, caseId)).toBe('not_accepted');
    const past = await failure(() => mark(asPractice, requestId, caseId, new Date(Date.now() - 800 * 3_600_000 + 3_600_000 * 700)));
    expect(past?.code).toBe('22023');
    expect((await requestRow(requestId)).contract_sent_at).toBeNull();
  });

  it('p_now 晚於資料庫時間 5 分鐘以上也被拒', async () => {
    const { requestId, caseId } = await sendable();
    expect((await failure(() => mark(asPractice, requestId, caseId, new Date(Date.now() + 10 * 60_000))))?.code).toBe('22023');
  });

  it('申請已結束或已完成：not_accepted', async () => {
    const { requestId, caseId } = await sendable();
    await kit.setRequestStatus(requestId, 'completed');
    expect(await mark(asPractice, requestId, caseId)).toBe('not_accepted');
  });

  it('營運者脈絡與沒有組織的脈絡被拒（42501）；只有組織、沒有成員的脈絡（簽署事件的處理）能呼叫', async () => {
    const { requestId, caseId } = await sendable();
    const callAs = (context: Record<string, string>) =>
      failure(() =>
        owner(async () => {
          for (const [key, value] of Object.entries(context)) await db.query(`SELECT set_config($1, $2, false)`, [key, value]);
          try {
            await db.query('SELECT * FROM registry.mark_request_contract_sent($1, $2, now())', [requestId, caseId]);
          } finally {
            for (const key of Object.keys(context)) await db.query(`SELECT set_config($1, '', false)`, [key]);
          }
        }),
      );
    expect((await callAs({ 'app.org_id': practiceOrg, 'app.party_id': practiceParty, 'app.operator_id': 'op-1' }))?.code).toBe('42501');
    expect((await callAs({ 'app.party_id': practiceParty }))?.code).toBe('42501');
    const orgOnly = await withTx({ kind: 'org', orgId: practiceOrg }, async (tx) => (await tx.query<{ outcome: string }>('SELECT * FROM registry.mark_request_contract_sent($1, $2, now())', [requestId, caseId])).rows[0].outcome);
    expect(orgOnly).toBe('marked');
  });
});

describe('registry.complete_request_for_case：完成申請，與完成之後的有效判定', () => {
  const complete = (as: typeof asPractice, requestId: string, caseId: string, now: Date = new Date()) =>
    as(async (tx) => (await tx.query<{ outcome: string }>('SELECT * FROM registry.complete_request_for_case($1, $2, $3)', [requestId, caseId, now])).rows[0].outcome);

  /** 案件已生效，合約已全員簽完。 */
  async function finished(kind: 'management' | 'master_lease' = 'management') {
    const { unit, requestId } = await acceptedOn(kind, { contractSent: true });
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: kind });
    await attachContract(practiceOrg, caseId, 'completed');
    await setCaseState(practiceOrg, caseId, 'active');
    return { unit, requestId, caseId };
  }

  it('合約全員簽完、案件生效：申請轉成 completed，業者仍然有效', async () => {
    const { unit, requestId, caseId } = await finished();
    expect(await complete(asPractice, requestId, caseId)).toBe('completed');
    expect((await requestRow(requestId)).status).toBe('completed');
    expect(await validForUnit(requestId, unit.unitId)).toBe(true);
  });

  it('還沒標記送出就完成：補上 contract_sent_at', async () => {
    const { unit, requestId } = await acceptedOn('master_lease');
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'master_lease' });
    await attachContract(practiceOrg, caseId);
    await setCaseState(practiceOrg, caseId, 'active');
    expect(await complete(asPractice, requestId, caseId)).toBe('completed');
    expect((await requestRow(requestId)).contract_sent_at).not.toBeNull();
  });

  it('完成之後案件結案：業者對這個單位無效；案件不能再改回生效中', async () => {
    const { unit, requestId, caseId } = await finished();
    await complete(asPractice, requestId, caseId);
    await setCaseState(practiceOrg, caseId, 'terminated');
    expect(await validForUnit(requestId, unit.unitId)).toBe(false);
    await expect(setCaseState(practiceOrg, caseId, 'active')).rejects.toThrow(/不得改回進行中/);
    expect(await validForUnit(requestId, unit.unitId)).toBe(false);
  });

  it('重複呼叫：already_completed，什麼都不改', async () => {
    const { requestId, caseId } = await finished();
    await complete(asPractice, requestId, caseId);
    expect(await complete(asPractice, requestId, caseId)).toBe('already_completed');
  });

  it('合約還沒簽完（簽署中的合約、沒有合約、案件還在簽署中）：contract_not_completed', async () => {
    const { unit, requestId } = await acceptedOn('management', { contractSent: true });
    const noContract = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await setCaseState(practiceOrg, noContract, 'active');
    expect(await complete(asPractice, requestId, noContract)).toBe('contract_not_completed');
    const signing = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await attachContract(practiceOrg, signing, 'awaiting_tenant');
    await setCaseState(practiceOrg, signing, 'active');
    expect(await complete(asPractice, requestId, signing)).toBe('contract_not_completed');
    const stillSigning = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await attachContract(practiceOrg, stillSigning, 'completed');
    await setCaseState(practiceOrg, stillSigning, 'signing');
    expect(await complete(asPractice, requestId, stillSigning)).toBe('contract_not_completed');
    expect((await requestRow(requestId)).status).toBe('accepted');
  });

  it('案件不是申請的主要案件：not_primary_case', async () => {
    const { unit, requestId } = await acceptedOn('master_lease', { contractSent: true });
    const sublease = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'sublease', businessType: null });
    await attachContract(practiceOrg, sublease);
    await setCaseState(practiceOrg, sublease, 'active');
    expect(await complete(asPractice, requestId, sublease)).toBe('not_primary_case');
  });

  it('申請已結束或已失效：not_accepted', async () => {
    const ended = await finished();
    await kit.endRequest(ended.requestId);
    expect(await complete(asPractice, ended.requestId, ended.caseId)).toBe('not_accepted');
    const { unit, requestId } = await acceptedOn('management', { contractSent: false });
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await attachContract(practiceOrg, caseId);
    await setCaseState(practiceOrg, caseId, 'active');
    await owner(async () => {
      await db.query(`UPDATE registry.mandate_requests SET accepted_at = now() - interval '800 hours' WHERE id = $1`, [requestId]);
    });
    expect(await complete(asPractice, requestId, caseId)).toBe('not_accepted');
  });

  it('時間不在容許範圍：22023', async () => {
    const { requestId, caseId } = await finished();
    expect((await failure(() => complete(asPractice, requestId, caseId, new Date(Date.now() - 3_600_000))))?.code).toBe('22023');
  });

  it('申請含兩個單位：各單位的案件各自決定自己的有效，完成之後以涵蓋那個單位的案件為準', async () => {
    const a = await seedUnit();
    const b = await seedUnit();
    const requestId = await seedRequest('accepted', [a.unitId, b.unitId], { contractSent: true });
    const caseA = await insertPracticeCase({ requestId, unitId: a.unitId, caseKind: 'management' });
    const caseB = await insertPracticeCase({ requestId, unitId: b.unitId, caseKind: 'management' });
    await attachContract(practiceOrg, caseA);
    await setCaseState(practiceOrg, caseA, 'active');
    await attachContract(practiceOrg, caseB);
    await setCaseState(practiceOrg, caseB, 'active');
    expect(await complete(asPractice, requestId, caseA)).toBe('completed');
    expect(await validForUnit(requestId, a.unitId)).toBe(true);
    expect(await validForUnit(requestId, b.unitId)).toBe(true);
    await setCaseState(practiceOrg, caseA, 'terminated');
    expect(await validForUnit(requestId, a.unitId)).toBe(false);
    expect(await validForUnit(requestId, b.unitId)).toBe(true);
  });

  // MIL-266：住宅包租申請含多個租賃單位時，每個單位各擬一份包租合約。第一份簽完不能讓其他單位失效。
  describe('住宅包租申請含兩個租賃單位（MIL-266）', () => {
    async function twoUnits() {
      const a = await seedUnit();
      const b = await seedUnit();
      const requestId = await seedRequest('accepted', [a.unitId, b.unitId], { kind: 'master_lease', contractSent: true });
      return { a, b, requestId };
    }
    /** 單位的包租案件已生效，合約已全員簽完。 */
    async function activeMasterLease(requestId: string, unitId: string) {
      const caseId = await insertPracticeCase({ requestId, unitId, caseKind: 'master_lease' });
      await attachContract(practiceOrg, caseId, 'completed');
      await setCaseState(practiceOrg, caseId, 'active');
      return caseId;
    }
    const mayDraft = (requestId: string, unitId: string) =>
      asPractice(async (tx) => (await tx.query<{ ok: boolean }>(`SELECT registry.request_may_source_case($1, $2, 'master_lease', NULL) AS ok`, [requestId, unitId])).rows[0].ok);

    it('第一份合約全員簽完後，第二個單位仍然能擬約：申請維持已接受，伺服器端的預檢與建案都通過', async () => {
      const { a, b, requestId } = await twoUnits();
      const caseA = await activeMasterLease(requestId, a.unitId);
      expect(await complete(asPractice, requestId, caseA)).toBe('units_pending');
      expect((await requestRow(requestId)).status).toBe('accepted');
      expect(await validForUnit(requestId, a.unitId)).toBe(true);
      expect(await validForUnit(requestId, b.unitId)).toBe(true);
      expect(await mayDraft(requestId, b.unitId)).toBe(true);
      const caseB = await insertPracticeCase({ requestId, unitId: b.unitId, caseKind: 'master_lease' });
      expect(caseB).toBeTruthy();
    });

    it('每個單位都有生效的包租案件之後，申請才轉成已完成', async () => {
      const { a, b, requestId } = await twoUnits();
      const caseA = await activeMasterLease(requestId, a.unitId);
      expect(await complete(asPractice, requestId, caseA)).toBe('units_pending');
      const caseB = await activeMasterLease(requestId, b.unitId);
      expect(await complete(asPractice, requestId, caseB)).toBe('completed');
      expect((await requestRow(requestId)).status).toBe('completed');
      expect(await validForUnit(requestId, a.unitId)).toBe(true);
      expect(await validForUnit(requestId, b.unitId)).toBe(true);
    });

    it('第二個單位的合約已送簽（signing）：第一份簽完時申請就完成，第二個單位靠自己的案件維持有效', async () => {
      const { a, b, requestId } = await twoUnits();
      const caseB = await insertPracticeCase({ requestId, unitId: b.unitId, caseKind: 'master_lease' });
      await attachContract(practiceOrg, caseB, 'awaiting_tenant');
      await setCaseState(practiceOrg, caseB, 'signing');
      const caseA = await activeMasterLease(requestId, a.unitId);
      expect(await complete(asPractice, requestId, caseA)).toBe('completed');
      expect(await validForUnit(requestId, b.unitId)).toBe(true);
    });

    it('第二個單位只有草稿或已中止的案件：申請維持已接受，能重新擬約', async () => {
      const { a, b, requestId } = await twoUnits();
      const draftB = await insertPracticeCase({ requestId, unitId: b.unitId, caseKind: 'master_lease' });
      const caseA = await activeMasterLease(requestId, a.unitId);
      expect(await complete(asPractice, requestId, caseA)).toBe('units_pending');
      await setCaseState(practiceOrg, draftB, 'aborted');
      expect((await requestRow(requestId)).status).toBe('accepted');
      expect(await mayDraft(requestId, b.unitId)).toBe(true);
    });

    it('等待其他單位時，沒有標記送出的申請也補上 contract_sent_at，30 天期限不再適用', async () => {
      const a = await seedUnit();
      const b = await seedUnit();
      const requestId = await seedRequest('accepted', [a.unitId, b.unitId], { kind: 'master_lease' });
      const caseA = await activeMasterLease(requestId, a.unitId);
      expect(await complete(asPractice, requestId, caseA)).toBe('units_pending');
      expect((await requestRow(requestId)).contract_sent_at).not.toBeNull();
    });

    it('屋主賣掉第二個單位：不再等它，第一份簽完就完成', async () => {
      const { a, b, requestId } = await twoUnits();
      await kit.removeOwnerKey(b.anchorId);
      const caseA = await activeMasterLease(requestId, a.unitId);
      expect(await complete(asPractice, requestId, caseA)).toBe('completed');
    });
  });

  it('包租申請完成後，轉租案件在進行中也不能讓已結案的包租案件的申請繼續有效', async () => {
    const { unit, requestId, caseId } = await finished('master_lease');
    await complete(asPractice, requestId, caseId);
    const sublease = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'sublease', businessType: null });
    await setCaseState(practiceOrg, sublease, 'active');
    expect(await validForUnit(requestId, unit.unitId)).toBe(true);
    await setCaseState(practiceOrg, caseId, 'closed');
    expect(await validForUnit(requestId, unit.unitId)).toBe(false);
  });
});

describe('完成之後，0101 用到有效判定的函式一起跟著連結的案件變', () => {
  /** 已完成的委託管理申請，主要案件生效中。業者先建一個分租單位（申請有效時建的）。 */
  async function completedWithSublet() {
    const { unit, requestId } = await acceptedOn('management', { contractSent: true });
    const subletUnit = await asPractice(async (tx) => {
      const unitId = newUlid();
      await tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unit.unitId, unitId, '301']);
      return unitId;
    });
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await attachContract(practiceOrg, caseId);
    await setCaseState(practiceOrg, caseId, 'active');
    await asPractice((tx) => tx.query('SELECT * FROM registry.complete_request_for_case($1, $2, now())', [requestId, caseId]));
    expect((await requestRow(requestId)).status).toBe('completed');
    return { unit, requestId, caseId, subletUnit };
  }
  const readAll = (requestId: string, unitId: string, subletUnit: string) =>
    asPractice(async (tx) => ({
      grantsMain: (await tx.query<{ ok: boolean }>('SELECT registry.request_grants_property($1, $2) AS ok', [requestId, unitId])).rows[0].ok,
      grantsSublet: (await tx.query<{ ok: boolean }>('SELECT registry.request_grants_property($1, $2) AS ok', [requestId, subletUnit])).rows[0].ok,
      unitGrants: (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [unitId])).rows,
      subletGrants: (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [subletUnit])).rows,
      verification: (await tx.query('SELECT * FROM registry.accepted_unit_verification($1)', [unitId])).rows,
      anchors: (await tx.query('SELECT unit_id FROM registry.get_anchors_for_units($1::text[])', [[unitId, subletUnit]])).rows,
      siblings: (await tx.query('SELECT unit_id FROM registry.get_sibling_units($1)', [unitId])).rows,
      consent: (await tx.query<{ ok: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [requestId, unitId])).rows[0].ok,
    }));

  it('主要案件生效中：每個函式都認得業者，包含分租單位', async () => {
    const { unit, requestId, subletUnit } = await completedWithSublet();
    const seen = await readAll(requestId, unit.unitId, subletUnit);
    expect(seen.grantsMain).toBe(true);
    expect(seen.grantsSublet).toBe(true);
    expect(seen.unitGrants).toEqual([{ request_id: requestId, kind: 'management' }]);
    expect(seen.subletGrants).toEqual([{ request_id: requestId, kind: 'management' }]);
    expect(seen.verification).toHaveLength(1);
    expect(seen.anchors).toHaveLength(2);
    expect(seen.consent).toBe(true);
    // 業者還能在受託的物件上新增分租單位
    await asPractice((tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unit.unitId, newUlid(), '302']));
  });

  it('主要案件終止：每個函式都與沒有申請相同，不能再新增分租單位', async () => {
    const { unit, requestId, caseId, subletUnit } = await completedWithSublet();
    await setCaseState(practiceOrg, caseId, 'terminated');
    const seen = await readAll(requestId, unit.unitId, subletUnit);
    expect(seen).toEqual({ grantsMain: false, grantsSublet: false, unitGrants: [], subletGrants: [], verification: [], anchors: [], siblings: [], consent: false });
    // 與申請不存在、第三個組織逐位元相同
    const none = JSON.stringify(await readAll(newUlid(), newUlid(), newUlid()));
    expect(JSON.stringify(seen)).toBe(none);
    expect(JSON.stringify(await asRival(async (tx) => (await tx.query('SELECT * FROM registry.caller_unit_grants($1)', [unit.unitId])).rows))).toBe('[]');
    // 閘關上：與別人的單位一樣得到 P0002
    const blocked = await failure(() => asPractice((tx) => tx.query('SELECT * FROM registry.create_sublet_unit($1, $2, $3, NULL)', [unit.unitId, newUlid(), '303'])));
    expect(blocked?.code).toBe('P0002');
    // 業者自己的案件與案件快照還在，讀得到
    expect(await asPractice(async (tx) => (await tx.query('SELECT id FROM org.cases WHERE id = $1', [caseId])).rows)).toEqual([{ id: caseId }]);
  });

  it('申請完成之後不能再建第二個委託管理案件（0112），所以主要案件結束後，申請對所有單位都無效', async () => {
    const { unit, requestId, caseId, subletUnit } = await completedWithSublet();
    // 業者不能靠另建第二個案件，在主要案件結束之後讓申請繼續有效
    expect((await failure(() => insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' })))?.code).toBe('42501');
    expect((await readAll(requestId, unit.unitId, subletUnit)).grantsMain).toBe(true);
    await setCaseState(practiceOrg, caseId, 'terminated');
    expect((await readAll(requestId, unit.unitId, subletUnit)).grantsMain).toBe(false);
  });
});

describe('第三個組織與屋主呼叫三個函式：回應與申請不存在相同', () => {
  it('request_principal、mark_request_contract_sent、complete_request_for_case', async () => {
    const { unit, requestId } = await acceptedOn('management', { contractSent: true });
    const caseId = await insertPracticeCase({ requestId, unitId: unit.unitId, caseKind: 'management' });
    await attachContract(practiceOrg, caseId);
    await setCaseState(practiceOrg, caseId, 'active');
    const call = (as: typeof asPractice, fn: string, request: string, kase: string | null) =>
      as(async (tx) => (kase === null ? await tx.query(`SELECT * FROM registry.${fn}($1)`, [request]) : await tx.query(`SELECT * FROM registry.${fn}($1, $2, now())`, [request, kase])).rows);
    const probes: Array<[string, string | null]> = [
      ['request_principal', null],
      ['mark_request_contract_sent', caseId],
      ['complete_request_for_case', caseId],
    ];
    for (const [fn, kase] of probes) {
      const missing = await call(asRival, fn, newUlid(), kase === null ? null : newUlid());
      expect(await call(asRival, fn, requestId, kase), `${fn}（乙業者）`).toEqual(missing);
      expect(await call(asOwner, fn, requestId, kase), `${fn}（屋主）`).toEqual(missing);
    }
    // 乙業者什麼都沒改到
    expect((await requestRow(requestId)).status).toBe('accepted');
  });

  it('自己的申請、別人組織的案件：與案件不存在相同', async () => {
    const { requestId } = await acceptedOn('management', { contractSent: true });
    const rivalUnit = await seedUnit();
    const rivalCase = await seedCase(null, rivalUnit.unitId, { caseKind: 'management', orgId: rivalOrg, state: 'active' });
    for (const fn of ['mark_request_contract_sent', 'complete_request_for_case']) {
      const missing = await asPractice(async (tx) => (await tx.query(`SELECT * FROM registry.${fn}($1, $2, now())`, [requestId, newUlid()])).rows);
      const foreign = await asPractice(async (tx) => (await tx.query(`SELECT * FROM registry.${fn}($1, $2, now())`, [requestId, rivalCase])).rows);
      expect(foreign).toEqual(missing);
      expect(missing).toEqual([{ outcome: 'not_found' }]);
    }
  });
});
