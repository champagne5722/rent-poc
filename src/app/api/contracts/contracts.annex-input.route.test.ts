import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { blankConditionAnnex, conditionAnnexFromEquipment } from '@/lib/master-lease-annex';
import { blankRepairAnnex } from '@/lib/master-lease-annex/repair';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { PUT as putContract } from './[id]/route';
import { POST } from './route';

// 包租契約書附件一與附件三存草稿（#862）：PUT /api/contracts/[id] 在伺服器端檢查附件的格式與長度，不合格回 400，合格寫進合約欄位。
// 連線是 PGlite 的 app_rw，RLS 生效。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const OWNER_PARTY = newUlid();

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-annex@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]);
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const put = (id: string, fields: Record<string, unknown>) =>
  putContract(new NextRequest('http://localhost/api/x', { method: 'PUT', body: JSON.stringify({ fields }) }), ctx(id));

/** 業者建一份包租合約草稿（範本 v4）。 */
async function createDraft(): Promise<string> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const res = await POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId }) }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

const stored = async (id: string) =>
  (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows))[0].fields;

describe('PUT /api/contracts/[id] 的附件檢查', () => {
  it('附件一與附件三格式正確：200，內容寫進合約欄位', async () => {
    const id = await createDraft();
    const conditionAnnex = { ...blankConditionAnnex(), filledOn: '2026-12-18', choices: { leak: 'no' }, values: { buildingType: '華廈' } };
    const repairAnnex = { ...blankRepairAnnex(), entries: { '室外:大門': { quantity: '1', handover: 'as_is', damage: 'lessor', cost: 'lessor' } }, contact: 'clause' };
    expect((await put(id, { conditionAnnex, repairAnnex })).status).toBe(200);
    const fields = await stored(id);
    expect(fields.conditionAnnex).toEqual(conditionAnnex);
    expect(fields.repairAnnex).toEqual(repairAnnex);
  });

  it.each([
    ['附件一不是物件', { conditionAnnex: 'x' }, /附件一/],
    ['附件一填寫的字超過 200 字', { conditionAnnex: { ...blankConditionAnnex(), values: { buildingType: '字'.repeat(201) } } }, /附件一/],
    ['附件一的選項值不是字串', { conditionAnnex: { ...blankConditionAnnex(), choices: { leak: 1 } } }, /附件一/],
    ['附件三不是物件', { repairAnnex: [] }, /附件三/],
    ['附件三的責任歸屬不在選項內', { repairAnnex: { ...blankRepairAnnex(), entries: { '室外:大門': { damage: 'someone' } } } }, /附件三/],
    ['附件三的備註超過 200 字', { repairAnnex: { ...blankRepairAnnex(), entries: { '室外:大門': { note: '字'.repeat(201) } } } }, /附件三/],
    ['附件三自己加的設備過多', { repairAnnex: { ...blankRepairAnnex(), extras: Array.from({ length: 51 }, () => ({ item: 'x' })) } }, /附件三/],
  ])('%s：400，合約欄位不變', async (_name, fields, message) => {
    const id = await createDraft();
    const before = await stored(id);
    const res = await put(id, fields);
    expect(res.status).toBe(400);
    expect((await json(res)).error).toMatch(message);
    expect(await stored(id)).toEqual(before);
  });

  it('設備清單帶入的第 12 項：大量不在官方清單的長名稱設備，原樣存回必須是 200（建約精靈每次存檔送整份）', async () => {
    const id = await createDraft();
    // 100 項，名稱各 100 字，數量 9999：設備清單的最大可能長度
    const equipment = Array.from({ length: 100 }, (_, i) => ({ name: `${String(i).padStart(3, '0')}${'設'.repeat(97)}`, quantity: 9999 }));
    const conditionAnnex = conditionAnnexFromEquipment(equipment);
    expect(conditionAnnex.values['equipment:other'].length).toBeGreaterThan(10000);
    expect((await put(id, { conditionAnnex })).status).toBe(200);
    expect((await stored(id)).conditionAnnex).toEqual(conditionAnnex);
  });

  it('第 12 項「其他」超過上限（10,600 字）仍回 400；其他填寫值維持 200 字', async () => {
    const id = await createDraft();
    const tooLong = { ...blankConditionAnnex(), values: { 'equipment:other': '設'.repeat(10601) } };
    expect((await put(id, { conditionAnnex: tooLong })).status).toBe(400);
  });
});

describe('PUT /api/contracts/[id] 不收 paymentTerms 的合約類型（#1336）', () => {
  it('包租合約帶 paymentTerms（含完整帳號）存檔：200，合約欄位沒有這個鍵', async () => {
    const id = await createDraft();
    const res = await put(id, { paymentTerms: { rentPayment: 'transfer', transferAccount: '0001-2345-6789' }, extra: 'x' });
    expect(res.status).toBe(200);
    const fields = await stored(id);
    expect(fields).not.toHaveProperty('paymentTerms');
    expect(JSON.stringify(fields)).not.toContain('2345');
  });
});

describe('PUT /api/contracts/[id] 不收租賃標的與最上層當事人聯絡資料的合約：包租 v5、轉租 v3（#1337、#1317）', () => {
  const NEW_FIELDS = {
    premisesTerms: { scope: 'part', partFloor: '3', encumbrance: 'yes', encumbranceKind: '抵押權' },
    propertyBuildingNo: '01234-000',
    partyA: { registeredAddress: '臺北市（示範）大安區測試路 10 號', mailingAddress: '臺北市（示範）大安區測試路 10 號 3 樓', phone: '0912-000-111' },
    // 最上層的 partyB 是住宅租賃契約的承租人聯絡資料；包租與轉租的在 terms.partyB（#1317），請求帶最上層的一律丟掉
    partyB: { registeredAddress: '新北市（示範）板橋區測試街 20 號', phone: '0922-000-222' },
  };

  it('包租合約帶 premisesTerms、propertyBuildingNo、partyA、partyB 存檔：200，合約欄位沒有這四個鍵', async () => {
    const id = await createDraft();
    const res = await put(id, { ...NEW_FIELDS, extra: 'x' });
    expect(res.status).toBe(200);
    const fields = await stored(id);
    for (const key of Object.keys(NEW_FIELDS)) expect(fields, key).not.toHaveProperty(key);
    expect(fields.extra).toBe('x');
  });

  it('轉租合約帶同樣的欄位存檔：200，合約欄位沒有這四個鍵', async () => {
    const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
    const master = await POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId }) }));
    expect(master.status).toBe(201);
    const masterBody = (await json(master)).data;
    const filled = { tenantName: '乙公司', tenantEmail: 'practice-signer@example.com', startDate: '2027-01-01', endDate: '2029-12-31', rent: 30000, deposit: 60000, payDay: 5 };
    expect((await put(masterBody.id, filled)).status).toBe(200);
    await activateCase(kit, kit.orgA, masterBody.caseId ?? masterBody.case_id, { startDate: '2027-01-01', endDate: '2029-12-31' });
    const created = await POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: g.propertyId, case_kind: 'sublease' }) }));
    expect(created.status).toBe(201);
    const id = (await json(created)).data.id as string;
    const res = await put(id, { ...NEW_FIELDS, extra: 'x' });
    expect(res.status).toBe(200);
    const fields = await stored(id);
    for (const key of Object.keys(NEW_FIELDS)) expect(fields, key).not.toHaveProperty(key);
    expect(fields.extra).toBe('x');
  });
});
