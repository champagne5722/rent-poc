import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { leaseOutCaseKindOn } from '@/lib/case-store';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createForProperty } from '../properties/[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as submit } from '../rent/listings/[id]/inquiries/route';
import { GET as frontGet } from '../rent/listings/[id]/route';
import { POST as createContract } from '../contracts/route';
import { GET as getContractOne } from '../contracts/[id]/route';
import { checkSend } from '../contracts/send-check-test-kit';
import { GET as list } from './route';
import { GET as getOne } from './[id]/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #1454：包租業者從自己刊登的詢問擬約，伺服端依「組織憑哪一種申請持有這個租賃單位」建轉租案件。
// 舊畫面的按鈕一律送 case_kind: 'lease'（src/lib/inquiries/display.ts 的 draftRequestBody），測試照這個請求本文打正式的 route。
// 甲組織（kit.orgA）是包租業者，乙組織（kit.orgB）是屋主。PGlite，app_rw，RLS 生效。
// 日期由今天推出，不寫死（避免測試過一段時間後自己失敗）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-wang@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]));
  asPractice();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (payload?: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: payload === undefined ? undefined : JSON.stringify(payload) });
const get = () => new NextRequest('http://localhost/x');
const draft = (payload: Record<string, unknown>) => createContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(payload) }));

const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

const DAY = 86_400_000;
const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);

const form = {
  name: '小林',
  phone: '0912-345-678',
  email: 'Lin@Example.com',
  viewing_note: '平日晚上',
  message: '可以養貓嗎',
  consent: true,
  notice_version: INQUIRY_NOTICE_VERSION,
};

/** 用 app_owner 改業者自己的表，造出包租案件的各種狀態。 */
const asOwnerOf = (sql: string, params: unknown[]) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(sql, params);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const inPractice = <T,>(sql: string, params: unknown[]) =>
  withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T & Record<string, unknown>>(sql, params)).rows);

interface Scenario {
  propertyId: string;
  masterCaseId: string;
  listingId: string;
  inquiryId: string;
}

/** 包租案件生效（租期從 30 天前到兩年後），業者刊登這個單位，小林送出一筆詢問。 */
async function scenario(): Promise<Scenario> {
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY, address: '台北市大安區某路 1 號' });
  const master = await draft({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId });
  expect(master.status).toBe(201);
  const masterCaseId = (await json(master)).data.case_id as string;
  await activateCase(kit, kit.orgA, masterCaseId, { startDate: isoDay(-30), endDate: isoDay(730) });
  const created = await createForProperty(post({ title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(granted.propertyId));
  expect(created.status).toBe(201);
  const listingId = (await json(created)).data.id as string;
  expect((await publish(post(), ctx(listingId))).status).toBe(200);
  expect((await submit(post(form), ctx(listingId))).status).toBe(201);
  const inquiryId = (await json(await list())).data[0].id as string;
  return { propertyId: granted.propertyId, masterCaseId, listingId, inquiryId };
}

const MASTER_CODES = ['no_valid_master_lease', 'sublease_exceeds_master_period', 'no_sublease_consent'];
/** 送簽前檢查 API 列出的原因碼，只取包租相關的三個。這個檢查不送簽。 */
const masterCodes = async (contractId: string) => (await checkSend(contractId)).reasons.map((r) => r.code).filter((c) => MASTER_CODES.includes(c));

const caseCount = async () => (await inPractice<{ n: number }>(`SELECT count(*)::int AS n FROM org.cases WHERE case_kind = 'sublease'`, []))[0].n;

describe('包租業者從詢問擬約，建立轉租案件（#1454）', () => {
  it('舊畫面的請求（case_kind: lease）建出轉租案件，連到生效的包租案件，帶入詢問人；送簽時刊登下架', async () => {
    const s = await scenario();

    const res = await draft({ property_id: s.propertyId, case_kind: 'lease', inquiry_id: s.inquiryId });
    const body = await json(res);
    expect({ status: res.status, error: body.error }).toEqual({ status: 201, error: undefined });
    expect(body.data.case_kind).toBe('sublease');
    const contractId = body.data.id as string;

    const contract = (await json(await getContractOne(get(), ctx(contractId)))).data;
    expect(contract.contract_type).toBe('sublease');
    expect(contract.fields).toMatchObject({ tenantName: '小林', tenantEmail: 'lin@example.com', rent: 18000, deposit: 36000, terms: { partyB: { phone: '0912-345-678' } } });

    const [row] = await inPractice<{ case_kind: string; master: string; source_inquiry_id: string }>(
      `SELECT k.case_kind, org.case_prerequisite_id(k.org_id, k.id, 'sublet_under') AS master, k.source_inquiry_id
         FROM org.cases k JOIN org.contracts c ON c.case_id = k.id WHERE c.id = $1`,
      [contractId],
    );
    expect(row).toEqual({ case_kind: 'sublease', master: s.masterCaseId, source_inquiry_id: s.inquiryId });
    expect((await json(await getOne(get(), ctx(s.inquiryId)))).data).toMatchObject({ status: 'drafted', contract_id: contractId });

    // 同一筆詢問不能再擬約一次
    expect((await json(await draft({ property_id: s.propertyId, case_kind: 'lease', inquiry_id: s.inquiryId }))).code).toBe('inquiry_invalid');

    // 送簽：轉租案件進到簽署中，刊登自動下架，前台讀不到
    expect((await frontGet(get(), ctx(s.listingId))).status).toBe(200);
    await asOwnerOf(`UPDATE org.cases SET state = 'signing' WHERE id = (SELECT case_id FROM org.contracts WHERE id = $1)`, [contractId]);
    expect((await frontGet(get(), ctx(s.listingId))).status).toBe(404);
    const [listing] = await inPractice<{ status: string; unlisted_reason: string }>('SELECT status, unlisted_reason FROM org.listings WHERE id = $1', [s.listingId]);
    expect(listing).toEqual({ status: 'unlisted', unlisted_reason: 'case_signing' });
  });

  it('呼叫端直接帶 case_kind: sublease 也得從詢問擬約', async () => {
    const s = await scenario();
    const res = await draft({ property_id: s.propertyId, case_kind: 'sublease', inquiry_id: s.inquiryId });
    expect(res.status).toBe(201);
    expect((await json(res)).data.case_kind).toBe('sublease');
  });

  const invalidMasterLeases: Array<[string, (masterCaseId: string) => Promise<void>]> = [
    ['未生效（包租還在簽署中）', (id) => asOwnerOf(`UPDATE org.cases SET state = 'signing' WHERE id = $1`, [id])],
    ['退租中', (id) => asOwnerOf(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [id])],
    ['已屆滿（租期最後一天是昨天）', (id) => asOwnerOf(`UPDATE org.cases SET term_start = $2::date, term_end = $3::date WHERE id = $1`, [id, isoDay(-400), isoDay(-1)])],
  ];

  for (const [label, makeInvalid] of invalidMasterLeases) {
    it(`沒有有效的包租案件（${label}）：不建立，回應和「發起流動」建立轉租時相同`, async () => {
      const s = await scenario();
      await makeInvalid(s.masterCaseId);
      const before = await caseCount();
      const fromInquiry = await draft({ property_id: s.propertyId, case_kind: 'lease', inquiry_id: s.inquiryId });
      const direct = await draft({ property_id: s.propertyId, case_kind: 'sublease' });
      const a = { status: fromInquiry.status, ...(await json(fromInquiry)) };
      const b = { status: direct.status, ...(await json(direct)) };
      expect(a).toEqual(b);
      expect(a).toMatchObject({ status: 409, code: 'no_valid_master_lease' });
      expect(await caseCount()).toBe(before);
      expect((await json(await getOne(get(), ctx(s.inquiryId)))).data.status).not.toBe('drafted');
    });
  }

  it('從詢問建的轉租草稿送得出去：送簽前檢查沒有包租相關的原因碼', async () => {
    const s = await scenario();
    const res = await draft({ property_id: s.propertyId, case_kind: 'lease', inquiry_id: s.inquiryId });
    expect(res.status).toBe(201);
    expect(await masterCodes((await json(res)).data.id as string)).toEqual([]);
  });

  it('轉租同意的出租權源已失效：建立照樣回 201，送簽前檢查回 no_sublease_consent；和「發起流動」相同', async () => {
    const s = await scenario();
    await asOwnerOf(`UPDATE org.leasing_authorities SET status = 'lapsed', lapsed_at = now(), lapse_reason = 'user' WHERE source_case_id = $1`, [s.masterCaseId]);
    for (const payload of [
      { property_id: s.propertyId, case_kind: 'lease', inquiry_id: s.inquiryId },
      { property_id: s.propertyId, case_kind: 'sublease' },
    ]) {
      const res = await draft(payload);
      const body = await json(res);
      expect({ status: res.status, case_kind: body.data?.case_kind }, JSON.stringify(payload)).toEqual({ status: 201, case_kind: 'sublease' });
      expect(await masterCodes(body.data.id as string), JSON.stringify(payload)).toEqual(['no_sublease_consent']);
    }
  });

  it('別的租賃單位的詢問、別的組織的詢問、格式錯誤：回 409 inquiry_invalid，不建案件', async () => {
    const s = await scenario();
    const other = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY, address: '台北市大安區某路 2 號' });

    // 屋主組織自己刊登的另一個物件收到的詢問
    actAs(kit.orgB);
    const ownerProperty = await createVerifiedProperty(kit, { orgId: kit.orgB });
    const ownerListing = (await json(await createForProperty(post({ title: '屋主套房', rent: 15000, deposit: 30000, marked_lat: 25.0337, marked_lng: 121.5434 }), ctx(ownerProperty)))).data.id as string;
    await publish(post(), ctx(ownerListing));
    await submit(post(form), ctx(ownerListing));
    const foreignInquiry = (await json(await list())).data[0].id as string;
    asPractice();

    const before = await caseCount();
    for (const payload of [
      { property_id: other.propertyId, case_kind: 'lease', inquiry_id: s.inquiryId },
      { property_id: s.propertyId, case_kind: 'lease', inquiry_id: foreignInquiry },
      { property_id: s.propertyId, case_kind: 'lease', inquiry_id: 'bad' },
      { property_id: s.propertyId, case_kind: 'master_lease', inquiry_id: s.inquiryId },
    ]) {
      const res = await draft(payload);
      expect({ status: res.status, body: await json(res) }, JSON.stringify(payload)).toEqual({ status: 409, body: { error: '這筆詢問不能用來擬約', code: 'inquiry_invalid' } });
    }
    expect(await caseCount()).toBe(before);
  });
});

describe('依組織憑哪一種申請持有這個租賃單位決定案件種類，只有一處判斷（leaseOutCaseKindOn）', () => {
  const kindOn = (orgId: string, propertyId: string) =>
    withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => {
      const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
      return leaseOutCaseKindOn(tx, rows[0].rental_unit_id);
    });

  it('屋主自己的物件：租賃案件', async () => {
    actAs(kit.orgB);
    const propertyId = await createVerifiedProperty(kit, { orgId: kit.orgB });
    expect(await kindOn(kit.orgB, propertyId)).toBe('lease');
  });

  it('代管業者靠委託管理申請持有：租賃案件', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER_PARTY });
    expect(await kindOn(kit.orgA, g.propertyId)).toBe('lease');
  });

  it('包租業者靠住宅包租申請持有：轉租案件', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    expect(await kindOn(kit.orgA, g.propertyId)).toBe('sublease');
  });
});
