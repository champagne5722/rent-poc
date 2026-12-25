import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCaseDetail } from '@/lib/case-detail-load';
import { completeRequestForCase } from '@/lib/mandate-requests/link-repository';
import { getContract } from '@/lib/contracts';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { createSubletUnit } from '@/lib/properties';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { completeSubleaseConsentInTx } from '@/lib/case-documents/test-kit';
import { onContractOutcomeForCase, onContractSentForCase } from '@/lib/case-store/contract-subscription';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, PartyTx } from '@/lib/pg/with-tx';
import { GET as getCase } from '../cases/[id]/route';
import { GET as getCases } from '../cases/route';
import { GET as getTenantCase } from '../tenant/cases/[id]/route';
import { GET as getContractRoute, PUT as putContract } from './[id]/route';
import { POST as resend } from './[id]/resend/route';
import { GET as signLink } from './[id]/sign-link/route';
import { POST as voidContract } from './[id]/void/route';
import { POST } from './route';

// MIL-211 資料段一：包租案件由業者從已接受的住宅包租申請建立，出租人是屋主。轉租案件帶入上游包租案件的屋主當 owner 成員。
// 接縫是 POST /api/contracts 與案件、合約的讀取 route。連線是 PGlite 的 app_rw，RLS 生效。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主（王大明），丙組織是別的業者。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();
const LI_PARTY = newUlid();
const OWNER_EMAIL = 'owner-wang@example.com';
const LI_EMAIL = 'miss-li@example.com';

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '王大明'), ($3, $4, '李小姐') ON CONFLICT DO NOTHING`, [
      OWNER_PARTY,
      OWNER_EMAIL,
      LI_PARTY,
      LI_EMAIL,
    ]);
  });
  actAsPractice();
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));

function actAsPractice(orgId = kit.orgA): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
}
/** 屋主（王大明）以自己組織的身分操作。 */
function actAsOwner(): void {
  actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: OWNER_PARTY, role: 'admin', requestId: 't' });
}
/** 次承租人（李小姐）沒有組織，是 party 身分。 */
function actAsLi(): void {
  actAsContext({ kind: 'party', userId: newUlid(), partyId: LI_PARTY, requestId: 't' });
}

/** 業者因為一份已接受的住宅包租申請持有屋主的物件。屋主送出申請時記錄了送出者（王大明）。 */
const grantMasterLease = (options: { submittedByPartyId?: string | null; practiceOrgId?: string } = {}) =>
  grantPropertyToPractice(kit, {
    practiceOrgId: options.practiceOrgId ?? kit.orgA,
    kind: 'master_lease',
    ...(options.submittedByPartyId === null ? {} : { submittedByPartyId: options.submittedByPartyId ?? OWNER_PARTY }),
  });

const practiceRows = <T>(sql: string, params: unknown[] = []) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(sql, params)).rows);
const counts = async () => ({
  cases: (await practiceRows<{ n: number }>('SELECT count(*)::int AS n FROM org.cases'))[0].n,
  contracts: (await practiceRows<{ n: number }>('SELECT count(*)::int AS n FROM org.contracts'))[0].n,
});

/** 業者建包租案件。回傳案件與合約 ID。 */
async function createMasterLease(g: { propertyId: string; requestId: string }): Promise<{ id: string; caseId: string }> {
  const res = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(res.status).toBe(201);
  const body = (await json(res)).data;
  return { id: body.id, caseId: body.case_id };
}

const SEND_FIELDS = {
  tenantName: '乙公司',
  tenantEmail: 'practice-signer@example.com',
  startDate: '2027-01-01',
  endDate: '2029-12-31',
  rent: 30000,
  deposit: 60000,
  payDay: 5,
};

/** 業者填完擬約欄位。出租人姓名與 email 不在這裡填，由申請帶入。 */
async function fillDraft(contractId: string, extra: Record<string, unknown> = {}): Promise<void> {
  expect((await putContract(req('PUT', { fields: { ...SEND_FIELDS, ...extra } }), ctx(contractId))).status).toBe(200);
}

const contractFields = async (contractId: string) =>
  (await practiceRows<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [contractId]))[0].fields;

// ---------------------------------------------------------------------------------------------------------------------

describe('包租案件：必須來自已接受的住宅包租申請，出租人是屋主（決定 1、2）', () => {
  it('帶 request_id：案件的出租人是申請的委託人，合約的出租人姓名與 email 由申請帶入，承租人不是屋主', async () => {
    const g = await grantMasterLease();
    const { id, caseId } = await createMasterLease(g);

    const members = await practiceRows<{ party_id: string; relation: string }>('SELECT party_id, relation FROM org.case_members WHERE case_id = $1', [caseId]);
    // 建案的業者人員（TEST_PARTY_ID）不是成員。出租人只有屋主
    expect(members).toEqual([{ party_id: OWNER_PARTY, relation: 'lessor' }]);
    const [row] = await practiceRows<{ case_kind: string; source_request_id: string; state: string }>('SELECT case_kind, source_request_id, state FROM org.cases WHERE id = $1', [caseId]);
    expect(row).toEqual({ case_kind: 'master_lease', source_request_id: g.requestId, state: 'draft' });
    const fields = await contractFields(id);
    expect(fields).toMatchObject({ landlordName: '王大明', landlordEmail: OWNER_EMAIL, tenantName: '', tenantEmail: '' });
    // created 事件的行為者是建案的業者人員，不是屋主
    const events = await practiceRows<{ actor_party_id: string }>(`SELECT actor_party_id FROM org.case_events WHERE case_id = $1 AND type = 'created'`, [caseId]);
    expect(events).toEqual([{ actor_party_id: TEST_PARTY_ID }]);
  });

  it('沒帶、格式錯誤、不存在的 request_id：409 source_request_invalid，什麼都沒建，三者回應相同', async () => {
    const g = await grantMasterLease();
    const unknown = await snap(await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: newUlid() }));
    expect(unknown.status).toBe(409);
    expect(JSON.parse(unknown.body).code).toBe('source_request_invalid');
    for (const request_id of [undefined, '', 'not-a-ulid', 123, null]) {
      expect(await snap(await post({ property_id: g.propertyId, case_kind: 'master_lease', ...(request_id === undefined ? {} : { request_id }) }))).toEqual(unknown);
    }
    expect(await counts()).toEqual({ cases: 0, contracts: 0 });
  });

  it('第三個組織拿別人的 request_id：回應與申請不存在相同，什麼都沒建', async () => {
    const mine = await grantMasterLease();
    const unknown = await snap(await post({ property_id: mine.propertyId, case_kind: 'master_lease', request_id: newUlid() }));

    const orgC = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, 'C 業者')`, [orgC]));
    await seedPracticeOrg(kit, { orgId: orgC, managerPartyId: newUlid() });
    const theirs = await grantMasterLease({ practiceOrgId: orgC });
    actAsPractice(orgC);
    // 丙組織用甲組織的申請，建自己物件上的包租案件
    expect(await snap(await post({ property_id: theirs.propertyId, case_kind: 'master_lease', request_id: mine.requestId }))).toEqual(unknown);
    // 丙組織用甲組織的物件 ID：物件不存在
    const notFound = await post({ property_id: mine.propertyId, case_kind: 'master_lease', request_id: mine.requestId });
    expect(notFound.status).toBe(404);
    expect(await practiceRows('SELECT 1 FROM org.cases')).toHaveLength(0);
    expect(await withTx({ kind: 'org', orgId: orgC }, async (tx) => (await tx.query('SELECT 1 FROM org.cases')).rows)).toEqual([]);
  });

  it('別的物件的申請、委託管理申請：回應與申請不存在相同', async () => {
    const a = await grantMasterLease();
    const b = await grantMasterLease();
    const mgmt = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER_PARTY });
    const unknown = await snap(await post({ property_id: a.propertyId, case_kind: 'master_lease', request_id: newUlid() }));
    expect(await snap(await post({ property_id: a.propertyId, case_kind: 'master_lease', request_id: b.requestId }))).toEqual(unknown);
    expect(await snap(await post({ property_id: mgmt.propertyId, case_kind: 'master_lease', request_id: mgmt.requestId }))).toEqual(unknown);
    expect(await counts()).toEqual({ cases: 0, contracts: 0 });
  });

  it('申請結束之後：業者連物件都看不到，建包租案件被擋', async () => {
    const g = await grantMasterLease();
    await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [g.requestId]));
    const res = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    // 業者讀不到物件：與物件不存在的回應相同
    expect(await snap(res)).toEqual(await snap(await post({ property_id: newUlid(), case_kind: 'master_lease', request_id: g.requestId })));
    expect(res.status).toBe(404);
    expect(await counts()).toEqual({ cases: 0, contracts: 0 });
  });

  it('申請沒有記錄送出者（舊的申請）：409 request_principal_unavailable，什麼都沒建', async () => {
    const g = await grantMasterLease({ submittedByPartyId: null });
    const res = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'request_principal_unavailable' });
    expect(await counts()).toEqual({ cases: 0, contracts: 0 });
  });

  it('屋主組織自己建包租案件：409 host_org_not_allowed（不看申請）', async () => {
    const g = await grantMasterLease();
    actAsOwner();
    // 屋主組織的物件
    const ownerProperty = (await withTx({ kind: 'org', orgId: kit.orgB, partyId: OWNER_PARTY }, async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.properties LIMIT 1')).rows))[0].id;
    const res = await post({ property_id: ownerProperty, case_kind: 'master_lease', request_id: g.requestId });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'host_org_not_allowed' });
  });

  it('出租人姓名與 email 是申請帶入的，業者改不了；其他欄位照常存', async () => {
    const g = await grantMasterLease();
    const { id } = await createMasterLease(g);
    await fillDraft(id, { landlordName: '偽造的出租人', landlordEmail: 'attacker@example.com', extra: '備註' });
    expect(await contractFields(id)).toMatchObject({ landlordName: '王大明', landlordEmail: OWNER_EMAIL, tenantName: '測試管理公司', extra: '備註' });
    // 包租業的名稱是業者的登記名稱，由平台帶入，草稿裡填的值不收（#1287）
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('屋主讀包租案件（決定 4）：lessor 讀得到案件、成員、合約，沒有任何寫入權', () => {
  it('案件清單、詳情、合約列：讀得到。成員讀得到整個案件（peer_read）', async () => {
    const g = await grantMasterLease();
    const { id, caseId } = await createMasterLease(g);
    await fillDraft(id);

    actAsOwner();
    const list = (await json(await getCases(new NextRequest('http://localhost/api/cases')))).data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: caseId, caseKind: 'master_lease', isHost: false, state: 'draft' });
    const detail = (await json(await getCase(req('GET'), ctx(caseId)))).data;
    expect(detail).toMatchObject({ isHost: false, canManageMembers: false });
    expect(detail.members.map((m: { relation: string }) => m.relation)).toEqual(['lessor']);
    expect(detail.contracts.map((c: { id: string }) => c.id)).toEqual([id]);
    expect(detail.events.length).toBeGreaterThan(0);
    // 案件詳情的合約列：屋主看得到合約的 ID、狀態與是不是目前合約
    expect(detail.contracts[0]).toMatchObject({ id, isCurrent: true });
    // GET /api/contracts/[id] 以合約為授權物件，只解析主辦組織自己的合約，非主辦組織（屋主）讀合約本文的入口留給畫面段
    expect((await getContractRoute(req('GET'), ctx(id))).status).toBe(404);
  });

  it('不能撤回、重寄通知、取得簽署連結、改合約：回應與合約不存在相同（簽署連結能代簽，不能給屋主）', async () => {
    const g = await grantMasterLease();
    const { id } = await createMasterLease(g);
    actAsOwner();
    const ghost = newUlid();
    for (const call of [
      (cid: string) => voidContract(req('POST', { reason: '測試撤回' }), ctx(cid)),
      (cid: string) => resend(req('POST'), ctx(cid)),
      (cid: string) => signLink(req('GET'), ctx(cid)),
      (cid: string) => putContract(req('PUT', { fields: { landlordEmail: 'x@example.com' } }), ctx(cid)),
    ]) {
      const denied = await snap(await call(id));
      expect(denied.status).toBe(404);
      expect(denied).toEqual(await snap(await call(ghost)));
    }
    expect((await contractFields(id)).landlordEmail).toBe(OWNER_EMAIL);
  });

  it('乙公司多一個別人的案件前後，屋主的讀取回應逐位元相同', async () => {
    const g = await grantMasterLease();
    const { id, caseId } = await createMasterLease(g);
    actAsOwner();
    const read = async () => ({
      list: await snap(await getCases(new NextRequest('http://localhost/api/cases'))),
      detail: await snap(await getCase(req('GET'), ctx(caseId))),
      contract: await snap(await getContractRoute(req('GET'), ctx(id))),
    });
    const before = await read();

    // 乙公司另外在別的物件上建包租案件、轉租案件，委託人是別的屋主
    actAsPractice();
    const other = await grantMasterLease({ submittedByPartyId: LI_PARTY });
    const otherMaster = await createMasterLease(other);
    await activateCase(kit, kit.orgA, otherMaster.caseId);
    expect((await post({ property_id: other.propertyId, case_kind: 'sublease' })).status).toBe(201);
    expect(await practiceRows('SELECT 1 FROM org.cases')).toHaveLength(3);

    actAsOwner();
    expect(await read()).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('轉租案件：owner 成員取自包租案件的出租人，租期與狀態以外什麼都讀不到（決定 3、4、5）', () => {
  /** 包租案件已簽完（案件 active，合約 completed）。回傳申請、物件與兩個案件。 */
  async function masterLeaseDone() {
    const g = await grantMasterLease();
    const master = await createMasterLease(g);
    await fillDraft(master.id);
    await activateCase(kit, kit.orgA, master.caseId, { startDate: '2027-01-01', endDate: '2029-12-31' });
    return { g, master };
  }

  async function createSublease(propertyId: string) {
    const res = await post({ property_id: propertyId, case_kind: 'sublease' });
    expect(res.status).toBe(201);
    const body = (await json(res)).data;
    return { id: body.id as string, caseId: body.case_id as string };
  }

  it('包租案件還是草稿，或生效中但沒有租期：擋下，原因相同', async () => {
    const g = await grantMasterLease();
    const master = await createMasterLease(g);
    const draft = await snap(await post({ property_id: g.propertyId, case_kind: 'sublease' }));
    expect(draft.status).toBe(409);
    expect(JSON.parse(draft.body).code).toBe('no_valid_master_lease');
    // 案件被改成 active，但合約沒有送簽過，所以案件沒有租期
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [master.caseId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    expect(await snap(await post({ property_id: g.propertyId, case_kind: 'sublease' }))).toEqual(draft);
    expect((await practiceRows('SELECT 1 FROM org.cases WHERE case_kind = $1', ['sublease']))).toHaveLength(0);
  });

  // MIL-211 資料段二乙：包租租期的最後一天（term_end）已過，擋下。邊界（當天、隔天、台北日期）由 creation.test.ts 與 create-case-kinds.test.ts 鎖定。
  // 這裡不撥系統時間：申請的有效期也看系統時間，撥到未來會讓申請先失效
  it('包租租期已屆滿：擋下 409 no_valid_master_lease，回應與包租案件還是草稿相同，沒有留下案件', async () => {
    const g = await grantMasterLease();
    const draft = await createMasterLease(g);
    const noMaster = await snap(await post({ property_id: g.propertyId, case_kind: 'sublease' }));
    await activateCase(kit, kit.orgA, draft.caseId, { startDate: '2025-01-01', endDate: '2026-01-31' });
    const expired = await snap(await post({ property_id: g.propertyId, case_kind: 'sublease' }));
    expect(expired.status).toBe(409);
    expect(JSON.parse(expired.body).code).toBe('no_valid_master_lease');
    expect(expired).toEqual(noMaster);
    expect(await practiceRows('SELECT 1 FROM org.cases WHERE case_kind = $1', ['sublease'])).toHaveLength(0);
  });

  it('包租案件簽完：轉租案件有 owner 成員（屋主），合約的包租期間由包租合約帶入', async () => {
    const { g, master } = await masterLeaseDone();
    const sub = await createSublease(g.propertyId);
    const members = await practiceRows<{ party_id: string; relation: string }>('SELECT party_id, relation FROM org.case_members WHERE case_id = $1 ORDER BY relation', [sub.caseId]);
    expect(members).toEqual([
      { party_id: TEST_PARTY_ID, relation: 'lessor' },
      { party_id: OWNER_PARTY, relation: 'owner' },
    ]);
    const [row] = await practiceRows<{ linked_master_lease_case_id: string; source_request_id: string }>(`SELECT org.case_prerequisite_id(org_id, id, 'sublet_under') AS linked_master_lease_case_id, source_request_id FROM org.cases WHERE id = $1`, [sub.caseId]);
    expect(row).toEqual({ linked_master_lease_case_id: master.caseId, source_request_id: g.requestId });
    expect(await contractFields(sub.id)).toMatchObject({ masterLeaseStart: '2027-01-01', masterLeaseEnd: '2029-12-31' });
  });

  it('呼叫端不能帶屋主，也改不了包租期間', async () => {
    const { g } = await masterLeaseDone();
    const res = await post({ property_id: g.propertyId, case_kind: 'sublease', owner_party_id: LI_PARTY, owner: LI_PARTY, ownerPartyId: LI_PARTY });
    expect(res.status).toBe(201);
    const body = (await json(res)).data;
    const owners = await practiceRows<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'owner'`, [body.case_id]);
    expect(owners).toEqual([{ party_id: OWNER_PARTY }]);
    expect((await putContract(req('PUT', { fields: { ...SEND_FIELDS, masterLeaseStart: '2020-01-01', masterLeaseEnd: '2099-12-31' } }), ctx(body.id))).status).toBe(200);
    expect(await contractFields(body.id)).toMatchObject({ masterLeaseStart: '2027-01-01', masterLeaseEnd: '2029-12-31' });
  });

  it('沒有申請的舊包租案件（出租人是業者自己的人員）：轉租案件不記 owner 成員，不把業者的人員當屋主', async () => {
    const g = await grantMasterLease();
    // 舊資料：沒有來源申請的包租案件，出租人是業者自己的 party
    const caseId = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`INSERT INTO org.cases (id, org_id, state, business_type, case_kind, rental_unit_id, title) VALUES ($1, $2, 'draft', NULL, 'master_lease', $3, '舊包租案件')`, [caseId, kit.orgA, g.unitId]);
      await db.query(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, 'lessor')`, [newUlid(), kit.orgA, caseId, TEST_PARTY_ID]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await activateCase(kit, kit.orgA, caseId);
    const sub = await createSublease(g.propertyId);
    const members = await practiceRows<{ relation: string }>('SELECT relation FROM org.case_members WHERE case_id = $1', [sub.caseId]);
    expect(members).toEqual([{ relation: 'lessor' }]);
  });

  it('屋主讀轉租案件：租期與狀態讀得到，租金、成員、合約、事件讀不到', async () => {
    const { g, master } = await masterLeaseDone();
    const sub = await createSublease(g.propertyId);
    await fillDraft(sub.id, { landlordName: '乙公司', landlordEmail: 'practice@example.com', tenantName: '李小姐', tenantEmail: LI_EMAIL });
    // 送簽把租期、租金同步進案件。這裡只做同步，不走簽署服務
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => onContractSentForCase(tx, (await getContract(tx, sub.id))!));

    actAsOwner();
    const list = (await json(await getCases(new NextRequest('http://localhost/api/cases')))).data;
    expect(list.map((r: { id: string }) => r.id).sort()).toEqual([master.caseId, sub.caseId].sort());
    const subRow = list.find((r: { id: string }) => r.id === sub.caseId);
    expect(subRow).toMatchObject({ caseKind: 'sublease', state: 'signing', termStart: '2027-01-01', termEnd: '2029-12-31', monthlyRent: null, lesseeNames: null, contractStatus: null, linkedMasterLeaseCaseId: null });

    const detail = await json(await getCase(req('GET'), ctx(sub.caseId)));
    expect(detail.data.case).toMatchObject({ state: 'signing', termStart: '2027-01-01', termEnd: '2029-12-31', monthlyRent: null, currentContractId: null });
    expect(detail.data.case.linkedMasterLeaseCaseId).toBeUndefined();
    expect(detail.data.members.map((m: { relation: string }) => m.relation)).toEqual(['owner']);
    expect(detail.data.contracts).toEqual([]);
    expect(detail.data.events).toEqual([]);
    expect(detail.data.canManageMembers).toBe(false);
    // 承租人的姓名與 email 不出現在任何回應
    expect(JSON.stringify(detail)).not.toContain('李小姐');
    expect(JSON.stringify(list)).not.toContain('李小姐');
    expect(JSON.stringify(detail)).not.toContain(LI_EMAIL);

    // 轉租合約與包租合約的不同：轉租合約讀不到（與合約不存在相同），也不能撤回、取得簽署連結
    const ghost = newUlid();
    for (const call of [
      (cid: string) => getContractRoute(req('GET'), ctx(cid)),
      (cid: string) => voidContract(req('POST', { reason: '測試撤回' }), ctx(cid)),
      (cid: string) => resend(req('POST'), ctx(cid)),
      (cid: string) => signLink(req('GET'), ctx(cid)),
    ]) {
      expect(await snap(await call(sub.id))).toEqual(await snap(await call(ghost)));
    }
    // 承租人端的案件詳情只給承租人與共同承租人，屋主與「案件不存在」相同
    actAsContext({ kind: 'party', userId: newUlid(), partyId: OWNER_PARTY, requestId: 't' });
    expect(await snap(await getTenantCase(req('GET'), ctx(sub.caseId)))).toEqual(await snap(await getTenantCase(req('GET'), ctx(ghost))));
  });

  // #1377：屋主的案件頁（loadCaseDetail）與案件 API 對同一件轉租案件、同一位屋主，送到瀏覽器的案件欄位與成員必須相同
  it('屋主的案件頁與案件 API 對同一件轉租案件給出相同的案件欄位：月租金、目前合約都是空值，成員只有自己的 email', async () => {
    const { g } = await masterLeaseDone();
    const sub = await createSublease(g.propertyId);
    await fillDraft(sub.id, { landlordName: '乙公司', landlordEmail: 'practice@example.com', tenantName: '李小姐', tenantEmail: LI_EMAIL });
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => onContractSentForCase(tx, (await getContract(tx, sub.id))!));
    // 主辦組織讀得到租金與目前合約（不變），作為對照
    const hostPage = await loadCaseDetail(sub.caseId);
    expect(hostPage).toMatchObject({ kind: 'ok', isHost: true });
    if (hostPage.kind !== 'ok') throw new Error('unreachable');
    expect(hostPage.case.monthlyRent).not.toBeNull();
    expect(hostPage.case.currentContractId).not.toBeNull();

    actAsOwner();
    const api = (await json(await getCase(req('GET'), ctx(sub.caseId)))).data;
    const page = await loadCaseDetail(sub.caseId);
    expect(page.kind).toBe('ok');
    if (page.kind !== 'ok') throw new Error('unreachable');
    expect(api.case.monthlyRent).toBeNull();
    expect(page.case.monthlyRent).toBeNull();
    expect(api.case.currentContractId).toBeNull();
    expect(page.case.currentContractId).toBeNull();
    // 兩條路徑的案件欄位逐欄相同
    expect(JSON.parse(JSON.stringify(page.case))).toEqual(api.case);
    expect(page.members.map((m) => ({ relation: m.relation, email: m.email }))).toEqual(api.members.map((m: { relation: string; email: string | null }) => ({ relation: m.relation, email: m.email })));
    // 成員自己的 email 照常顯示
    expect(page.members).toEqual([expect.objectContaining({ relation: 'owner', email: OWNER_EMAIL })]);
    expect(JSON.stringify(page)).not.toContain(LI_EMAIL);
  });

  it('次承租人（李小姐）讀不到王先生的資料，也讀不到包租案件與包租合約', async () => {
    const { g, master } = await masterLeaseDone();
    const sub = await createSublease(g.propertyId);
    await fillDraft(sub.id, { landlordName: '乙公司', landlordEmail: 'practice@example.com', tenantName: '李小姐', tenantEmail: LI_EMAIL });
    await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => onContractSentForCase(tx, (await getContract(tx, sub.id))!));

    // 李小姐是轉租案件的承租人
    actAsLi();
    const detail = await getTenantCase(req('GET'), ctx(sub.caseId));
    expect(detail.status).toBe(200);
    const text = await detail.text();
    for (const secret of ['王大明', OWNER_EMAIL, OWNER_PARTY]) expect(text).not.toContain(secret);
    // 包租案件：與案件不存在相同
    expect(await snap(await getTenantCase(req('GET'), ctx(master.caseId)))).toEqual(await snap(await getTenantCase(req('GET'), ctx(newUlid()))));
    // 資料庫層：李小姐只讀得到轉租案件，成員只有自己，包租合約讀不到
    const asLi = <T>(fn: (tx: PartyTx) => Promise<T>) => withTx({ kind: 'party', partyId: LI_PARTY }, fn);
    expect((await asLi(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.cases')).rows)).map((r) => r.id)).toEqual([sub.caseId]);
    expect(await asLi(async (tx) => (await tx.query<{ party_id: string; relation: string }>('SELECT party_id, relation FROM org.case_members')).rows)).toEqual([{ party_id: LI_PARTY, relation: 'lessee' }]);
    expect(await asLi(async (tx) => (await tx.query<{ id: string }>('SELECT id FROM org.contracts WHERE case_id = $1', [master.caseId])).rows)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('住宅包租申請含兩個租賃單位：每個單位都能擬約（MIL-266）', () => {
  const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const requestStatus = async (requestId: string) =>
    (await kit.asOwner(async (db) => (await db.query<{ status: string }>('SELECT status FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0])).status;

  /** 同一份申請再加屋主的第二個已核對物件，業者組織也有對應的物件列。 */
  async function addSecondUnit(g: { requestId: string }): Promise<{ propertyId: string }> {
    const ownerPropertyId = await createPropertyAt(kit, 'verified', { orgId: kit.orgB });
    const unitId = await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [ownerPropertyId])).rows[0].rental_unit_id,
    );
    const propertyId = newUlid();
    await kit.asOwner(async (db) => {
      await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [g.requestId, unitId]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      try {
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '第二個地址', '第二個地址', $4)`, [
          propertyId,
          kit.orgA,
          unitId,
          g.requestId,
        ]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    return { propertyId };
  }

  /** 送簽並簽完。 */
  async function signAndComplete(contract: { id: string; caseId: string }): Promise<void> {
    await fillDraft(contract.id);
    await asPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, contract.id))!));
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contract.id]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await asPractice((tx) => onContractOutcomeForCase(tx, contract.id, { type: 'completed' }));
    await asPractice((tx) => completeSubleaseConsentInTx(tx, contract.caseId));
  }

  it('第一份包租合約全員簽完後，第二個單位仍然能擬約、送簽、簽完，兩份都簽完申請才完成', async () => {
    const g = await grantMasterLease();
    const second = await addSecondUnit(g);
    const first = await createMasterLease(g);
    await signAndComplete(first);
    // 申請維持已接受：畫面（以申請狀態決定「擬定包租合約」）與伺服器端的檢查一致
    expect(await requestStatus(g.requestId)).toBe('accepted');

    actAsPractice();
    const next = await createMasterLease({ propertyId: second.propertyId, requestId: g.requestId });
    expect(next.caseId).not.toBe(first.caseId);
    await signAndComplete(next);
    expect(await requestStatus(g.requestId)).toBe('completed');
  });
});

describe('包租合約簽完：案件生效，申請完成（決定 6，訂閱者由 MIL-212 資料段一接上）', () => {
  const requestRow = (requestId: string) =>
    kit.asOwner(async (db) => (await db.query<{ status: string; contract_sent_at: Date | null }>('SELECT status, contract_sent_at FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0]);

  it('送簽記申請的 contract_sent_at，簽完後案件轉 active、申請轉 completed，轉租案件才建得起來', async () => {
    const g = await grantMasterLease();
    const master = await createMasterLease(g);
    await fillDraft(master.id);
    const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);

    // 送簽：案件進入 signing，租期同步，申請記合約已送出
    expect((await requestRow(g.requestId)).contract_sent_at).toBeNull();
    await asPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, master.id))!));
    expect((await practiceRows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [master.caseId]))[0].state).toBe('signing');
    expect((await requestRow(g.requestId)).contract_sent_at).not.toBeNull();
    expect((await post({ property_id: g.propertyId, case_kind: 'sublease' })).status).toBe(409);

    // 全員簽完：簽署模組把合約改成 completed，再通知案件
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [master.id]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await asPractice((tx) => onContractOutcomeForCase(tx, master.id, { type: 'completed' }));
    // 附件二還沒完成：案件仍是簽署中，申請也還沒完成（ADR-0112 決議 4、5）
    expect((await practiceRows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [master.caseId]))[0].state).toBe('signing');
    await asPractice((tx) => completeSubleaseConsentInTx(tx, master.caseId));
    expect((await practiceRows<{ state: string }>('SELECT state FROM org.cases WHERE id = $1', [master.caseId]))[0].state).toBe('active');
    expect((await requestRow(g.requestId)).status).toBe('completed');
    // 重複呼叫不是錯誤
    expect(await asPractice((tx) => completeRequestForCase(tx, g.requestId, master.caseId, new Date()))).toBe('already_completed');

    // 申請完成之後，業者仍然讀得到物件，轉租案件建得起來
    actAsPractice();
    expect((await post({ property_id: g.propertyId, case_kind: 'sublease' })).status).toBe(201);
  });
});

describe('住宅包租申請含同一物件的多個租賃單位：一件包租案件涵蓋全部（ADR-0116）', () => {
  const asPractice = <T>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
  const requestStatus = async (requestId: string) =>
    (await kit.asOwner(async (db) => (await db.query<{ status: string }>('SELECT status FROM registry.mandate_requests WHERE id = $1', [requestId])).rows[0])).status;
  const targetsOf = async (caseId: string) =>
    (await practiceRows<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.case_targets WHERE case_id = $1 ORDER BY rental_unit_id', [caseId])).map((r) => r.rental_unit_id);

  /** 屋主在同一個物件下新增分租單位，加進同一份申請；業者組織也有對應的物件列。 */
  async function addSiblingUnit(g: { requestId: string; ownerPropertyId: string }, label: string): Promise<{ propertyId: string; unitId: string }> {
    const created = await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, (tx) =>
      createSubletUnit(tx, g.ownerPropertyId, { label, floor: null, name: null, type: '套房', confirmed: true }),
    );
    if (created.kind !== 'created') throw new Error(`新增分租單位失敗：${created.kind}`);
    const propertyId = newUlid();
    await kit.asOwner(async (db) => {
      await db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [g.requestId, created.unitId]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      try {
        await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, $4, '地址', $5)`, [
          propertyId,
          kit.orgA,
          created.unitId,
          label,
          g.requestId,
        ]);
      } finally {
        await db.query(`SELECT set_config('app.org_id', '', false)`);
      }
    });
    return { propertyId, unitId: created.unitId };
  }

  /** 送簽、全員簽完、附件二完成。 */
  async function signAndComplete(contract: { id: string; caseId: string }): Promise<void> {
    await fillDraft(contract.id);
    await asPractice(async (tx) => onContractSentForCase(tx, (await getContract(tx, contract.id))!));
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [contract.id]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    await asPractice((tx) => onContractOutcomeForCase(tx, contract.id, { type: 'completed' }));
    await asPractice((tx) => completeSubleaseConsentInTx(tx, contract.caseId));
  }

  it('建案時帶入申請在同一物件的每個租賃單位；別的物件的單位不帶入', async () => {
    const g = await grantMasterLease();
    const a = await addSiblingUnit(g, '0001 房');
    const b = await addSiblingUnit(g, '0002 房');
    // 同一份申請另含別的物件：不在這件案件裡（每個物件一件，ADR-0104 決議 3）
    const other = await createPropertyAt(kit, 'verified', { orgId: kit.orgB });
    const otherUnit = await withTx({ kind: 'org', orgId: kit.orgB, partyId: TEST_PARTY_ID }, async (tx) =>
      (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [other])).rows[0].rental_unit_id,
    );
    await kit.asOwner((db) => db.query('INSERT INTO registry.mandate_request_units (request_id, rental_unit_id) VALUES ($1, $2)', [g.requestId, otherUnit]));

    actAsPractice();
    const master = await createMasterLease({ propertyId: a.propertyId, requestId: g.requestId });
    expect(await targetsOf(master.caseId)).toEqual([g.unitId, a.unitId, b.unitId].sort());
    // 案件的第一個標的仍是建案時選的物件
    expect((await practiceRows<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.cases WHERE id = $1', [master.caseId]))[0].rental_unit_id).toBe(a.unitId);
  });

  it('同一物件的其他單位已有這份申請的包租案件（未放棄）時，新的包租案件只涵蓋建案時選的單位', async () => {
    const g = await grantMasterLease();
    const a = await addSiblingUnit(g, '0001 房');
    const b = await addSiblingUnit(g, '0002 房');
    const first = await createMasterLease(g);
    expect(await targetsOf(first.caseId)).toEqual([g.unitId, a.unitId, b.unitId].sort());
    actAsPractice();
    const next = await createMasterLease({ propertyId: a.propertyId, requestId: g.requestId });
    expect(await targetsOf(next.caseId)).toEqual([a.unitId]);
  });

  it('包租合約簽完：每個單位都登錄轉租同意，申請轉成已完成，每個單位都建得起轉租案件並連到這件包租案件', async () => {
    const g = await grantMasterLease();
    const a = await addSiblingUnit(g, '0001 房');
    const b = await addSiblingUnit(g, '0002 房');
    actAsPractice();
    const master = await createMasterLease({ propertyId: a.propertyId, requestId: g.requestId });
    await signAndComplete(master);
    expect(await requestStatus(g.requestId)).toBe('completed');

    const consents = await practiceRows<{ rental_unit_id: string }>(
      `SELECT rental_unit_id FROM org.leasing_authorities WHERE kind = 'sublease_consent' AND status = 'verified' AND source_case_id = $1 ORDER BY rental_unit_id`,
      [master.caseId],
    );
    expect(consents.map((r) => r.rental_unit_id)).toEqual([g.unitId, a.unitId, b.unitId].sort());

    for (const unit of [a, b]) {
      actAsPractice();
      const res = await post({ property_id: unit.propertyId, case_kind: 'sublease' });
      expect(res.status).toBe(201);
      const subCaseId = (await json(res)).data.case_id as string;
      const links = await practiceRows<{ prerequisite_case_id: string }>(`SELECT prerequisite_case_id FROM org.case_links WHERE case_id = $1 AND kind = 'sublet_under'`, [subCaseId]);
      expect(links).toEqual([{ prerequisite_case_id: master.caseId }]);
    }
  });
});
