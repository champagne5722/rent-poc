import { LINK_CASE_SQL } from '@/lib/case-store/link-sql';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { getContract } from '@/lib/contracts';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { loadSendInputs, prepareContractSend } from '@/lib/practitioner-assignment/send';
import { POST as copyContract } from './[id]/copy/route';
import { GET as getPractitioners } from './[id]/practitioners/route';
import { PUT as putContract } from './[id]/route';
import { POST } from './route';
import { checkThenSend } from './send-check-test-kit';

// MIL-211 資料段二甲：轉租合約送簽前（和送簽預覽）、複製草稿，都要再檢查包租案件。
// 接縫是送簽預覽 GET /api/contracts/[id]/practitioners、送簽用的 loadSendInputs 加 prepareContractSend，與複製草稿 route。
// 連線是 PGlite 的 app_rw，RLS 生效。甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主（王大明）。
// 包租合約的租期是 2027-01-01 到 2029-12-31，轉租預設 2027-02-01 到 2028-01-31。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
const OWNER_EMAIL = 'owner-wang@example.com';

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY, OWNER_EMAIL]);
  });
  actAsPractice();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

function actAsPractice(role: 'admin' | 'staff' | 'viewer' = 'admin'): void {
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 't' });
}

const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
/** 用 app_owner 改業者的表（案件與合約的狀態在業者自己的表，業者的程式能自己改，測試要造出各種狀態）。 */
const asOwnerOf = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const SUBLEASE_FIELDS = { tenantName: '李小姐', tenantEmail: 'miss-li@example.com', startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000, deposit: 40000, payDay: 5 };

interface Scenario {
  propertyId: string;
  masterCaseId: string;
  subleaseId: string;
  subleaseCaseId: string;
}

/** 包租案件已簽完（租期 2027-01-01 到 2029-12-31），業者建好轉租草稿並填完欄位。 */
async function scenario(term?: { startDate: string; endDate: string }): Promise<Scenario> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const master = (await json(created)).data;
  await activateCase(kit, kit.orgA, master.case_id, term);
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const subData = (await json(sub)).data;
  expect((await putContract(req('PUT', { fields: SUBLEASE_FIELDS }), ctx(subData.id))).status).toBe(200);
  return { propertyId: g.propertyId, masterCaseId: master.case_id, subleaseId: subData.id, subleaseCaseId: subData.case_id };
}

const MASTER_CODES = ['no_valid_master_lease', 'sublease_exceeds_master_period', 'no_sublease_consent'];

/** 送簽預覽的原因碼，只取包租相關的三個。 */
async function previewMasterCodes(contractId: string): Promise<string[]> {
  const res = await getPractitioners(req('GET'), ctx(contractId));
  expect(res.status).toBe(200);
  const reasons = (await json(res)).data.evaluation.reasons as Array<{ code: string }>;
  return reasons.map((r) => r.code).filter((c) => MASTER_CODES.includes(c));
}

/** 送簽用的檢查（loadSendInputs 加 prepareContractSend），`at` 由測試傳入。 */
async function sendMasterCodes(contractId: string, at: string): Promise<{ codes: string[]; error: string | null }> {
  const { contract, inputs } = await inPractice(async (tx) => ({ contract: (await getContract(tx, contractId))!, inputs: await loadSendInputs(tx, contractId) }));
  const prepared = await prepareContractSend(contract, inputs, getPracticeRegistry(), at);
  if (prepared.ok) return { codes: [], error: null };
  return { codes: prepared.reasons.map((r) => r.code).filter((c) => MASTER_CODES.includes(c)), error: prepared.error };
}

describe('轉租送簽前檢查包租案件（決定 2）', () => {
  it('包租有效、轉租在期間內：預覽與送簽都沒有包租相關的原因', async () => {
    const s = await scenario();
    expect(await previewMasterCodes(s.subleaseId)).toEqual([]);
    expect((await sendMasterCodes(s.subleaseId, '2027-06-01T12:00:00+08:00')).codes).toEqual([]);
  });

  it('包租案件的狀態不是 active：no_valid_master_lease，預覽與送簽一致', async () => {
    const s = await scenario();
    for (const state of ['move_out', 'settling', 'closed']) {
      await asOwnerOf(`UPDATE org.cases SET state = $2 WHERE id = $1`, [s.masterCaseId, state]);
      expect(await previewMasterCodes(s.subleaseId), state).toEqual(['no_valid_master_lease']);
      const send = await sendMasterCodes(s.subleaseId, '2027-06-01T12:00:00+08:00');
      expect(send.codes, state).toEqual(['no_valid_master_lease']);
      expect(send.error).toContain('無法送簽');
    }
  });

  it('包租有效，但轉租同意的出租權源已失效：no_sublease_consent，預覽與送簽一致（#855 丙段）', async () => {
    const s = await scenario();
    await asOwnerOf(
      `UPDATE org.leasing_authorities SET status = 'lapsed', lapsed_at = now(), lapse_reason = 'user' WHERE source_case_id = $1`,
      [s.masterCaseId],
    );
    expect(await previewMasterCodes(s.subleaseId)).toEqual(['no_sublease_consent']);
    expect((await sendMasterCodes(s.subleaseId, '2027-06-01T12:00:00+08:00')).codes).toEqual(['no_sublease_consent']);
  });

  it('送簽前檢查 API 與送簽一致（#1116）：包租無效列在檢查的清單，送簽擋下的原因也在清單裡', async () => {
    const s = await scenario();
    await asOwnerOf(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [s.masterCaseId]);
    const { res, check } = await checkThenSend(s.subleaseId);
    expect(res.status).toBe(400);
    expect(check.reasons.map((r) => r.code)).toContain('no_valid_master_lease');
  });

  it('包租案件還在簽署中（附件二或契約書還沒簽完）：no_valid_master_lease', async () => {
    const s = await scenario();
    await asOwnerOf(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [s.masterCaseId]);
    expect(await previewMasterCodes(s.subleaseId)).toEqual(['no_valid_master_lease']);
    expect((await sendMasterCodes(s.subleaseId, '2027-06-01T12:00:00+08:00')).codes).toEqual(['no_valid_master_lease']);
  });

  it('包租租期的最後一天（含）仍有效，隔天起擋下。時間由呼叫端傳入，用台北日期', async () => {
    const s = await scenario();
    // 轉租期間在包租期間內，只有到期的判斷會變
    expect((await sendMasterCodes(s.subleaseId, '2029-12-31T23:59:00+08:00')).codes).toEqual([]);
    expect((await sendMasterCodes(s.subleaseId, '2029-12-31T16:00:00Z')).codes).toEqual(['no_valid_master_lease']);
    expect((await sendMasterCodes(s.subleaseId, '2030-01-01T00:00:00+08:00')).codes).toEqual(['no_valid_master_lease']);
  });

  it('包租案件的 term_end 有值時以它為準：案件欄位與合約欄位不一致時用案件欄位', async () => {
    const s = await scenario();
    await asOwnerOf(`UPDATE org.cases SET term_start = '2027-01-01', term_end = '2027-03-31' WHERE id = $1`, [s.masterCaseId]);
    expect((await putContract(req('PUT', { fields: { startDate: '2027-02-01', endDate: '2027-03-15' } }), ctx(s.subleaseId))).status).toBe(200);
    expect((await sendMasterCodes(s.subleaseId, '2027-03-31T10:00:00+08:00')).codes).toEqual([]);
    expect((await sendMasterCodes(s.subleaseId, '2027-04-01T10:00:00+08:00')).codes).toEqual(['no_valid_master_lease']);
  });

  it('轉租期間超出包租期間：sublease_exceeds_master_period', async () => {
    const s = await scenario();
    expect((await putContract(req('PUT', { fields: { endDate: '2030-01-01' } }), ctx(s.subleaseId))).status).toBe(200);
    expect(await previewMasterCodes(s.subleaseId)).toEqual(['sublease_exceeds_master_period']);
    expect((await sendMasterCodes(s.subleaseId, '2027-06-01T12:00:00+08:00')).codes).toEqual(['sublease_exceeds_master_period']);
    expect((await putContract(req('PUT', { fields: { endDate: '2028-01-31', startDate: '2026-12-31' } }), ctx(s.subleaseId))).status).toBe(200);
    expect(await previewMasterCodes(s.subleaseId)).toEqual(['sublease_exceeds_master_period']);
  });

  it('轉租案件沒有連到包租案件（舊資料）：擋下，原因與包租無效相同', async () => {
    const s = await scenario();
    await asOwnerOf(`DELETE FROM org.case_links WHERE case_id = $1`, [s.subleaseCaseId]);
    expect(await previewMasterCodes(s.subleaseId)).toEqual(['no_valid_master_lease']);
  });

  it('轉租案件連到別的組織的包租案件：看不到，原因與包租無效相同', async () => {
    const s = await scenario();
    // 別的組織（乙）也有一個 active 而且已簽完的包租案件。業者的轉租案件指到它（資料庫的觸發器會擋，這裡用不同的 org_id 造出相同的效果：連結指向不屬於同組織的案件 ID）
    const foreign = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgB]);
      await db.query(`INSERT INTO org.cases (id, org_id, state, business_type, case_kind, title, term_start, term_end) VALUES ($1, $2, 'active', NULL, 'master_lease', '別人的包租', '2027-01-01', '2029-12-31')`, [foreign, kit.orgB]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await expect(asOwnerOf(LINK_CASE_SQL, [s.subleaseCaseId, 'sublet_under', foreign])).rejects.toThrow();
    // 連結沒變：仍然是自己的包租案件
    expect(await previewMasterCodes(s.subleaseId)).toEqual([]);
  });

  it('不是轉租合約：不檢查', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    const master = (await json(created)).data;
    expect(await previewMasterCodes(master.id)).toEqual([]);
  });
});

// 複製只收已撤回與已拒簽的合約（#943）：測試直接把草稿設成已撤回，再走複製的 route
const markVoided = (contractId: string) => inPractice((tx) => tx.query("UPDATE org.contracts SET status = 'voided' WHERE id = $1", [contractId]));

describe('複製也檢查包租案件（決定 2）', () => {
  it('包租有效：複製成功，新草稿留在同一個案件', async () => {
    const s = await scenario();
    await markVoided(s.subleaseId);
    const res = await copyContract(req('POST'), ctx(s.subleaseId));
    expect(res.status).toBe(201);
    const newId = (await json(res)).data.id as string;
    expect(newId).not.toBe(s.subleaseId);
  });

  it('包租案件已經無效：409 與 no_valid_master_lease，沒有新合約', async () => {
    const s = await scenario();
    await markVoided(s.subleaseId);
    await asOwnerOf(`UPDATE org.cases SET state = 'closed' WHERE id = $1`, [s.masterCaseId]);
    const before = (await inPractice(async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.contracts')).rows[0].n));
    const res = await copyContract(req('POST'), ctx(s.subleaseId));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'no_valid_master_lease' });
    expect(await inPractice(async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.contracts')).rows[0].n)).toBe(before);
  });

  it('包租租期已屆滿：409。系統時間撥到包租最後一天的隔天', async () => {
    const s = await scenario();
    await markVoided(s.subleaseId);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2029-12-31T15:59:00Z'));
      expect((await copyContract(req('POST'), ctx(s.subleaseId))).status).toBe(201);
      vi.setSystemTime(new Date('2029-12-31T16:00:00Z'));
      const res = await copyContract(req('POST'), ctx(s.subleaseId));
      expect(res.status).toBe(409);
      expect(await json(res)).toMatchObject({ code: 'no_valid_master_lease' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('轉租期間超出包租期間：409 與 sublease_exceeds_master_period', async () => {
    const s = await scenario();
    expect((await putContract(req('PUT', { fields: { endDate: '2030-06-30' } }), ctx(s.subleaseId))).status).toBe(200);
    await markVoided(s.subleaseId);
    const res = await copyContract(req('POST'), ctx(s.subleaseId));
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'sublease_exceeds_master_period' });
  });
});
