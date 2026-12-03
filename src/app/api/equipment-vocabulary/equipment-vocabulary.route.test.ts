import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, actAsContext, actAsError, nextAnchorKey, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { EQUIPMENT_OPTIONS } from '@/lib/types';
import { PUT as updateProperty } from '../properties/[id]/route';
import { POST as createProperty } from '../properties/route';
import { POST as addCategoryRoute } from './categories/route';
import { POST as disableCategoryRoute } from './categories/[id]/disable/route';
import { POST as disableItemRoute } from './[id]/disable/route';
import { GET, POST } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-81：設備詞彙庫 route 的 response body。每個組織各有一份，平台預設在前、自訂在後。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

type Item = {
  id: string;
  name: string;
  is_custom: boolean;
  created_at: string;
  category_id: string;
  category_name: string;
  category_nature: string;
  is_disabled: boolean;
};
type Category = { id: string; name: string; nature: string; is_custom: boolean; is_disabled: boolean; created_at: string };
type Body = { data?: Item | Item[] | Category | { id: string }; categories?: Category[]; error?: string };
const json = (res: Response) => res.json() as Promise<Body>;
const get = (query = '') => GET(new NextRequest(`http://localhost/api/equipment-vocabulary${query}`));
const list = async (query = '') => (await json(await get(query))).data as Item[];
const categories = async (query = '') => (await json(await get(query))).categories as Category[];
const categoryId = async (name: string) => (await categories('?include_disabled=true')).find((c) => c.name === name)!.id;
const add = async (name: unknown, category: string | undefined = undefined) =>
  POST(
    new NextRequest('http://localhost/api/equipment-vocabulary', {
      method: 'POST',
      body: JSON.stringify({ name, category_id: category ?? (await categoryId('其他')) }),
    }),
  );
const addCategoryReq = (body: unknown) =>
  addCategoryRoute(new NextRequest('http://localhost/api/equipment-vocabulary/categories', { method: 'POST', body: JSON.stringify(body) }));
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const disableCategoryReq = (id: string) =>
  disableCategoryRoute(new NextRequest(`http://localhost/api/equipment-vocabulary/categories/${id}/disable`, { method: 'POST' }), idCtx(id));
const disableItemReq = (id: string) =>
  disableItemRoute(new NextRequest(`http://localhost/api/equipment-vocabulary/${id}/disable`, { method: 'POST' }), idCtx(id));
const actAsRole = (orgId: string, role: 'admin' | 'staff' | 'viewer') =>
  actAsContext({ kind: 'org', orgId, orgKind: 'owner', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
const names = (items: Item[]) => items.map((i) => i.name);

describe('GET /api/equipment-vocabulary', () => {
  it('第一次使用就有平台預設項目，順序同 EQUIPMENT_OPTIONS，都不是自訂', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const items = (await json(res)).data as Item[];
    expect(names(items)).toEqual([...EQUIPMENT_OPTIONS]);
    expect(items.every((i) => !i.is_custom && isUlid(i.id))).toBe(true);
    expect(items[0]).toEqual({
      id: items[0].id,
      name: '冷氣',
      is_custom: false,
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      category_id: expect.any(String),
      category_name: '家電',
      category_nature: 'physical',
      is_disabled: false,
    });
  });

  it('同時回六個預設類別，性質正確', async () => {
    const cats = await categories();
    expect(cats.map((c) => [c.name, c.nature])).toEqual([
      ['家電', 'physical'],
      ['家具', 'physical'],
      ['車輛', 'physical'],
      ['藝術品與收藏', 'physical'],
      ['其他', 'physical'],
      ['服務', 'service'],
    ]);
  });

  it('重複讀取不會重複補預設項目', async () => {
    await get();
    await get();
    expect(await list()).toHaveLength(EQUIPMENT_OPTIONS.length);
    expect(await categories()).toHaveLength(6);
  });

  it('沒有登入回 401', async () => {
    actAsError(new Unauthenticated());
    const res = await get();
    expect(res.status).toBe(401);
    expect(await json(res)).toEqual({ error: '尚未登入或沒有存取權' });
  });
});

describe('POST /api/equipment-vocabulary', () => {
  it('新增自訂項目回 201 與完整項目，之後排在清單最後', async () => {
    const res = await add('掃地機器人');
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toEqual({
      id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
      name: '掃地機器人',
      is_custom: true,
      created_at: expect.any(String),
      category_id: await categoryId('其他'),
      category_name: '其他',
      category_nature: 'physical',
      is_disabled: false,
    });
    expect(names(await list()).at(-1)).toBe('掃地機器人');
  });

  it('沒選類別回 400，不新增；別的組織的類別與不存在的類別都回 404；停用的類別回 409', async () => {
    const noCategory = await POST(new NextRequest('http://localhost/api/equipment-vocabulary', { method: 'POST', body: JSON.stringify({ name: '掃地機器人' }) }));
    expect(noCategory.status).toBe(400);
    expect(await json(noCategory)).toEqual({ error: '請選擇類別' });
    expect(names(await list())).toEqual([...EQUIPMENT_OPTIONS]);
    actAs(kit.orgB);
    const otherOrgCar = await categoryId('車輛');
    actAs(kit.orgA);
    expect((await add('轎車', otherOrgCar)).status).toBe(404);
    expect((await add('轎車', 'not-a-ulid')).status).toBe(404);
    const car = await categoryId('車輛');
    expect((await disableCategoryReq(car)).status).toBe(200);
    expect((await add('轎車', car)).status).toBe(409);
  });

  it('可以放在自己新增的類別底下', async () => {
    const created = await json(await addCategoryReq({ name: '珠寶', nature: 'physical' }));
    const jewelry = created.data as Category;
    const res = await add('戒指', jewelry.id);
    expect(res.status).toBe(201);
    expect(((await json(res)).data as Item).category_name).toBe('珠寶');
  });

  it('平台預設在前、自訂在後，自訂依新增順序', async () => {
    for (const n of ['烘衣機', '掃地機器人', '空氣清淨機']) await add(n);
    const items = await list();
    expect(names(items)).toEqual([...EQUIPMENT_OPTIONS, '烘衣機', '掃地機器人', '空氣清淨機']);
    expect(items.slice(0, EQUIPMENT_OPTIONS.length).every((i) => !i.is_custom)).toBe(true);
    expect(items.slice(EQUIPMENT_OPTIONS.length).every((i) => i.is_custom)).toBe(true);
  });

  it('第一個動作就是新增時，預設項目仍然在前，且與預設同名算重複', async () => {
    const res = await add('冷氣');
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: '「冷氣」已在設備詞彙庫中' });
    expect(names(await list())).toEqual([...EQUIPMENT_OPTIONS]);
  });

  it('名稱重複回 409，不新增第二筆', async () => {
    await add('掃地機器人');
    const res = await add('掃地機器人');
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: '「掃地機器人」已在設備詞彙庫中' });
    expect((await list()).filter((i) => i.name === '掃地機器人')).toHaveLength(1);
  });

  it('名稱前後空白會被修掉', async () => {
    expect(((await json(await add('  烘衣機  '))).data as Item).name).toBe('烘衣機');
  });

  it.each([['空字串', ''], ['全空白', '   '], ['不是文字', 5], ['沒給', undefined]])('%s回 400', async (_label, name) => {
    const res = await add(name);
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: '請輸入設備名稱' });
  });

  it('物件表單就地新增的設備（存物件時補進詞彙庫）同樣排在預設之後', async () => {
    // 登錄是申請，不能帶設備（MIL-222）：先讓物件成立，再用修改加設備
    const created = await createProperty(
      new NextRequest('http://localhost/api/properties', { method: 'POST', body: JSON.stringify({ name: 'n', address: 'a', equipment: [], anchor: { key: nextAnchorKey() } }) }),
    );
    const id = ((await created.json()) as { data: { id: string } }).data.id;
    await verifyProperty(kit, id);
    const saved = await updateProperty(
      new NextRequest('http://localhost/api/properties/x', {
        method: 'PUT',
        body: JSON.stringify({ name: 'n', address: 'a', equipment: [{ name: '按摩浴缸', quantity: 1 }, { name: '冷氣', quantity: 1 }] }),
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(saved.status).toBe(200);
    const items = await list();
    expect(names(items)).toEqual([...EQUIPMENT_OPTIONS, '按摩浴缸']);
    expect(items.find((i) => i.name === '冷氣')?.is_custom).toBe(false);
  });
});

describe('組織隔離', () => {
  it('兩個組織能有同名的自訂項目', async () => {
    expect((await add('掃地機器人')).status).toBe(201);
    actAs(kit.orgB);
    expect((await add('掃地機器人')).status).toBe(201);
  });

  it('B 組織看不到 A 組織的自訂項目，自己也有一份完整的平台預設', async () => {
    await add('掃地機器人');
    actAs(kit.orgB);
    expect(names(await list())).toEqual([...EQUIPMENT_OPTIONS]);
  });

  it('撞名的回應不透露別的組織：B 加 A 已有的名稱，得到的是一般的新增成功', async () => {
    await add('A 專屬項目');
    actAs(kit.orgB);
    const res = await add('A 專屬項目');
    expect(res.status).toBe(201);
    actAs(kit.orgA);
    expect((await list()).filter((i) => i.name === 'A 專屬項目')).toHaveLength(1);
  });
});

describe('POST /api/equipment-vocabulary/categories', () => {
  it('新增自訂類別回 201，必須選性質，之後列在預設類別之後', async () => {
    const res = await addCategoryReq({ name: ' 珠寶 ', nature: 'physical' });
    expect(res.status).toBe(201);
    expect((await json(res)).data).toEqual({
      id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/),
      name: '珠寶',
      nature: 'physical',
      is_custom: true,
      is_disabled: false,
      created_at: expect.any(String),
    });
    expect((await categories()).at(-1)?.name).toBe('珠寶');
  });

  it.each([
    ['沒有性質', { name: '酒' }],
    ['性質不是實體或服務', { name: '酒', nature: 'other' }],
    ['沒有名稱', { nature: 'physical' }],
    ['名稱全空白', { name: '  ', nature: 'physical' }],
  ])('%s回 400', async (_label, body) => {
    expect((await addCategoryReq(body)).status).toBe(400);
  });

  it('與既有類別同名回 409，含平台預設同名', async () => {
    expect((await addCategoryReq({ name: '家電', nature: 'physical' })).status).toBe(409);
    expect((await addCategoryReq({ name: '珠寶', nature: 'physical' })).status).toBe(201);
    expect((await addCategoryReq({ name: '珠寶', nature: 'service' })).status).toBe(409);
    expect(await categories()).toHaveLength(7);
  });
});

describe('停用', () => {
  it('停用類別：新登記的選項不出現類別與它底下的種類，include_disabled 看得到，種類自己的停用欄位沒改', async () => {
    const home = await categoryId('家電');
    expect((await disableCategoryReq(home)).status).toBe(200);
    expect((await categories()).map((c) => c.name)).not.toContain('家電');
    expect(names(await list())).toEqual(['床', '衣櫃', '書桌', '網路', '第四台']);
    const all = await list('?include_disabled=true');
    expect(all).toHaveLength(EQUIPMENT_OPTIONS.length);
    expect(all.find((i) => i.name === '冷氣')).toMatchObject({ is_disabled: false, category_name: '家電' });
    expect((await categories('?include_disabled=true')).find((c) => c.id === home)?.is_disabled).toBe(true);
  });

  it('停用種類：新登記的選項不出現，重複停用仍回 200', async () => {
    const fridge = (await list()).find((i) => i.name === '冰箱')!;
    expect((await disableItemReq(fridge.id)).status).toBe(200);
    expect((await disableItemReq(fridge.id)).status).toBe(200);
    expect(names(await list())).not.toContain('冰箱');
    expect((await list('?include_disabled=true')).find((i) => i.id === fridge.id)?.is_disabled).toBe(true);
  });

  it('格式錯誤、不存在與別的組織的 ID，回應完全相同', async () => {
    actAs(kit.orgB);
    const otherCategory = await categoryId('家電');
    const otherItem = (await list())[0].id;
    actAs(kit.orgA);
    const responses = await Promise.all(
      ['not-a-ulid', '01JBKQ0000000000000000000A', otherCategory].map(async (id) => {
        const res = await disableCategoryReq(id);
        return [res.status, await res.text()];
      }),
    );
    expect(new Set(responses.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(responses[0][0]).toBe(404);
    const itemResponses = await Promise.all(
      ['not-a-ulid', '01JBKQ0000000000000000000A', otherItem].map(async (id) => {
        const res = await disableItemReq(id);
        return [res.status, await res.text()];
      }),
    );
    expect(new Set(itemResponses.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(itemResponses[0][0]).toBe(404);
    // B 的資料沒被動到
    actAs(kit.orgB);
    expect(await list()).toHaveLength(EQUIPMENT_OPTIONS.length);
  });
});

describe('角色', () => {
  it('業務人員：新增種類通過，新增類別與停用被擋下', async () => {
    const car = await categoryId('車輛');
    const fridge = (await list())[2];
    actAsRole(kit.orgA, 'staff');
    expect((await add('轎車', car)).status).toBe(201);
    expect((await addCategoryReq({ name: '珠寶', nature: 'physical' })).status).toBe(403);
    expect((await disableCategoryReq(car)).status).toBe(403);
    expect((await disableItemReq(fridge.id)).status).toBe(403);
    expect((await get()).status).toBe(200);
    actAs(kit.orgA);
    expect(await categories()).toHaveLength(6);
    expect((await list()).find((i) => i.id === fridge.id)?.is_disabled).toBe(false);
  });

  it('唯讀成員：能讀，全部寫入被擋下', async () => {
    const car = await categoryId('車輛');
    const fridge = (await list())[2];
    actAsRole(kit.orgA, 'viewer');
    expect((await get()).status).toBe(200);
    expect((await add('轎車', car)).status).toBe(403);
    expect((await addCategoryReq({ name: '珠寶', nature: 'physical' })).status).toBe(403);
    expect((await disableCategoryReq(car)).status).toBe(403);
    expect((await disableItemReq(fridge.id)).status).toBe(403);
  });
});

describe('類別的組織隔離', () => {
  it('B 組織看不到 A 組織的自訂類別，能有同名的類別', async () => {
    await addCategoryReq({ name: '珠寶', nature: 'physical' });
    actAs(kit.orgB);
    expect((await categories()).map((c) => c.name)).not.toContain('珠寶');
    expect((await addCategoryReq({ name: '珠寶', nature: 'service' })).status).toBe(201);
  });
});
