import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateCase, grantPropertyToPractice, seedPracticeOrg } from '@/lib/case-store/entry-test-kit';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postContract } from '../contracts/route';
import { POST as createForProperty } from './[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as unlist } from '../listings/[id]/unlist/route';
import { GET as getOwnListing, PUT as putListing } from '../listings/[id]/route';
import { GET as listHosted } from './[id]/hosted-listings/route';
import { GET as getHosted } from './[id]/hosted-listings/[listingId]/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #1024：屋主在不動產詳情讀業者在自己物件上的刊登（唯讀）。列表與詳情都經 registry.owner_visible_listings。
// 甲組織（kit.orgA）是業者，乙組織（kit.orgB）是屋主。資料走真實的建案件、發布路由。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string, listingId?: string) => ({ params: Promise.resolve({ id, listingId: listingId ?? '' }) });
const body = (payload: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(payload) });
const get = () => new NextRequest('http://localhost/x');
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });

const asPractice = () => actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: true, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'admin', requestId: 't' });

async function publishedByPractice() {
  await seedPracticeOrg(kit, { orgId: kit.orgA, licenses: {} });
  const owner = newUlid();
  await kit.asOwner((db) => db.query(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, 'owner@example.com', '林屋主')`, [owner]));
  const granted = await grantPropertyToPractice(kit, { practiceOrgId: kit.orgA, kind: 'master_lease', submittedByPartyId: owner, address: '台北市大安區某路 1 號' });
  asPractice();
  const created = await postContract(body({ property_id: granted.propertyId, case_kind: 'master_lease', request_id: granted.requestId }));
  expect(created.status).toBe(201);
  const caseId = (await json(created)).data.case_id as string;
  await activateCase(kit, kit.orgA, caseId, { startDate: '2026-01-01', endDate: '2029-12-31' });
  const made = await createForProperty(
    body({ title: '大安區近捷運套房', description: '採光好', rent: 18000, deposit: 36000, management_fee: 500, available_from: '2027-01-01', marked_lat: 25.0337, marked_lng: 121.5434 }),
    ctx(granted.propertyId),
  );
  expect(made.status).toBe(201);
  const listingId = (await json(made)).data.id as string;
  expect((await publish(new NextRequest('http://localhost/x', { method: 'POST' }), ctx(listingId))).status).toBe(200);
  return { granted, listingId, caseId };
}

describe('屋主讀業者的刊登（列表）', () => {
  it('屋主在自己的物件讀得到業者的刊登，只有公開欄位，沒有案件、申請與組織編號', async () => {
    const { granted, listingId, caseId } = await publishedByPractice();
    actAs(kit.orgB);
    const res = await listHosted(get(), ctx(granted.ownerPropertyId));
    expect(res.status).toBe(200);
    const data = (await json(res)).data;
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ id: listingId, status: 'published', title: '大安區近捷運套房', rent: 18000, listerLabel: '測試管理公司', sourceCaseKind: 'master_lease' });
    const text = JSON.stringify(data);
    for (const hidden of [caseId, granted.requestId, kit.orgA, granted.propertyId]) expect(text).not.toContain(hidden);
  });

  it('業者下架後仍讀得到，狀態是已下架', async () => {
    const { granted, listingId } = await publishedByPractice();
    asPractice();
    expect((await unlist(new NextRequest('http://localhost/x', { method: 'POST' }), ctx(listingId))).status).toBe(200);
    actAs(kit.orgB);
    const data = (await json(await listHosted(get(), ctx(granted.ownerPropertyId)))).data;
    expect(data).toMatchObject([{ id: listingId, status: 'unlisted' }]);
  });

  it('別的組織拿屋主的物件編號：物件找不到，回應與不存在的物件逐位元相同', async () => {
    const { granted } = await publishedByPractice();
    actAs(kit.orgA); // 業者的組織拿屋主的物件編號：不是它的物件
    const other = await listHosted(get(), ctx(granted.ownerPropertyId));
    const missing = await listHosted(get(), ctx(newUlid()));
    expect(await snap(other)).toEqual(await snap(missing));
  });

  it('格式錯誤的編號：找不到', async () => {
    actAs(kit.orgB);
    expect((await listHosted(get(), ctx('abc'))).status).toBe(404);
  });
});

describe('屋主讀業者的刊登（詳情）', () => {
  it('屋主讀得到這筆刊登的完整公開內容，與列表同一份', async () => {
    const { granted, listingId } = await publishedByPractice();
    actAs(kit.orgB);
    const list = (await json(await listHosted(get(), ctx(granted.ownerPropertyId)))).data;
    const res = await getHosted(get(), ctx(granted.ownerPropertyId, listingId));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual(list[0]);
  });

  it('屋主的物件編號搭配別的單位的刊登：回應與不存在的刊登逐位元相同', async () => {
    const { granted, listingId } = await publishedByPractice();
    // 別的單位的刊登：屋主自己另一個物件上的草稿，走自己的刊登 API 建立
    actAs(kit.orgB);
    const otherProperty = await createVerifiedProperty(kit);
    const made = await createForProperty(
      body({ title: '別的單位', description: '', rent: 10000, deposit: 20000, management_fee: 0, available_from: '2027-01-01', marked_lat: 25.0337, marked_lng: 121.5434 }),
      ctx(otherProperty),
    );
    const otherListing = (await json(made)).data.id as string;
    const other = await getHosted(get(), ctx(granted.ownerPropertyId, otherListing));
    const missing = await getHosted(get(), ctx(granted.ownerPropertyId, newUlid()));
    expect(other.status).toBe(404);
    const expected = await snap(missing);
    expect(await snap(other)).toEqual(expected);
    // 反方向：別的單位的物件編號搭配這筆業者的刊登，同樣找不到
    const crossed = await getHosted(get(), ctx(otherProperty, listingId));
    expect(await snap(crossed)).toEqual(expected);
  });

  it('第三個組織在同一個租賃單位上也有物件：列表與詳情都是空的', async () => {
    const { granted, listingId } = await publishedByPractice();
    const third = newUlid();
    const thirdProperty = newUlid();
    await kit.asOwner(async (db) => {
      await db.query(`INSERT INTO control.orgs (id, name) VALUES ($1, '第三組織')`, [third]);
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [third]);
      await db.query(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '第三組織的物件列', '台北市大安區某路 1 號')`, [thirdProperty, third, granted.unitId]);
      await db.query(`SELECT set_config('app.org_id', '', false)`);
    });
    actAs(third);
    expect((await json(await listHosted(get(), ctx(thirdProperty)))).data).toEqual([]);
    const detail = await getHosted(get(), ctx(thirdProperty, listingId));
    expect(detail.status).toBe(404);
  });

  it('屋主不能用業者的刊登路由改它：既有的刊登 API 對屋主一律找不到', async () => {
    const { listingId } = await publishedByPractice();
    actAs(kit.orgB);
    expect((await getOwnListing(get(), { params: Promise.resolve({ id: listingId }) })).status).toBe(404);
    const put = await putListing(new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ title: '改掉' }) }), { params: Promise.resolve({ id: listingId }) });
    expect(put.status).toBe(404);
    expect((await unlist(new NextRequest('http://localhost/x', { method: 'POST' }), { params: Promise.resolve({ id: listingId }) })).status).toBe(404);
  });
});
