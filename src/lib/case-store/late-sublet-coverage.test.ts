import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { authorize, bindAccessContext, Forbidden } from '../authorize';
import { getContract } from '../contracts';
import { loadListingEligibility } from '../listings/eligibility';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '../pg/route-test-kit';
import { newUlid } from '../pg/ulid';
import { getPracticeRegistry } from '../practice-registry';
import { loadSendInputs, prepareContractSend } from '../practitioner-assignment/send';
import { getProperty } from '../properties';
import type { RequestContext } from '../request-context';
import { taipeiDateOf } from '../review-period';
import { POST as postSublet } from '@/app/api/properties/[id]/sublet-units/route';
import { POST as postContract } from '@/app/api/contracts/route';
import { PUT as putContract } from '@/app/api/contracts/[id]/route';
import { POST as createListing } from '@/app/api/properties/[id]/listing/route';
import { POST as publishListing } from '@/app/api/listings/[id]/publish/route';
import { GET as getListing } from '@/app/api/listings/[id]/route';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg, type GrantedProperty } from './entry-test-kit';
import { LINK_CASE_SQL } from './link-sql';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 包租生效後才分間，業者一間一間轉租（#1260，ADR-0116 的 2026-12-24 補充）。甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。
// 涵蓋的判斷有兩種（registry.master_lease_covers_unit）：
//   甲：單位本身是包租案件的標的，不看附件二的範圍。
//   乙：業者因同一份申請在同一個物件事後分出的單位，標的含整戶，出租人已簽完的附件二每一列都是「全部」。
// 委託管理（代管租賃）的清單凍結不變（#216）：委託管理生效後才分出的單位仍然不涵蓋。

let kit: RouteDb;
const WANG = newUlid();
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'wang@example.com', '王先生')`, [WANG]));
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

type Scope = 'whole' | 'part' | null;

const rc = (): Extract<RequestContext, { kind: 'org' }> => ({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
const inPractice = <T,>(fn: (tx: OrgTx) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, fn);
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = async (body: unknown) => {
  actAsContext(rc());
  const res = await postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
  return { status: res.status, ...((await res.json()) as { data?: { id: string; case_id: string }; code?: string }) };
};
/** 用 app_owner 在某個組織的脈絡寫業者的表（案件與合約的狀態在業者自己的表，測試要造出各種狀態）。 */
const asOrg = <T,>(orgId: string, fn: (db: import('@electric-sql/pglite').PGliteInterface) => Promise<T>) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [orgId]);
    try {
      return await fn(db);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });
const covers = (masterCaseId: string, unitId: string) =>
  kit.asOwner(async (db) => (await db.query<{ ok: boolean }>('SELECT registry.master_lease_covers_unit($1, $2) AS ok', [masterCaseId, unitId])).rows[0]!.ok);

async function splitRoom(propertyId: string, label: string, orgId = kit.orgA) {
  actAsContext({ ...rc(), orgId, hasPracticeEntity: orgId === kit.orgA });
  const res = await postSublet(req('POST', { label, confirmed: true }), ctx(propertyId));
  expect(res.status, await res.clone().text()).toBe(201);
  const id = ((await res.json()) as { data: { id: string } }).data.id;
  const unitId = await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [id])).rows[0]!.rental_unit_id);
  actAsContext(rc());
  return { id, unitId };
}

/** 出租人簽完附件二。scopes 是明細表每一列的範圍；'none' 是沒有平台附件二的內容（用上傳同意書的舊案件）。 */
async function signConsent(caseId: string, scopes: readonly Scope[] | 'none') {
  const fieldValues = scopes === 'none' ? {} : { units: scopes.map((scope) => ({ address: '地址', scope, partLocation: '', startDate: '2026-01-01', endDate: '2029-12-31', earlyTermination: true })) };
  await asOrg(kit.orgA, async (db) => {
    const id = newUlid();
    await db.query(`INSERT INTO org.documents (id, org_id, case_id, document_type, field_values) VALUES ($1, $2, $3, 'sublease_consent', $4::jsonb)`, [id, kit.orgA, caseId, JSON.stringify(fieldValues)]);
    await db.query(`UPDATE org.documents SET status = 'signing' WHERE id = $1`, [id]);
    await db.query(`UPDATE org.documents SET status = 'completed', completed_at = now() WHERE id = $1`, [id]);
  });
}

const TERM = { startDate: '2026-01-01', endDate: '2029-12-31' };

interface MasterOptions {
  /** 已簽完的附件二每一列的範圍。預設一列「全部」。 */
  consent?: readonly Scope[] | 'none';
  /** 包租契約欄位寫的範圍（附件二由它帶出，但判斷只讀已簽的附件二）。 */
  contractScope?: 'whole' | 'part';
  term?: { startDate: string; endDate: string };
  /** false：附件二簽完，包租案件停在簽署中。 */
  activate?: boolean;
  granted?: GrantedProperty;
}

/** 整戶的包租。預設已生效，之後才分間（分租單位 301）。 */
async function masterLeased(options: MasterOptions = {}) {
  const g = options.granted ?? (await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG, address: '台北市大安區某路 1 號' }));
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const masterCaseId = created.data!.case_id;
  if (options.contractScope) {
    await asOrg(kit.orgA, (db) =>
      db.query(`UPDATE org.contracts SET fields = fields || jsonb_build_object('terms', coalesce(fields->'terms', '{}'::jsonb) || jsonb_build_object('scope', $2::text)) WHERE id = $1`, [created.data!.id, options.contractScope]),
    );
  }
  await signConsent(masterCaseId, options.consent ?? ['whole']);
  if (options.activate === false) {
    await asOrg(kit.orgA, (db) => db.query(`UPDATE org.cases SET state = 'signing', term_start = $2, term_end = $3 WHERE id = $1`, [masterCaseId, TERM.startDate, TERM.endDate]));
  } else {
    await activateCase(kit, kit.orgA, masterCaseId, options.term ?? TERM);
  }
  return { g, masterCaseId, room: await splitRoom(g.propertyId, '301') };
}

/** 整戶的委託管理已生效，之後才分間。 */
async function managed() {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: WANG });
  const mandate = await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: WANG, scopes: ['repair', 'rent_collection'] });
  return { g, headCaseId: mandate.caseId, room: await splitRoom(g.propertyId, '301') };
}

/** 用網站的資料庫身分直接寫案件與連結，跳過應用程式找涵蓋的那一步。寫得進去代表資料庫的來源規則放行。 */
async function caseOn(unitId: string, requestId: string, headCaseId: string, kind: 'sublease' | 'lease') {
  const id = newUlid();
  await inPractice(async (tx) => {
    await tx.query(
      `INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title, rental_unit_id, source_request_id) VALUES ($1, $2, 'draft', $3, $4, '測試', $5, $6)`,
      [id, kit.orgA, kind, kind === 'lease' ? 'managed' : null, unitId, requestId],
    );
    await tx.query(LINK_CASE_SQL, [id, kind === 'lease' ? 'managed_under' : 'sublet_under', headCaseId]);
  });
  return id;
}
const draftSend = (caseId: string) =>
  inPractice(async (tx) => {
    bindAccessContext(tx, rc());
    try {
      await authorize(tx, 'contract.draft_send', { type: 'case', id: caseId });
      return 'ok';
    } catch (e) {
      if (e instanceof Forbidden) return e.reason;
      throw e;
    }
  });
const effective = (caseId: string) => inPractice(async (tx) => (await tx.query<{ effective: boolean }>('SELECT effective FROM registry.case_prerequisites($1, $2::date)', [caseId, taipeiDateOf(new Date())])).rows.map((r) => r.effective));
const mandateRows = (caseId: string) => inPractice(async (tx) => (await tx.query('SELECT scopes FROM registry.on_behalf_mandate($1)', [caseId])).rows.length);
const facts = (unitId: string) => inPractice(async (tx) => (await tx.query<{ case_kind: string }>('SELECT case_kind FROM registry.unit_case_facts($1)', [unitId])).rows.map((r) => r.case_kind));

const SUBLEASE_FIELDS = { tenantName: '李小姐', tenantEmail: 'miss-li@example.com', startDate: '2027-02-01', endDate: '2028-01-31', rent: 20000, deposit: 40000, payDay: 5 };
const MASTER_CODES = ['no_valid_master_lease', 'sublease_exceeds_master_period', 'no_sublease_consent'];

/** 送簽用的檢查（loadSendInputs 加 prepareContractSend）裡和包租有關的原因碼。 */
async function sendMasterCodes(contractId: string): Promise<string[]> {
  actAsContext(rc());
  expect((await putContract(req('PUT', { fields: SUBLEASE_FIELDS }), ctx(contractId))).status).toBe(200);
  const { contract, inputs } = await inPractice(async (tx) => ({ contract: (await getContract(tx, contractId))!, inputs: await loadSendInputs(tx, contractId) }));
  const prepared = await prepareContractSend(contract, inputs, getPracticeRegistry(), '2027-06-01T12:00:00+08:00');
  return prepared.ok ? [] : prepared.reasons.map((r) => r.code).filter((c) => MASTER_CODES.includes(c));
}

const LISTING = { title: '大安區套房', description: '採光好', rent: 18000, deposit: 36000, management_fee: 500, available_from: '2027-01-01', marked_lat: 25.0337, marked_lng: 121.5434 };
/** 在物件上建一筆刊登並發布。回刊登 ID 與發布的回應。 */
async function listAndPublish(propertyId: string): Promise<{ id: string; status: number; code?: string }> {
  actAsContext(rc());
  const created = await createListing(req('POST', LISTING), ctx(propertyId));
  const createdBody = (await created.json()) as { data?: { id: string }; error?: string };
  expect({ status: created.status, error: createdBody.error }).toEqual({ status: 201, error: undefined });
  const res = await publishListing(new NextRequest('http://localhost/x', { method: 'POST' }), ctx(createdBody.data!.id));
  return { id: createdBody.data!.id, status: res.status, code: ((await res.json()) as { code?: string }).code };
}
const listingState = async (listingId: string) => {
  actAsContext(rc());
  const body = (await (await getListing(new NextRequest('http://localhost/x'), ctx(listingId))).json()) as { data: { status: string; unlisted_reason: string | null } };
  return { status: body.data.status, reason: body.data.unlisted_reason };
};
const eligibility = (propertyId: string) => inPractice(async (tx) => loadListingEligibility(tx, (await getProperty(tx, propertyId))!));

/** 轉租案件送簽：合約送簽時資料庫的狀態與期間一起寫入（案件離開草稿）。 */
const signSublease = (caseId: string, start: string, end: string) =>
  asOrg(kit.orgA, (db) => db.query(`UPDATE org.cases SET state = 'signing', term_start = $2, term_end = $3 WHERE id = $1`, [caseId, start, end]));
const termAvailable = (caseId: string, start: string, end: string) =>
  inPractice(async (tx) => (await tx.query<{ ok: boolean; conflict: string | null }>('SELECT registry.case_term_available($1, $2::date, $3::date) AS ok, registry.case_term_conflict($1, $2::date, $3::date) AS conflict', [caseId, start, end])).rows[0]!);

describe('事後分出的單位（乙）：附件二每一列都是「全部」時涵蓋', () => {
  it('能建立轉租，送簽前檢查沒有包租的原因，前提生效，刊登讀得到包租案件並能發布', async () => {
    const { g, masterCaseId, room } = await masterLeased();
    expect(await covers(masterCaseId, room.unitId)).toBe(true);
    const created = await post({ property_id: room.id, case_kind: 'sublease' });
    expect([created.status, created.code]).toEqual([201, undefined]);
    expect(await sendMasterCodes(created.data!.id)).toEqual([]);
    expect(await effective(created.data!.case_id)).toEqual([true]);
    expect(await draftSend(created.data!.case_id)).toBe('ok');
    expect({ whole: await facts(g.unitId), room: await facts(room.unitId) }).toEqual({ whole: ['master_lease'], room: ['master_lease'] });
    expect(await eligibility(room.id)).toMatchObject({ eligible: true, basis: 'master_lease', caseId: masterCaseId });
    expect((await listAndPublish(room.id)).status).toBe(200);
  });

  it('附件二有多列，每一列都是「全部」：涵蓋', async () => {
    const { masterCaseId, room } = await masterLeased({ consent: ['whole', 'whole'] });
    expect(await covers(masterCaseId, room.unitId)).toBe(true);
    expect((await post({ property_id: room.id, case_kind: 'sublease' })).status).toBe(201);
  });

  it('轉租案件已建在分租單位上：前提生效，刊登讀得到包租案件', async () => {
    const { g, masterCaseId, room } = await masterLeased();
    const id = await caseOn(room.unitId, g.requestId, masterCaseId, 'sublease');
    expect({ send: await draftSend(id), effective: await effective(id), whole: await facts(g.unitId), room: await facts(room.unitId) }).toEqual({ send: 'ok', effective: [true], whole: ['master_lease'], room: ['master_lease'] });
  });

  it('同一件包租之後重簽附件二：以最後簽完的那一份為準（一部改簽成全部後涵蓋）', async () => {
    const { masterCaseId, room } = await masterLeased({ consent: ['part'] });
    expect(await covers(masterCaseId, room.unitId)).toBe(false);
    await signConsent(masterCaseId, ['whole']);
    expect(await covers(masterCaseId, room.unitId)).toBe(true);
  });
});

describe('標的裡的單位（甲）：附件二是「一部」也照舊涵蓋（防止倒退）', () => {
  it('整戶在標的裡：能建立轉租，送簽前檢查沒有包租的原因，前提生效，能刊登', async () => {
    const { g, masterCaseId } = await masterLeased({ consent: ['part'] });
    expect(await covers(masterCaseId, g.unitId)).toBe(true);
    const created = await post({ property_id: g.propertyId, case_kind: 'sublease' });
    expect([created.status, created.code]).toEqual([201, undefined]);
    expect(await sendMasterCodes(created.data!.id)).toEqual([]);
    expect(await effective(created.data!.case_id)).toEqual([true]);
    expect(await eligibility(g.propertyId)).toMatchObject({ eligible: true, basis: 'master_lease' });
    expect((await listAndPublish(g.propertyId)).status).toBe(200);
  });

  it('沒有平台附件二的內容（上傳同意書的舊案件）：標的裡的單位照舊涵蓋', async () => {
    const { g, masterCaseId } = await masterLeased({ consent: 'none' });
    expect(await covers(masterCaseId, g.unitId)).toBe(true);
    expect((await post({ property_id: g.propertyId, case_kind: 'sublease' })).status).toBe(201);
  });
});

describe('事後分出的單位不涵蓋的情況：建立轉租回 409 no_valid_master_lease，刊登讀不到包租案件', () => {
  async function expectNotCovered(m: { masterCaseId: string; room: { id: string; unitId: string } }) {
    expect(await covers(m.masterCaseId, m.room.unitId)).toBe(false);
    const res = await post({ property_id: m.room.id, case_kind: 'sublease' });
    expect([res.status, res.code]).toEqual([409, 'no_valid_master_lease']);
    expect(await facts(m.room.unitId)).toEqual([]);
  }

  it('附件二只有一列，範圍是「一部」', async () => {
    await expectNotCovered(await masterLeased({ consent: ['part'] }));
  });

  it('附件二有多列，其中一列是「一部」', async () => {
    await expectNotCovered(await masterLeased({ consent: ['whole', 'part'] }));
  });

  it('附件二的範圍沒有選', async () => {
    await expectNotCovered(await masterLeased({ consent: [null] }));
  });

  it('契約欄位寫「全部」，但已簽的附件二是「一部」：以附件二為準', async () => {
    await expectNotCovered(await masterLeased({ contractScope: 'whole', consent: ['part'] }));
  });

  it('沒有平台附件二的內容（上傳同意書的舊案件）：算沒有記錄', async () => {
    await expectNotCovered(await masterLeased({ consent: 'none' }));
  });

  it('包租案件還沒生效（簽署中）', async () => {
    const m = await masterLeased({ activate: false });
    expect(await covers(m.masterCaseId, m.room.unitId)).toBe(true);
    const res = await post({ property_id: m.room.id, case_kind: 'sublease' });
    expect([res.status, res.code]).toEqual([409, 'no_valid_master_lease']);
  });

  it('包租案件已屆滿', async () => {
    const m = await masterLeased({ term: { startDate: '2025-01-01', endDate: '2025-12-31' } });
    const res = await post({ property_id: m.room.id, case_kind: 'sublease' });
    expect([res.status, res.code]).toEqual([409, 'no_valid_master_lease']);
    const id = await caseOn(m.room.unitId, m.g.requestId, m.masterCaseId, 'sublease');
    expect(await effective(id)).toEqual([false]);
  });

  it('屋主自己分出的單位', async () => {
    const m = await masterLeased();
    const ownerRoom = await splitRoom(m.g.ownerPropertyId, '302', kit.orgB);
    expect(await covers(m.masterCaseId, ownerRoom.unitId)).toBe(false);
  });

  it('別的組織分出的單位', async () => {
    const m = await masterLeased();
    await kit.asOwner((db) => db.query('UPDATE registry.rental_units SET created_by_org = $2 WHERE id = $1', [m.room.unitId, kit.orgB]));
    expect(await covers(m.masterCaseId, m.room.unitId)).toBe(false);
  });

  it('因別的申請分出的單位', async () => {
    const m = await masterLeased();
    // 同一個物件的第二份申請，業者因為它分出單位
    const other = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG, ownerPropertyId: m.g.ownerPropertyId });
    await kit.asOwner((db) => db.query('UPDATE registry.rental_units SET created_via_request_id = $2 WHERE id = $1', [m.room.unitId, other.requestId]));
    expect(await covers(m.masterCaseId, m.room.unitId)).toBe(false);
  });

  it('別的物件的分租單位', async () => {
    const m = await masterLeased();
    const elsewhere = await masterLeased({ consent: ['whole'] });
    expect(await covers(m.masterCaseId, elsewhere.room.unitId)).toBe(false);
    expect(await covers(elsewhere.masterCaseId, m.room.unitId)).toBe(false);
  });

  it('包租只涵蓋其中幾間：標的不含整戶時，事後分出的單位不涵蓋', async () => {
    // 屋主先分出 201，只把 201 交給業者包租
    const ownerProperty = (await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG })).ownerPropertyId;
    const ownerRoom = await splitRoom(ownerProperty, '201', kit.orgB);
    const ownerRoomProperty = ownerRoom.id;
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: WANG, ownerPropertyId: ownerRoomProperty });
    const m = await masterLeased({ granted: g });
    await expectNotCovered(m);
  });
});

describe('委託管理生效後才分間：清單凍結不變，分租單位仍然不涵蓋（#216）', () => {
  it('不能建立代管租賃', async () => {
    const { room } = await managed();
    const res = await post({ property_id: room.id, case_kind: 'lease' });
    expect([res.status, res.code]).toEqual([409, 'no_valid_mandate']);
  });

  it('整戶有代操作與送簽的權限（對照組）', async () => {
    const { g, headCaseId } = await managed();
    const id = await caseOn(g.unitId, g.requestId, headCaseId, 'lease');
    expect({ send: await draftSend(id), mandate: await mandateRows(id), effective: await effective(id) }).toEqual({ send: 'ok', mandate: 1, effective: [true] });
  });

  it('分租單位沒有：草稿與送簽凍結，前提不生效', async () => {
    const { g, headCaseId, room } = await managed();
    const id = await caseOn(room.unitId, g.requestId, headCaseId, 'lease');
    expect({ send: await draftSend(id), mandate: await mandateRows(id), effective: await effective(id) }).toEqual({ send: 'no_mandate_link', mandate: 0, effective: [false] });
  });
});

describe('整戶與分租單位的轉租期間不得重疊（兩個方向）', () => {
  async function twoSides() {
    const m = await masterLeased();
    const room2 = await splitRoom(m.g.propertyId, '302');
    return {
      ...m,
      whole: await caseOn(m.g.unitId, m.g.requestId, m.masterCaseId, 'sublease'),
      roomCase: await caseOn(m.room.unitId, m.g.requestId, m.masterCaseId, 'sublease'),
      room2Case: await caseOn(room2.unitId, m.g.requestId, m.masterCaseId, 'sublease'),
    };
  }

  it('整戶先送簽：分租單位重疊的期間被擋下，預先檢查說整戶佔著', async () => {
    const s = await twoSides();
    await signSublease(s.whole, '2027-01-01', '2027-12-31');
    expect(await termAvailable(s.roomCase, '2027-06-01', '2028-05-31')).toEqual({ ok: false, conflict: 'whole_unit_sublet' });
    await expect(signSublease(s.roomCase, '2027-06-01', '2028-05-31')).rejects.toThrow(/整戶在這段期間已經有轉租/);
  });

  it('分租單位先送簽：整戶重疊的期間被擋下，預先檢查說分租單位佔著', async () => {
    const s = await twoSides();
    await signSublease(s.roomCase, '2027-01-01', '2027-12-31');
    expect(await termAvailable(s.whole, '2027-12-31', '2028-12-31')).toEqual({ ok: false, conflict: 'sublet_unit_sublet' });
    await expect(signSublease(s.whole, '2027-12-31', '2028-12-31')).rejects.toThrow(/分租單位在這段期間已經有轉租/);
  });

  it('期間不重疊：兩邊都能送簽', async () => {
    const s = await twoSides();
    await signSublease(s.whole, '2027-01-01', '2027-12-31');
    expect(await termAvailable(s.roomCase, '2028-01-01', '2028-12-31')).toEqual({ ok: true, conflict: null });
    await signSublease(s.roomCase, '2028-01-01', '2028-12-31');
  });

  it('分租單位彼此不比對', async () => {
    const s = await twoSides();
    await signSublease(s.roomCase, '2027-01-01', '2027-12-31');
    expect(await termAvailable(s.room2Case, '2027-01-01', '2027-12-31')).toEqual({ ok: true, conflict: null });
    await signSublease(s.room2Case, '2027-01-01', '2027-12-31');
  });

  it('已佔著期間的轉租只改狀態時不重新檢查：簽完是法律事實', async () => {
    const s = await twoSides();
    await signSublease(s.roomCase, '2027-01-01', '2027-12-31');
    // 舊資料：整戶也佔著重疊的期間（規則上線前送簽的）。之後只改狀態不得被擋下
    await kit.asOwner((db) => db.query(`ALTER TABLE registry.case_terms DISABLE TRIGGER case_terms_sublease_whole_sublet_overlap`));
    await signSublease(s.whole, '2027-06-01', '2028-05-31');
    await kit.asOwner((db) => db.query(`ALTER TABLE registry.case_terms ENABLE TRIGGER case_terms_sublease_whole_sublet_overlap`));
    await asOrg(kit.orgA, (db) => db.query(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [s.whole]));
  });
});

describe('整戶與分租單位的刊登互相影響（同一個業者在同一件包租之下）', () => {
  async function bothListed() {
    const m = await masterLeased();
    const wholeListing = await listAndPublish(m.g.propertyId);
    const roomListing = await listAndPublish(m.room.id);
    expect([wholeListing.status, roomListing.status]).toEqual([200, 200]);
    return { ...m, wholeListing: wholeListing.id, roomListing: roomListing.id };
  }

  it('整戶的轉租送簽：分租單位的刊登自動下架，之後分租單位不能發布新的刊登', async () => {
    const s = await bothListed();
    const whole = await caseOn(s.g.unitId, s.g.requestId, s.masterCaseId, 'sublease');
    await signSublease(whole, '2027-01-01', '2027-12-31');
    expect(await listingState(s.roomListing)).toEqual({ status: 'unlisted', reason: 'whole_unit_sublet' });
    expect(await listingState(s.wholeListing)).toEqual({ status: 'unlisted', reason: 'case_signing' });
    expect(await eligibility(s.room.id)).toEqual({ eligible: false, reason: 'unit_leased', blockedBy: 'whole_unit' });
    const again = await listAndPublish(s.room.id);
    expect([again.status, again.code]).toEqual([409, 'whole_unit_sublet']);
  });

  it('分租單位的轉租送簽：整戶的刊登自動下架，之後整戶不能發布新的刊登；別的分租單位不受影響', async () => {
    const s = await bothListed();
    const room2 = await splitRoom(s.g.propertyId, '302');
    const room2Listing = await listAndPublish(room2.id);
    expect(room2Listing.status).toBe(200);
    const roomCase = await caseOn(s.room.unitId, s.g.requestId, s.masterCaseId, 'sublease');
    await signSublease(roomCase, '2027-01-01', '2027-12-31');
    expect(await listingState(s.wholeListing)).toEqual({ status: 'unlisted', reason: 'sublet_unit_sublet' });
    expect(await listingState(s.roomListing)).toEqual({ status: 'unlisted', reason: 'case_signing' });
    expect(await listingState(room2Listing.id)).toEqual({ status: 'published', reason: null });
    expect(await eligibility(s.g.propertyId)).toEqual({ eligible: false, reason: 'unit_leased', blockedBy: 'sublet_unit' });
    const again = await listAndPublish(s.g.propertyId);
    expect([again.status, again.code]).toEqual([409, 'sublet_unit_sublet']);
  });
});

describe('包租案件結束或屆滿時，事後分出的單位的刊登自動下架', () => {
  it('包租案件進入退租中', async () => {
    const m = await masterLeased();
    const listing = await listAndPublish(m.room.id);
    expect(listing.status).toBe(200);
    await asOrg(kit.orgA, (db) => db.query(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [m.masterCaseId]));
    expect(await listingState(listing.id)).toEqual({ status: 'unlisted', reason: 'case_ended' });
  });

  it('包租租期屆滿（每日的計時器）', async () => {
    const m = await masterLeased({ term: { startDate: '2026-01-01', endDate: '2026-12-31' } });
    const listing = await listAndPublish(m.room.id);
    expect(listing.status).toBe(200);
    await inPractice((tx) => tx.query('SELECT registry.unlist_expired_master_lease($1, $2::timestamptz)', [m.masterCaseId, new Date().toISOString()]));
    expect(await listingState(listing.id)).toEqual({ status: 'published', reason: null });
    await kit.asOwner((db) => db.query(`UPDATE registry.case_terms SET term_end = '2026-01-31' WHERE case_id = $1`, [m.masterCaseId]));
    await inPractice((tx) => tx.query('SELECT registry.unlist_expired_master_lease($1, $2::timestamptz)', [m.masterCaseId, new Date().toISOString()]));
    expect(await listingState(listing.id)).toEqual({ status: 'unlisted', reason: 'case_ended' });
  });
});
