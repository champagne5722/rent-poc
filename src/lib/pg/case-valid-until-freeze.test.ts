import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '../case-store/entry-test-kit';
import { withTx } from './database';
import { setupRouteDb, TEST_PARTY_ID, type RouteDb } from './route-test-kit';
import { newUlid } from './ulid';

// 觸發器 cases_valid_until_freeze（0119，MIL-245）：案件離開草稿後，org.cases.valid_until 不得修改。
// 連線是 PGlite 的 app_rw，也就是業者自己的身分。業者對自己組織的 org.cases 有 UPDATE 權限，這個觸發器是唯一的欄位守門。
// 計時器把案件轉成 expired 只改狀態，不受影響（mandate-expiry.test.ts 另有端到端）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const WANG = newUlid();

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang-freeze@example.com', '王先生')`, [WANG]);
  });
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

const asPractice = <T,>(fn: (query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, (tx) => fn((sql, params) => tx.query(sql, params)));

const validUntilOf = async (caseId: string) =>
  (await asPractice((q) => q(`SELECT to_char(valid_until, 'YYYY-MM-DD') AS v FROM org.cases WHERE id = $1`, [caseId]))).rows[0].v as string | null;

/** 草稿的委託管理案件，來源申請已接受、還沒完成。 */
async function draftMandate(validUntil: string | null = null): Promise<string> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const caseId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(
      `INSERT INTO org.cases (id, org_id, kind, state, case_kind, title, rental_unit_id, source_request_id, valid_until)
       VALUES ($1, $2, 'management', 'draft', 'management', '測試委託管理案件', $3, $4, $5::date)`,
      [caseId, kit.orgA, granted.unitId, granted.requestId, validUntil],
    );
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return caseId;
}

/** 沒有來源申請的委託管理案件（紙本核對、舊資料）。 */
async function unsourcedMandate(state: string): Promise<string> {
  const caseId = newUlid();
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query(`INSERT INTO org.cases (id, org_id, kind, state, case_kind, title) VALUES ($1, $2, 'management', $3, 'management', '紙本委託管理案件')`, [caseId, kit.orgA, state]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
  return caseId;
}

const setValidUntil = (caseId: string, value: string | null) =>
  asPractice((q) => q(`UPDATE org.cases SET valid_until = $2::date WHERE id = $1`, [caseId, value]));

describe('草稿：業者能寫 valid_until（送簽時由程式寫入）', () => {
  it('草稿能設定、修改、清除', async () => {
    const caseId = await draftMandate();
    await setValidUntil(caseId, '2027-11-30');
    expect(await validUntilOf(caseId)).toBe('2027-11-30');
    await setValidUntil(caseId, '2028-01-31');
    expect(await validUntilOf(caseId)).toBe('2028-01-31');
    await setValidUntil(caseId, null);
    expect(await validUntilOf(caseId)).toBeNull();
  });
});

describe('離開草稿之後：不得修改，延長、縮短與清除都一樣', () => {
  it.each(['signing', 'active', 'terminated', 'expired'])('案件在 %s：改成別的日期、改成空值都被擋下（42501），值不變', async (state) => {
    const caseId = await draftMandate('2027-11-30');
    await asPractice((q) => q(`UPDATE org.cases SET state = $2 WHERE id = $1`, [caseId, state]));
    await expect(setValidUntil(caseId, '2099-12-31')).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('離開草稿') });
    await expect(setValidUntil(caseId, null)).rejects.toMatchObject({ code: '42501' });
    expect(await validUntilOf(caseId)).toBe('2027-11-30');
  });

  it('同一個 UPDATE 同時把狀態改回 draft 與改 valid_until：被擋下', async () => {
    const caseId = await draftMandate('2027-11-30');
    await asPractice((q) => q(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]));
    await expect(asPractice((q) => q(`UPDATE org.cases SET state = 'draft', valid_until = '2099-12-31' WHERE id = $1`, [caseId]))).rejects.toMatchObject({ code: '42501' });
    expect(await validUntilOf(caseId)).toBe('2027-11-30');
  });

  it('值沒有變的 UPDATE 照過：只改狀態、或把 valid_until 設成同一個值', async () => {
    const caseId = await draftMandate('2027-11-30');
    await asPractice((q) => q(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [caseId]));
    await setValidUntil(caseId, '2027-11-30');
    await asPractice((q) => q(`UPDATE org.cases SET state = 'terminated' WHERE id = $1`, [caseId]));
    expect(await validUntilOf(caseId)).toBe('2027-11-30');
  });

  it('沒有來源申請的案件也受限：離開草稿後不得修改', async () => {
    const caseId = await unsourcedMandate('active');
    await expect(setValidUntil(caseId, '2099-12-31')).rejects.toMatchObject({ code: '42501' });
    const draft = await unsourcedMandate('draft');
    await setValidUntil(draft, '2027-11-30');
    expect(await validUntilOf(draft)).toBe('2027-11-30');
  });
});

describe('申請完成之後：就算把狀態改回 draft 也不能改（分步繞過）', () => {
  it('完成的委託，業者把狀態改回 draft，再改 valid_until：被擋下，值不變', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair'], validUntil: '2027-11-30' });
    // 第一步：把狀態改回 draft（案件改狀態不在這個觸發器的範圍）。第二步：改 valid_until
    await asPractice((q) => q(`UPDATE org.cases SET state = 'draft' WHERE id = $1`, [mandate.caseId]));
    await expect(setValidUntil(mandate.caseId, '2099-12-31')).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('申請完成') });
    expect(await validUntilOf(mandate.caseId)).toBe('2027-11-30');
  });

  it('完成的委託，清成空值（讓計時器永遠不掃它）也被擋下', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
    const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: WANG, scopes: ['repair'], validUntil: '2027-11-30' });
    await expect(setValidUntil(mandate.caseId, null)).rejects.toMatchObject({ code: '42501' });
    expect(await validUntilOf(mandate.caseId)).toBe('2027-11-30');
  });
});

describe('觸發器函式的權限', () => {
  it('app_rw 不能直接呼叫觸發器函式，search_path 固定', async () => {
    await expect(asPractice((q) => q('SELECT registry.guard_case_valid_until()'))).rejects.toThrow(/permission denied/);
    const { rows } = await kit.asOwner((db) =>
      db.query<{ prosecdef: boolean; proconfig: string[] | null }>(
        `SELECT p.prosecdef, p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'registry' AND p.proname = 'guard_case_valid_until'`,
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].prosecdef).toBe(true);
    expect(rows[0].proconfig?.some((c) => c.startsWith('search_path='))).toBe(true);
  });
});
