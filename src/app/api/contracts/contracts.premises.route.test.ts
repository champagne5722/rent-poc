import { NextRequest } from 'next/server';
import fs from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateMandate, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { DATA_DIR } from '@/lib/db';
import { createPropertyAt } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import type { SignatureField } from '@/lib/types';
import { PUT as putPremises } from '../properties/[id]/premises/route';
import { POST as reload } from './[id]/premises/reload/route';
import { PUT } from './[id]/route';
import { POST as createRoute } from './route';
import { deliverDraft } from './review-delivery-test-kit';
import { checkThenSend } from './send-check-test-kit';

// 簽署模組把文件寫在 DATA_DIR。換成暫存目錄，測試不碰 repo 的 data/
vi.mock('@/lib/db', async (importOriginal) => {
  const os = await import('node:os');
  const fsMod = await import('node:fs');
  const pathMod = await import('node:path');
  return {
    ...(await importOriginal<typeof import('@/lib/db')>()),
    DATA_DIR: fsMod.mkdtempSync(pathMod.join(os.tmpdir(), 'contracts-premises-')),
  };
});

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #1481：住宅租賃契約草稿從物件帶入登記標示（規格 #1478 第 6、8、12 點，ADR-0120 決議 6）。
// 接縫：POST /api/contracts（建立草稿）、PUT /api/contracts/[id]（草稿存檔）、POST /api/contracts/[id]/premises/reload（重新帶入），
// 物件的登記標示經 PUT /api/properties/[id]/premises 寫入。前例是契約的權利範圍（contracts.co-owner-consent.route.test.ts）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(async () => {
  await kit.close();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
});
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const NO_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

const COMPLETE = {
  landSection: '龍泉段',
  landSubSection: '一小段',
  landLotNos: '123',
  exclusiveArea: 98.76,
  mainFloors: [{ floor: '三層', area: 98.76 }],
  mainUse: '住家用',
  accessoryBuildings: [{ use: '陽台', area: 8.5 }],
  commonParts: [{ buildingNo: '01234-000', rightsScope: '10000 分之 123', area: 20.1 }],
  hasParking: true,
  carSpaces: 1,
  motorcycleSpaces: 0,
  carParking: { level: 'below', floor: '地下一層', kind: 'flat', spaceNo: '12' },
};
const CHANGED = { ...COMPLETE, mainUse: '集合住宅', exclusiveArea: 100.5 };

const READY_FIELDS = {
  landlordName: '王大明',
  landlordEmail: 'landlord@example.com',
  tenantName: '王租客',
  tenantEmail: 'tenant@example.com',
  startDate: '2026-09-01',
  endDate: '2027-08-31',
  rent: 21000,
};
const SIGNATURE_FIELDS: SignatureField[] = [
  { id: 'f1', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
  { id: 'f2', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
];

const asOrg = (orgId: string, hasPracticeEntity = false) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

async function writeMark(propertyId: string, mark: unknown): Promise<void> {
  const res = await putPremises(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ mark }) }), ctx(propertyId));
  expect(res.status, await res.clone().text()).toBe(200);
}

async function createDraft(propertyId: string): Promise<string> {
  const res = await createRoute(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: propertyId, case_kind: 'lease' }) }));
  expect(res.status, await res.clone().text()).toBe(201);
  return (await json(res)).data.id as string;
}

const put = (id: string, body: Record<string, unknown>) => PUT(new NextRequest('http://localhost/api/contracts/x', { method: 'PUT', body: JSON.stringify(body) }), ctx(id));
const reloadOf = (id: string) => reload(new NextRequest('http://localhost/api/contracts/x/premises/reload', { method: 'POST' }), ctx(id));

/** 直接讀資料庫裡的合約欄位，不經 GET 的帶入（逐位元比對用）。 */
async function rawFields(contractId: string, orgId = kit.orgA): Promise<string> {
  const rows = await withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: string }>('SELECT fields::text AS fields FROM org.contracts WHERE id = $1', [contractId])).rows);
  return rows[0].fields;
}
const fieldsOf = async (contractId: string, orgId = kit.orgA) => JSON.parse(await rawFields(contractId, orgId)) as Record<string, unknown>;

/** 屋主（甲組織）自己的已核對物件。 */
const ownProperty = () => createPropertyAt(kit, 'verified', { orgId: kit.orgA });

async function setStatus(contractId: string, status: string): Promise<void> {
  await kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    await db.query('UPDATE org.contracts SET status = $2 WHERE id = $1', [contractId, status]);
    await db.query(`SELECT set_config('app.org_id', '', false)`);
  });
}

describe('建立草稿時帶入', () => {
  it('屋主自租：物件的登記標示填齊後建立草稿，premises 和物件相同', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    expect((await fieldsOf(id)).premises).toEqual(COMPLETE);
  });

  it('租賃代管：業者建立的草稿帶入屋主物件的登記標示', async () => {
    await seedPracticeOrg(kit, { orgId: kit.orgA });
    const mandator = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '測試委託人')`, [mandator, `mandator-${mandator.toLowerCase()}@example.com`]));
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', submittedByPartyId: mandator });
    await activateMandate(kit, { practiceOrgId: kit.orgA, granted, mandatorPartyId: mandator, scopes: ['repair'] });
    // 屋主（乙組織）在自己的物件上填登記標示
    asOrg(kit.orgB);
    await writeMark(granted.ownerPropertyId, COMPLETE);
    // 業者（甲組織）從因為申請而持有的物件建立租賃代管草稿
    asOrg(kit.orgA, true);
    const id = await createDraft(granted.propertyId);
    const fields = await fieldsOf(id);
    expect(fields.landlordEmail).toMatch(/^mandator-/);
    expect(fields.premises).toEqual(COMPLETE);
  });

  it('物件沒有登記標示：草稿照常建立，沒有 premises 鍵', async () => {
    const id = await createDraft(await ownProperty());
    expect(await fieldsOf(id)).not.toHaveProperty('premises');
  });
});

describe('在草稿上修改', () => {
  it('修改 premises 並存檔後，草稿是新的值，物件的登記標示不變', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    // 這一份契約不含車位
    const { carParking: _carParking, ...withoutCar } = COMPLETE; // eslint-disable-line @typescript-eslint/no-unused-vars
    const edited = { ...withoutCar, hasParking: false, carSpaces: 0 };
    expect((await put(id, { fields: { premises: edited } })).status).toBe(200);
    expect((await fieldsOf(id)).premises).toEqual(edited);
    // 物件不變：新的草稿仍帶入物件原本的值
    const another = await createDraft(propertyId);
    expect((await fieldsOf(another)).premises).toEqual(COMPLETE);
  });

  it('請求裡的 premises 經過和物件相同的形狀檢查：錯誤時回 400，草稿不變；不認得的鍵丟掉', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    const before = await rawFields(id);
    const bad = await put(id, { fields: { premises: { exclusiveArea: -1 } } });
    expect(bad.status).toBe(400);
    expect(await json(bad)).toMatchObject({ field: 'exclusiveArea' });
    expect((await put(id, { fields: { premises: 'abc' } })).status).toBe(400);
    expect((await put(id, { fields: { premises: { mainFloors: [{ floor: '一層' }] } } })).status).toBe(400);
    expect(await rawFields(id)).toBe(before);

    expect((await put(id, { fields: { premises: { mainUse: ' 住家用 ', unknownKey: 'x' } } })).status).toBe(200);
    expect((await fieldsOf(id)).premises).toEqual({ mainUse: '住家用' });
  });

  it('premises 傳 null：這份草稿不記登記標示，鍵移除', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    expect((await put(id, { fields: { premises: null } })).status).toBe(200);
    expect(await fieldsOf(id)).not.toHaveProperty('premises');
  });

  it('沒有傳 premises 的存檔保留草稿上的值', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    expect((await put(id, { fields: { rent: 22000 } })).status).toBe(200);
    expect(await fieldsOf(id)).toMatchObject({ premises: COMPLETE, rent: 22000 });
  });
});

describe('物件修改之後與重新帶入', () => {
  it('物件修改之後，已建立的草稿逐位元不變；重新帶入後，premises 等於物件當時的值', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    const before = await rawFields(id);
    await writeMark(propertyId, CHANGED);
    expect(await rawFields(id)).toBe(before);

    const res = await reloadOf(id);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ id, premises: CHANGED });
    const after = await fieldsOf(id);
    expect(after.premises).toEqual(CHANGED);
    // 其他欄位不動
    expect({ ...after, premises: undefined }).toEqual({ ...JSON.parse(before), premises: undefined });
  });

  it('重新帶入蓋掉草稿上改過的值：整份取代', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    expect((await put(id, { fields: { premises: { mainUse: '辦公室' } } })).status).toBe(200);
    expect((await reloadOf(id)).status).toBe(200);
    expect((await fieldsOf(id)).premises).toEqual(COMPLETE);
  });

  it('改版前的草稿沒有 premises 鍵：存檔後仍然沒有；執行重新帶入後才有', async () => {
    const propertyId = await ownProperty();
    const id = await createDraft(propertyId);
    // 模擬這次改版前建立的草稿：物件之後才填登記標示
    await writeMark(propertyId, COMPLETE);
    expect((await put(id, { fields: { rent: 23000 } })).status).toBe(200);
    expect(await fieldsOf(id)).not.toHaveProperty('premises');
    expect((await reloadOf(id)).status).toBe(200);
    expect((await fieldsOf(id)).premises).toEqual(COMPLETE);
  });

  it('物件還沒有登記標示時重新帶入：成功，草稿沒有 premises 鍵', async () => {
    const id = await createDraft(await ownProperty());
    const res = await reloadOf(id);
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ id, premises: null });
    expect(await fieldsOf(id)).not.toHaveProperty('premises');
  });

  it('建立草稿與重新帶入用同一個規則：結果相同', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const created = await createDraft(propertyId);
    const legacy = await createDraft(propertyId);
    expect((await put(legacy, { fields: { premises: null } })).status).toBe(200);
    expect((await reloadOf(legacy)).status).toBe(200);
    expect((await fieldsOf(legacy)).premises).toEqual((await fieldsOf(created)).premises);
  });
});

describe('送簽之後', () => {
  it('送簽之後修改物件，契約的欄位逐位元相同；重新帶入回 409，契約不變', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    expect((await put(id, { fields: READY_FIELDS, signature_fields: SIGNATURE_FIELDS, signing_method: 'online' })).status).toBe(200);
    await deliverDraft(id);
    actAs(kit.orgA);
    const { res } = await checkThenSend(id);
    expect(res.status).toBe(200);
    const sent = await rawFields(id);
    expect(JSON.parse(sent).premises).toEqual(COMPLETE);

    await writeMark(propertyId, CHANGED);
    expect(await rawFields(id)).toBe(sent);

    const refused = await reloadOf(id);
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: 'premises_reload_not_draft' });
    expect(await rawFields(id)).toBe(sent);
  });

  it.each(['completed', 'voided', 'declined'])('狀態 %s 的契約：重新帶入回 409，契約不變', async (status) => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    await setStatus(id, status);
    await writeMark(propertyId, CHANGED);
    const before = await rawFields(id);
    const res = await reloadOf(id);
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: 'premises_reload_not_draft' });
    expect(await rawFields(id)).toBe(before);
  });
});

describe('授權', () => {
  it('別的組織的契約、不存在的契約、格式錯誤的 ID：回應和既有的「契約不存在」逐位元相同', async () => {
    const propertyId = await ownProperty();
    await writeMark(propertyId, COMPLETE);
    const id = await createDraft(propertyId);
    const before = await rawFields(id);

    actAs(kit.orgB);
    const snap = async (res: Response) => ({ status: res.status, text: await res.text() });
    const other = await snap(await reloadOf(id));
    const missing = await snap(await reloadOf(NO_ID));
    const malformed = await snap(await reloadOf('not-a-ulid'));
    // 既有的「契約不存在」：PUT 別的組織的契約
    const existing = await snap(await put(id, { fields: {} }));
    expect(other.status).toBe(404);
    expect(other).toEqual(missing);
    expect(other).toEqual(malformed);
    expect(other).toEqual(existing);
    expect(await rawFields(id, kit.orgA)).toBe(before);
  });
});
