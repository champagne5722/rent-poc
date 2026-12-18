import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { twoHalves } from '@/lib/ownership/outcome-cases';
import { withTx } from '@/lib/pg/database';
import { actAsContext, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getOne } from './[id]/route';
import { GET as getSublets, POST as postSublet } from './[id]/sublet-units/route';
import { GET as getProperties } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-210 後半資料段二：物件 API 回 source，業者建的分租單位跟著申請失效，兩份來源列合併成一筆。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。申請用 grantPropertyToPractice 備（業者沒有任何節點）。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const list = (group = false) => getProperties(new NextRequest(`http://localhost/api/properties${group ? '?group=object' : ''}`));

function actAs(orgId: string, orgKind: 'owner' | 'practice'): void {
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: orgKind === 'practice', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 'test' });
}
const asPractice = (orgId = kit.orgA) => actAs(orgId, 'practice');
const asOwner = (orgId = kit.orgB) => actAs(orgId, 'owner');

const endRequest = (requestId: string) =>
  kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET status = 'ended', closed_at = now(), closed_by = 'owner' WHERE id = $1`, [requestId]));

const rows = <T>(orgId: string, sql: string, params: unknown[] = []) =>
  withTx({ kind: 'org', orgId, partyId: TEST_PARTY_ID }, async (tx) => (await tx.query<T>(sql, params)).rows);

beforeEach(async () => {
  await kit.reset();
  await seedPracticeOrg(kit, { orgId: kit.orgA });
});

describe('物件 API 的 source', () => {
  it('業者的列是 { request_id, kind }，屋主與自己登錄的列是 null；回應不含屋主的組織 ID 與名稱', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', name: '屋主的自訂名稱' });
    asPractice();
    const practiceList = await json(await list());
    expect(practiceList.data).toHaveLength(1);
    expect(practiceList.data[0].source).toEqual({ request_id: granted.requestId, kind: 'master_lease' });
    expect(Object.keys(practiceList.data[0].source).sort()).toEqual(['kind', 'request_id']);
    const detail = await json(await getOne(new NextRequest('http://localhost/x'), ctx(granted.propertyId)));
    expect(detail.data.source).toEqual({ request_id: granted.requestId, kind: 'master_lease' });
    const text = JSON.stringify([practiceList, detail]);
    for (const secret of [kit.orgB, '屋主的自訂名稱', granted.ownerPropertyId]) expect(text).not.toContain(secret);

    asOwner();
    const ownerList = await json(await list());
    expect(ownerList.data).toHaveLength(1);
    expect(ownerList.data[0].source).toBeNull();
    // 分組列表：組與組內的單位都帶 source
    asPractice();
    const groups = await json(await list(true));
    expect(groups.data[0].source).toEqual({ request_id: granted.requestId, kind: 'master_lease' });
    expect(groups.data[0].units[0].source).toEqual({ request_id: granted.requestId, kind: 'master_lease' });
  });

  it('委託管理申請的列，kind 是 management', async () => {
    await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management' });
    asPractice();
    expect((await json(await list())).data[0].source.kind).toBe('management');
  });
});

describe('兩位共有人各送一份申請給同一家業者：列表與選單合併成一筆', () => {
  async function twoCoOwners() {
    const orgC = newUlid();
    await kit.asOwner((db) => db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '弟弟')`, [orgC]));
    const key = nextAnchorKey();
    const first = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'management', roster: twoHalves(1), anchorKey: key });
    const second = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, ownerOrgId: orgC, kind: 'management', roster: twoHalves(2), anchorKey: key });
    return { first, second };
  }

  it('業者有兩列來源列，列表與分組列表都只有一筆，取較早建立的那一列當代表', async () => {
    const { first, second } = await twoCoOwners();
    expect(await rows(kit.orgA, 'SELECT id FROM org.properties')).toHaveLength(2);
    asPractice();
    const flat = (await json(await list())).data as Array<{ id: string; source: { request_id: string } }>;
    expect(flat).toHaveLength(1);
    expect(flat[0].id).toBe(first.propertyId);
    expect(flat[0].source.request_id).toBe(first.requestId);
    const groups = (await json(await list(true))).data as Array<{ id: string; units: unknown[] }>;
    expect(groups).toHaveLength(1);
    expect(groups[0].units).toHaveLength(1);
    expect(second.propertyId).not.toBe(first.propertyId);
  });

  it('其中一份申請無效：另一份仍讓業者讀得到物件，代表換成另一列', async () => {
    const { first, second } = await twoCoOwners();
    await endRequest(first.requestId);
    asPractice();
    const flat = (await json(await list())).data as Array<{ id: string; source: { request_id: string } }>;
    expect(flat).toHaveLength(1);
    expect(flat[0].id).toBe(second.propertyId);
    expect(flat[0].source.request_id).toBe(second.requestId);
    expect((await getOne(new NextRequest('http://localhost/x'), ctx(second.propertyId))).status).toBe(200);
    // 無效的那一份：與物件不存在逐位元相同
    const missing = await snap(await getOne(new NextRequest('http://localhost/x'), ctx(newUlid())));
    expect(await snap(await getOne(new NextRequest('http://localhost/x'), ctx(first.propertyId)))).toEqual(missing);
    // 兩份都無效：列表是空的
    await endRequest(second.requestId);
    asPractice();
    expect((await json(await list())).data).toEqual([]);
    expect((await json(await list(true))).data).toEqual([]);
  });
});

describe('業者建的分租單位跟著申請失效', () => {
  it('申請有效：建分租單位成功，列有來源，同一產權的單位列出整戶與分租單位，屋主的讀取不變', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease' });
    asOwner();
    const ownerBefore = JSON.stringify([(await json(await list())).data, (await json(await getSublets(new NextRequest('http://localhost/x'), ctx(granted.ownerPropertyId)))).data]);

    asPractice();
    const created = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '301', confirmed: true }) }), ctx(granted.propertyId));
    expect(created.status).toBe(201);
    const subletId = (await json(created)).data.id as string;

    asPractice();
    const flat = (await json(await list())).data as Array<{ id: string; source: { request_id: string; kind: string } | null; unit: { suffix: string } }>;
    expect(flat.map((p) => p.unit.suffix).sort()).toEqual(['0000', '0001']);
    expect(flat.every((p) => p.source?.request_id === granted.requestId && p.source.kind === 'master_lease')).toBe(true);
    const siblings = (await json(await getSublets(new NextRequest('http://localhost/x'), ctx(granted.propertyId)))).data as Array<{ property_id: string; suffix: string }>;
    expect(siblings.map((s) => s.suffix)).toEqual(['0000', '0001']);
    expect(siblings.map((s) => s.property_id)).toEqual([granted.propertyId, subletId]);

    // 屋主看不到業者建的分租單位，讀取回應不因業者做了什麼而改變
    asOwner();
    const ownerAfter = JSON.stringify([(await json(await list())).data, (await json(await getSublets(new NextRequest('http://localhost/x'), ctx(granted.ownerPropertyId)))).data]);
    expect(ownerAfter).toBe(ownerBefore);
  });

  it.each(['結束', '失效'] as const)('申請%s：分租單位列、錨點、同一產權的單位與建案都讀不到，與物件不存在逐位元相同', async (how) => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease' });
    asPractice();
    const created = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '301', confirmed: true }) }), ctx(granted.propertyId));
    const subletId = (await json(created)).data.id as string;
    const [{ rental_unit_id: subletUnit }] = await rows<{ rental_unit_id: string }>(kit.orgA, 'SELECT rental_unit_id FROM org.properties WHERE id = $1', [subletId]);

    if (how === '結束') await endRequest(granted.requestId);
    else await kit.asOwner((db) => db.query(`UPDATE registry.mandate_requests SET accepted_at = accepted_at - interval '31 days' WHERE id = $1`, [granted.requestId]));

    asPractice();
    const missing = await snap(await getOne(new NextRequest('http://localhost/x'), ctx(newUlid())));
    expect(await snap(await getOne(new NextRequest('http://localhost/x'), ctx(subletId)))).toEqual(missing);
    expect(await snap(await getOne(new NextRequest('http://localhost/x'), ctx(granted.propertyId)))).toEqual(missing);
    expect(await snap(await getSublets(new NextRequest('http://localhost/x'), ctx(subletId)))).toEqual(await snap(await getSublets(new NextRequest('http://localhost/x'), ctx(newUlid()))));
    expect((await json(await list())).data).toEqual([]);
    expect((await json(await list(true))).data).toEqual([]);
    // 資料層：錨點、單位、分組、同一產權的單位、核對狀態都是空，與不存在的單位逐位元相同
    const read = (unitId: string) =>
      rows(kit.orgA, `SELECT
          (SELECT coalesce(json_agg(a), '[]'::json) FROM registry.get_anchors_for_units(ARRAY[$1]::text[]) a) AS anchors,
          (SELECT coalesce(json_agg(d), '[]'::json) FROM registry.get_unit_details(ARRAY[$1]::text[]) d) AS details,
          (SELECT coalesce(json_agg(g), '[]'::json) FROM registry.get_unit_groups(ARRAY[$1]::text[]) g) AS groups,
          (SELECT coalesce(json_agg(s), '[]'::json) FROM registry.get_sibling_units($1) s) AS siblings,
          (SELECT coalesce(json_agg(v), '[]'::json) FROM registry.accepted_unit_verification($1) v) AS verification`, [unitId]);
    expect(JSON.stringify(await read(subletUnit))).toBe(JSON.stringify(await read(newUlid())));
    expect(JSON.stringify(await read(subletUnit))).toContain('[]');
  });

  it('屋主自己的分租單位不受業者的申請影響：結束申請後仍然讀得到', async () => {
    const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease' });
    asOwner();
    const created = await postSublet(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ label: '201', confirmed: true }) }), ctx(granted.ownerPropertyId));
    expect(created.status).toBe(201);
    const subletId = (await json(created)).data.id as string;
    await endRequest(granted.requestId);
    asOwner();
    expect((await getOne(new NextRequest('http://localhost/x'), ctx(subletId))).status).toBe(200);
  });
});
