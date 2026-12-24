import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getContractRoute, PUT as putContract } from './[id]/route';
import { GET as getPractitioners, PUT as putPractitioners } from './[id]/practitioners/route';
import { POST as postContract } from './route';

// 五種業務的合約草稿：業者與執業人員的登記欄位一律由登錄資料帶入，使用者改不動（#855 的補充需求，使用者 2026-12-17 同意）。
// 名稱、統一編號、登記證字號，與管理人員或經紀人的姓名、證書字號。接縫是 PUT 之後再 GET 的內容。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  vi.stubEnv('PRACTICE_REGISTRY', 'live');
  kit = await setupRouteDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await kit.close();
});

const OWNER = newUlid();
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) => new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

interface Registered {
  name: string;
  taxId: string;
  permits: Record<string, string>;
}
let registered: Registered;

beforeEach(async () => {
  await kit.reset();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主')`, [OWNER]));
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: { brokerage: 'verified' }, broker: { partyId: newUlid(), email: 'broker@example.com', name: '周經紀' } });
  registered = await kit.asOwner(async (db) => {
    const { rows } = await db.query<{ name: string; tax_id: string; kind: string; permit_no: string }>(
      'SELECT e.name, e.tax_id, l.kind, l.permit_no FROM registry.practice_entities e JOIN registry.practice_licenses l ON l.entity_id = e.id',
    );
    return { name: rows[0].name, taxId: rows[0].tax_id, permits: Object.fromEntries(rows.map((r) => [r.kind, r.permit_no])) };
  });
  asPractice();
});

const create = async (payload: Record<string, unknown>): Promise<{ id: string; caseId: string }> => {
  const res = await postContract(req('POST', payload));
  const body = await json(res);
  expect({ status: res.status, error: body.error }).toEqual({ status: 201, error: undefined });
  return { id: body.data.id, caseId: body.data.case_id };
};
const fieldsOf = async (id: string) => (await json(await getContractRoute(req('GET'), ctx(id)))).data.fields;

/** 指派第一位可選的執業人員。 */
async function assign(id: string): Promise<void> {
  const { options } = (await json(await getPractitioners(req('GET'), ctx(id)))).data;
  const seat = options.seats[0];
  const entity = seat.entities[0];
  const res = await putPractitioners(req('PUT', { assignments: [{ slot: seat.ruleId, entityId: entity.id, practitionerId: entity.practitioners[0].id, partySignerId: entity.partySigners[0]?.id ?? null }] }), ctx(id));
  expect(res.status).toBe(200);
}

// 簽署人姓名也是平台依所選的簽署人帶入，請求裡自訂的不收（#1287）
const FAKE = { entityName: '偽造公司', taxId: '00000000', licenseNo: '偽造字號', signatoryName: '偽造的簽署人' };
const FAKE_PERSON = { name: '偽造的人', certificateNo: '偽造證號' };

async function expectPlatformFilled(id: string, tampered: Record<string, unknown>, read: (fields: Record<string, any>) => Record<string, unknown>, expected: Record<string, unknown>) { // eslint-disable-line @typescript-eslint/no-explicit-any
  await assign(id);
  expect(read(await fieldsOf(id))).toMatchObject(expected);
  expect((await putContract(req('PUT', { fields: tampered }), ctx(id))).status).toBe(200);
  const after = await fieldsOf(id);
  expect(read(after)).toMatchObject(expected);
  expect(JSON.stringify(after)).not.toContain('偽造');
}

describe('登記欄位由登錄資料帶入，使用者改不動', () => {
  it('委託管理契約', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
    const { id } = await create({ case_kind: 'management', request_id: g.requestId });
    await expectPlatformFilled(
      id,
      { mandatary: FAKE, manager: FAKE_PERSON },
      (f) => ({ ...f.mandatary, manager: f.manager.name, certificate: f.manager.certificateNo }),
      { entityName: registered.name, taxId: registered.taxId, licenseNo: registered.permits.management, manager: '路由測試帳號', certificate: expect.stringContaining('內授營') },
    );
  });

  it('包租契約', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER });
    const { id } = await create({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    await expectPlatformFilled(
      id,
      { terms: { partyB: FAKE, manager: FAKE_PERSON } },
      (f) => ({ ...f.terms.partyB, manager: f.terms.manager.name, certificate: f.terms.manager.certificateNo }),
      { entityName: registered.name, taxId: registered.taxId, licenseNo: registered.permits.master_lease, manager: '路由測試帳號', certificate: expect.stringContaining('內授營') },
    );
  });

  it('轉租契約', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER });
    const master = await create({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
    await activateCase(kit, kit.orgA, master.caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
    const { id } = await create({ property_id: g.propertyId, case_kind: 'sublease' });
    await expectPlatformFilled(
      id,
      { terms: { partyA: FAKE, manager: FAKE_PERSON } },
      (f) => ({ ...f.terms.partyA, manager: f.terms.manager.name, certificate: f.terms.manager.certificateNo }),
      { entityName: registered.name, taxId: registered.taxId, licenseNo: registered.permits.master_lease, manager: '路由測試帳號', certificate: expect.stringContaining('內授營') },
    );
  });

  it('委託租賃契約', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'letting_mandate', submittedByPartyId: OWNER });
    const { id } = await create({ case_kind: 'letting_mandate', request_id: g.requestId });
    await expectPlatformFilled(
      id,
      { mandataryName: '偽造公司', mandatary: FAKE, broker: FAKE_PERSON },
      (f) => ({ name: f.mandataryName, taxId: f.mandatary.taxId, broker: f.broker.name, certificate: f.broker.certificateNo }),
      { name: registered.name, taxId: registered.taxId, broker: '周經紀', certificate: expect.stringContaining('北市地登') },
    );
  });

  it('租賃契約：自管沒有業者；代管的出租人是屋主，由案件帶入，契約範本沒有業者的登記欄位', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: OWNER });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted: g, mandatorPartyId: OWNER, scopes: ['repair'] });
    const managed = await create({ property_id: g.propertyId, case_kind: 'lease' });
    expect((await putContract(req('PUT', { fields: { landlordName: '偽造的人', landlordEmail: 'x@example.com' } }), ctx(managed.id))).status).toBe(200);
    // 出租人姓名是屋主核對過的姓名（#1286，test-kit 預設「王大明」），不是帳號的顯示名稱
    expect(await fieldsOf(managed.id)).toMatchObject({ landlordName: '王大明', landlordEmail: 'owner@example.com' });

    actAs(kit.orgB);
    const own = await create({ property_id: await createPropertyAt(kit, 'verified', { orgId: kit.orgB }), case_kind: 'lease' });
    expect(await fieldsOf(own.id)).not.toHaveProperty('mandatary');
  });
});
