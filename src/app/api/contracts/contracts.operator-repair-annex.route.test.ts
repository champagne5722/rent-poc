import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { FILLED_OPERATOR_REPAIR_ANNEX } from '@/lib/master-lease-annex/filled.fixture';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getAnnex } from './[id]/operator-repair-annex/route';
import { PUT as putContract } from './[id]/route';
import { GET as sendCheck } from './[id]/send-check/route';
import { POST } from './route';

// 轉租契約書附件三「包租業負責修繕項目及範圍確認書」（#1319）。接縫是 route：建立草稿的 POST /api/contracts、
// GET /api/contracts/[id]/operator-repair-annex、存草稿的 PUT /api/contracts/[id]、送簽前檢查 GET .../send-check。連線是 PGlite 的 app_rw，RLS 生效。
// 新草稿仍綁轉租範本 v3，v5 的草稿用 NEW_DRAFT_TEMPLATE_VERSIONS 指定（#1492）。

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
afterEach(() => vi.unstubAllEnvs());

const OWNER_PARTY = newUlid();
const actAsOrg = (orgId: string) =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
  await kit.asOwner(async (db) => {
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-ora@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]);
  });
  actAsOrg(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const put = (id: string, fields: Record<string, unknown>) => putContract(req('PUT', { fields }), ctx(id));
const get = (id: string) => getAnnex(req('GET'), ctx(id));
const stored = async (id: string) =>
  (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, any> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows))[0].fields; // eslint-disable-line @typescript-eslint/no-explicit-any

const MASTER_REPAIR = {
  version: 1,
  entries: {
    '室外:大門': { quantity: '1', handover: 'as_is', damage: 'operator', cost: 'lessor', note: '屋主換過' },
    '廚房及衛浴設備等:馬桶': { quantity: '2', handover: 'after_repair', damage: 'lessor', cost: 'lessor', note: '更換水箱' },
  },
  extras: [{ item: '熱水器', quantity: '1', handover: 'as_is', damage: 'operator', cost: 'lessor' }],
  contact: 'other',
  contactNote: '屋主電話',
};

/** 包租合約（附件三填過或沒填）生效後，業者建立的轉租草稿。`version` 是轉租範本版本，3 是新草稿的預設。 */
async function scenario({ version = 5, repairAnnex }: { version?: 3 | 4 | 5; repairAnnex?: unknown } = {}): Promise<{ masterId: string; subleaseId: string }> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const created = await POST(req('POST', { property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId }));
  expect(created.status).toBe(201);
  const master = (await json(created)).data;
  if (repairAnnex) expect((await put(master.id, { repairAnnex })).status).toBe(200);
  await activateCase(kit, kit.orgA, master.case_id, { startDate: '2027-01-01', endDate: '2029-12-31' });
  vi.stubEnv('NEW_DRAFT_TEMPLATE_VERSIONS', version === 3 ? '' : `sublease:${version}`);
  const sub = await POST(req('POST', { property_id: g.propertyId, case_kind: 'sublease' }));
  expect(sub.status, await sub.clone().text()).toBe(201);
  const subleaseId = (await json(sub)).data.id as string;
  expect((await stored(subleaseId)).templateVersion).toBe(version);
  return { masterId: master.id, subleaseId };
}

describe('建立轉租草稿時帶入包租附件三的設備', () => {
  it('帶入設備、數量與點交狀態；責任歸屬、費用負擔、備註與聯絡方式不帶入', async () => {
    const { masterId, subleaseId } = await scenario({ repairAnnex: MASTER_REPAIR });
    expect((await stored(subleaseId)).operatorRepairAnnex).toEqual({
      version: 1,
      entries: { '室外:大門': { quantity: '1', handover: 'as_is' }, '廚房及衛浴設備等:馬桶': { quantity: '2', handover: 'after_repair' } },
      extras: [{ item: '熱水器', quantity: '1', handover: 'as_is' }],
      contact: null,
      contactNote: '',
    });
    expect((await stored(masterId)).repairAnnex).toEqual(MASTER_REPAIR);
  });

  it('帶入之後業者能改', async () => {
    const { subleaseId } = await scenario({ repairAnnex: MASTER_REPAIR });
    expect((await put(subleaseId, { operatorRepairAnnex: FILLED_OPERATOR_REPAIR_ANNEX })).status).toBe(200);
    expect((await stored(subleaseId)).operatorRepairAnnex).toEqual(FILLED_OPERATOR_REPAIR_ANNEX);
  });

  it('包租附件三沒填過：轉租是空白的附件三', async () => {
    const { subleaseId } = await scenario();
    expect((await stored(subleaseId)).operatorRepairAnnex).toEqual({ version: 1, entries: {}, extras: [], contact: null, contactNote: '' });
  });

  it.each([3, 4] as const)('範本 v%i 沒有附件三，不帶入', async (version) => {
    const { subleaseId } = await scenario({ version, repairAnnex: MASTER_REPAIR });
    expect(await stored(subleaseId)).not.toHaveProperty('operatorRepairAnnex');
  });
});

describe('GET /api/contracts/[id]/operator-repair-annex', () => {
  it('轉租 v5：分區的設備、選項、簽章人、已存的內容與缺漏清單', async () => {
    const { subleaseId } = await scenario({ repairAnnex: MASTER_REPAIR });
    const res = await get(subleaseId);
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data).toMatchObject({
      version: 1,
      title: '附件三　包租業負責修繕項目及範圍確認書',
      scheduleTitle: '包租業負責修繕項目及範圍明細表',
      clauseRef: '第十一條第二項',
      basicDataClause: '第二十四條',
      signers: ['包租業'],
      handovers: [{ value: 'as_is', label: '現狀' }, { value: 'after_repair', label: '修繕後點交' }],
      repairs: [{ value: 'yes', label: '有' }, { value: 'no', label: '無' }],
      contacts: [{ value: 'clause', label: '同本契約第二十四條包租業基本資料' }, { value: 'other', label: '其他聯絡方式' }],
      editable: true,
    });
    expect(data.columns).toEqual(['區域', '設備或設施及數量', '點交狀態', '租賃期間損壞之修繕責任', '備註']);
    expect(data.areas.map((a: { area: string }) => a.area)).toEqual(['室外', '客餐廳及臥室', '廚房及衛浴設備等']);
    expect(data.areas[0].items[0]).toEqual({ key: '室外:大門', label: '大門' });
    expect(data.notes).toHaveLength(5);
    expect(data.annex).toEqual((await stored(subleaseId)).operatorRepairAnnex);
    expect(data.issues).toContainEqual({ code: 'operator_repair_annex.repair', row: '室外:大門', message: '附件三「室外 大門」請選租賃期間損壞之修繕責任' });
    expect(data.issues).toContainEqual({ code: 'operator_repair_annex.contact', row: null, message: '附件三請選修繕聯絡方式' });
  });

  it('沒有附件三的合約（轉租 v4、包租）：404 no_operator_repair_annex；不存在的合約：404', async () => {
    const { masterId, subleaseId } = await scenario({ version: 4 });
    for (const id of [subleaseId, masterId]) {
      const res = await get(id);
      expect(res.status).toBe(404);
      expect((await json(res)).code).toBe('no_operator_repair_annex');
    }
    expect((await get(newUlid())).status).toBe(404);
  });

  it('另一個組織的身分：讀與存都是 404，和不存在的合約同一個回應，內容不變', async () => {
    const { subleaseId } = await scenario({ repairAnnex: MASTER_REPAIR });
    const before = await stored(subleaseId);
    actAsOrg(kit.orgB);
    const [mine, missing] = [await get(subleaseId), await get(newUlid())];
    expect(mine.status).toBe(404);
    expect(await json(mine)).toEqual(await json(missing));
    expect((await put(subleaseId, { operatorRepairAnnex: FILLED_OPERATOR_REPAIR_ANNEX })).status).toBe(404);
    expect(await stored(subleaseId)).toEqual(before);
  });
});

describe('存附件三與送簽前還差', () => {
  it('形狀不對：400 與說明，內容不變；填好：200，缺漏清單是空的', async () => {
    const { subleaseId } = await scenario();
    const before = await stored(subleaseId);
    const bad = await put(subleaseId, { operatorRepairAnnex: { ...FILLED_OPERATOR_REPAIR_ANNEX, entries: { '室外:大門': { repair: 'lessor' } } } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toBe('附件三的修繕責任不正確');
    expect(await stored(subleaseId)).toEqual(before);
    expect((await put(subleaseId, { operatorRepairAnnex: FILLED_OPERATOR_REPAIR_ANNEX })).status).toBe(200);
    expect((await json(await get(subleaseId))).data.issues).toEqual([]);
  });

  it('沒填完的項目在送簽前檢查列為 fields_missing，文字和附件三的缺漏清單同一句', async () => {
    const { subleaseId } = await scenario({ repairAnnex: MASTER_REPAIR });
    const issues = (await json(await get(subleaseId))).data.issues as { message: string }[];
    expect(issues.length).toBeGreaterThan(0);
    const reasons = (await json(await sendCheck(new NextRequest('http://localhost/api/x?method=online'), ctx(subleaseId)))).data.reasons as { code: string; field?: string }[];
    const fields = reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field);
    for (const issue of issues) expect(fields).toContain(issue.message);
  });
});
