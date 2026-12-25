import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { FILLED_SUBLEASE_CONDITION_ANNEX } from '@/lib/master-lease-annex/filled.fixture';
import { withTx } from '@/lib/pg/database';
import { actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getMasterLeaseAnnex } from './[id]/condition-annex/master-lease/route';
import { GET as getConditionAnnex } from './[id]/condition-annex/route';
import { PUT as putContract } from './[id]/route';
import { GET as sendCheck } from './[id]/send-check/route';
import { POST } from './route';

// 附件一給畫面的介面（#1318）。接縫是 route：GET /api/contracts/[id]/condition-annex、GET .../condition-annex/master-lease、
// 存草稿的 PUT /api/contracts/[id]、送簽前檢查 GET .../send-check。連線是 PGlite 的 app_rw，RLS 生效。
// 新草稿仍綁轉租範本 v3（新畫面完成前），v4 的合約由測試直接把範本版本改成 4。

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
    await db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner-ca@example.com', '王大明') ON CONFLICT DO NOTHING`, [OWNER_PARTY]);
  });
  actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });
const post = (body: Record<string, unknown>) => POST(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify(body) }));
const put = (id: string, fields: Record<string, unknown>) => putContract(req('PUT', { fields }), ctx(id));

/** 用 app_owner 改業者的合約欄位（測試要造出 v4 的轉租合約）。 */
const setTemplateVersion = (id: string, version: number) =>
  kit.asOwner(async (db) => {
    await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
    try {
      await db.query(`UPDATE org.contracts SET fields = jsonb_set(fields, '{templateVersion}', to_jsonb($2::int)) WHERE id = $1`, [id, version]);
    } finally {
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    }
  });

const stored = async (id: string) =>
  (await withTx({ kind: 'org', orgId: kit.orgA, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<{ fields: Record<string, unknown> }>('SELECT fields FROM org.contracts WHERE id = $1', [id])).rows))[0].fields;

const MASTER_ANNEX = {
  version: 1,
  filledOn: '2026-12-01',
  choices: { unregistered: 'no', leak: 'yes', leakHandling: 'repair', water: 'no', waterRepair: 'lessor' },
  values: { buildingType: '公寓', leakPlace: '浴室天花板' },
};

/** 包租合約填了附件一並生效，業者建好轉租草稿並把它改成範本 v4。 */
async function scenario(options: { masterAnnex?: boolean } = {}): Promise<{ masterId: string; subleaseId: string }> {
  const g = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: OWNER_PARTY });
  const created = await post({ property_id: g.propertyId, case_kind: 'master_lease', request_id: g.requestId });
  expect(created.status).toBe(201);
  const master = (await json(created)).data;
  if (options.masterAnnex !== false) expect((await put(master.id, { conditionAnnex: MASTER_ANNEX })).status).toBe(200);
  // 包租合約沒有附件一的內容（例如欄位是舊資料）：送簽前拿掉。送簽之後的合約內容不能改寫
  else
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      await db.query(`UPDATE org.contracts SET fields = fields - 'conditionAnnex' WHERE id = $1`, [master.id]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
  await activateCase(kit, kit.orgA, master.case_id, { startDate: '2027-01-01', endDate: '2029-12-31' });
  const sub = await post({ property_id: g.propertyId, case_kind: 'sublease' });
  expect(sub.status).toBe(201);
  const subleaseId = (await json(sub)).data.id as string;
  await setTemplateVersion(subleaseId, 4);
  return { masterId: master.id, subleaseId };
}

describe('GET /api/contracts/[id]/condition-annex', () => {
  it('轉租 v4：轉租公告的 12 項定義、預設內容、三方簽章與缺漏清單（每一項有代碼與項次）', async () => {
    const { subleaseId } = await scenario();
    const res = await getConditionAnnex(req('GET'), ctx(subleaseId));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data).toMatchObject({ variant: 'sublease', version: 1, title: '附件一　租賃標的現況確認書', signers: ['包租業', '租賃住宅管理人員', '承租人'], editable: true });
    expect(data.items.map((i: { no: number }) => i.no)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(data.items[8].content).toContain('[waterRepair=lessee]承租人');
    expect(data.items[8].tokens).toContainEqual({ type: 'choice', key: 'waterRepair', value: 'lessee', label: '承租人負責維修。', single: true });
    expect(data.annex).toMatchObject({ version: 1, filledOn: '' });
    expect(data.issues[0]).toEqual({ code: 'condition_annex.filled_on', item: null, message: '現況確認書請填填表日期' });
    expect(data.issues).toContainEqual({ code: 'condition_annex.item9.water', item: 9, message: '現況確認書第 9 項請選供水及排水是否正常' });
  });

  it('包租 v4 以上：包租的 12 項與簽章人', async () => {
    const { masterId } = await scenario();
    const data = (await json(await getConditionAnnex(req('GET'), ctx(masterId)))).data;
    expect(data).toMatchObject({ variant: 'master_lease', signers: ['出租人', '包租業', '租賃住宅管理人員'] });
    expect(data.annex.choices).toMatchObject({ leak: 'yes' });
  });

  it('第 4 項備註：轉租 v5 是公告原文「住宅所有權人」，v4 保留原本的文字；兩版的 variant 都是 sublease（#1319）', async () => {
    const { subleaseId } = await scenario();
    const remarkOf = async () => {
      const data = (await json(await getConditionAnnex(req('GET'), ctx(subleaseId)))).data;
      expect(data.variant).toBe('sublease');
      return data.items[3].remark as string;
    };
    expect(await remarkOf()).toContain('住宅場所管理權人');
    await setTemplateVersion(subleaseId, 5);
    expect(await remarkOf()).toContain('住宅所有權人');
    expect((await getMasterLeaseAnnex(req('GET'), ctx(subleaseId))).status).toBe(200);
  });

  it('另一個組織的身分：附件一與包租帶入都是 404，和不存在的合約同一個回應（#1319）', async () => {
    const { masterId, subleaseId } = await scenario();
    actAsContext({ kind: 'org', orgId: kit.orgB, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });
    for (const get of [getConditionAnnex, getMasterLeaseAnnex]) {
      const missing = await json(await get(req('GET'), ctx(newUlid())));
      for (const id of [subleaseId, masterId]) {
        const res = await get(req('GET'), ctx(id));
        expect(res.status).toBe(404);
        expect(await json(res)).toEqual(missing);
      }
    }
  });

  it('轉租 v3 沒有附件一：404 no_condition_annex；不存在的合約：404 合約不存在', async () => {
    const { subleaseId } = await scenario();
    await setTemplateVersion(subleaseId, 3);
    const res = await getConditionAnnex(req('GET'), ctx(subleaseId));
    expect(res.status).toBe(404);
    expect(await json(res)).toEqual({ error: '這份合約沒有附件一', code: 'no_condition_annex' });
    expect((await getConditionAnnex(req('GET'), ctx(newUlid()))).status).toBe(404);
  });
});

describe('存附件一與送簽前還差', () => {
  it('PUT 存新形狀：200 並寫進合約；形狀不對：400 與說明，內容不變', async () => {
    const { subleaseId } = await scenario();
    expect((await put(subleaseId, { conditionAnnex: FILLED_SUBLEASE_CONDITION_ANNEX })).status).toBe(200);
    expect((await stored(subleaseId)).conditionAnnex).toEqual(FILLED_SUBLEASE_CONDITION_ANNEX);
    const bad = await put(subleaseId, { conditionAnnex: { ...FILLED_SUBLEASE_CONDITION_ANNEX, choices: { leak: 1 } } });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toBe('附件一的選項格式不正確');
    expect((await stored(subleaseId)).conditionAnnex).toEqual(FILLED_SUBLEASE_CONDITION_ANNEX);
    expect((await json(await getConditionAnnex(req('GET'), ctx(subleaseId)))).data.issues).toEqual([]);
  });

  it('沒填完的項目在送簽前檢查列為 fields_missing，文字和附件一的缺漏清單同一句', async () => {
    const { subleaseId } = await scenario();
    const issues = (await json(await getConditionAnnex(req('GET'), ctx(subleaseId)))).data.issues as { message: string }[];
    const reasons = (await json(await sendCheck(new NextRequest('http://localhost/api/x?method=online'), ctx(subleaseId)))).data.reasons as { code: string; field?: string }[];
    const fields = reasons.filter((r) => r.code === 'fields_missing').map((r) => r.field);
    for (const issue of issues) expect(fields).toContain(issue.message);
    expect(fields.some((f) => f?.startsWith('現況確認附件'))).toBe(false);
  });
});

describe('GET /api/contracts/[id]/condition-annex/master-lease', () => {
  it('帶入包租合約已填的屋況，不帶誰修繕、誰維修，填表日期留空；不寫入轉租合約', async () => {
    const { masterId, subleaseId } = await scenario();
    const before = await stored(subleaseId);
    const res = await getMasterLeaseAnnex(req('GET'), ctx(subleaseId));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data.masterContractId).toBe(masterId);
    expect(data.annex.filledOn).toBe('');
    expect(data.annex.choices).toMatchObject({ unregistered: 'no', leak: 'yes', water: 'no' });
    expect(data.annex.choices.leakHandling).toBeUndefined();
    expect(data.annex.choices.waterRepair).toBeUndefined();
    expect(data.annex.values).toMatchObject({ buildingType: '公寓', leakPlace: '浴室天花板' });
    expect(await stored(subleaseId)).toEqual(before);
  });

  it('包租合約沒填過附件一：200，annex 是 null', async () => {
    const { subleaseId } = await scenario({ masterAnnex: false });
    expect((await json(await getMasterLeaseAnnex(req('GET'), ctx(subleaseId)))).data).toEqual({ annex: null, masterContractId: null });
  });

  it('不是轉租 v4（包租合約、轉租 v3）：404 no_condition_annex', async () => {
    const { masterId, subleaseId } = await scenario();
    expect((await json(await getMasterLeaseAnnex(req('GET'), ctx(masterId)))).code).toBe('no_condition_annex');
    await setTemplateVersion(subleaseId, 3);
    const res = await getMasterLeaseAnnex(req('GET'), ctx(subleaseId));
    expect(res.status).toBe(404);
    expect((await json(res)).code).toBe('no_condition_annex');
  });
});
