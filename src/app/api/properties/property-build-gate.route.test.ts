import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROPERTY_NOT_ESTABLISHED_CODE, PROPERTY_NOT_ESTABLISHED_MESSAGE } from '@/lib/ownership/gate';
import { advanceOwnership, lapseOwnership, verifyProperty } from '@/lib/ownership/test-kit';
import { actAs, nextAnchorKey, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as postContract } from '../contracts/route';
import { DELETE as remove, GET as getOne, PUT } from './[id]/route';
import { GET as listSublets, POST as addSublet } from './[id]/sublet-units/route';
import { POST } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// MIL-222：物件成立之前，分租單位與設備被擋下，API 這一層。連線是 PGlite 的 app_rw，RLS 生效。
// 一條路徑一組四種狀態：申請階段被擋、成立後放行、所有權已變更被擋、別的組織仍然是 404。
// 資料庫這一層（函式與觸發器）見 src/lib/pg/property-build-gate.test.ts。
// 物件照片：專案目前沒有物件照片的寫入路徑，所以沒有對應的 route 可測。結構守門在資料庫那份測試。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/properties/x', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const BLOCKED_BODY = { error: PROPERTY_NOT_ESTABLISHED_MESSAGE, code: PROPERTY_NOT_ESTABLISHED_CODE };
const EQUIPMENT = [{ name: '冷氣', quantity: 2 }];

const form = (overrides: Record<string, unknown> = {}) => ({
  name: '大安區溫馨兩房',
  address: '台北市大安區和平東路二段 100 號 3 樓',
  equipment: [],
  ...overrides,
});

/** 登錄一份申請（還沒成立）。 */
async function register(key = nextAnchorKey()): Promise<string> {
  const res = await POST(req('POST', { ...form(), anchor: { key } }));
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
}

/** 登錄並讓物件成立。 */
async function established(key = nextAnchorKey()): Promise<string> {
  const id = await register(key);
  await verifyProperty(kit, id);
  return id;
}

const sublet = (id: string) => addSublet(req('POST', { label: '301' }), ctx(id));
const put = (id: string, overrides: Record<string, unknown> = {}) => PUT(req('PUT', form(overrides)), ctx(id));
const get = async (id: string) => (await json(await getOne(req('GET'), ctx(id)))).data;
const unitCount = async () => (await kit.asOwner(async (db) => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM registry.rental_units')).rows[0].n));

describe('新增分租單位 POST /api/properties/[id]/sublet-units', () => {
  it('申請階段：回 409 與固定的錯誤碼，什麼都沒建', async () => {
    const id = await register();
    const before = await unitCount();
    const res = await sublet(id);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual(BLOCKED_BODY);
    expect(await unitCount()).toBe(before);
    expect((await json(await listSublets(req('GET'), ctx(id)))).data).toHaveLength(1);
  });

  it('物件成立之後放行', async () => {
    const id = await established();
    const res = await sublet(id);
    expect(res.status).toBe(201);
    expect((await json(res)).data.suffix).toBe('0001');
  });

  it('核對中、核對沒通過：同樣被擋下', async () => {
    const pending = await register();
    await advanceOwnership(kit, pending, 'pending_verification');
    expect((await sublet(pending)).status).toBe(409);

    const failed = await register();
    await advanceOwnership(kit, failed, 'failed');
    const res = await sublet(failed);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual(BLOCKED_BODY);
  });

  it('所有權已變更：這一方對物件唯讀，被擋下', async () => {
    const id = await established();
    expect((await sublet(id)).status).toBe(201);
    await lapseOwnership(kit, id);
    const res = await sublet(id);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual(BLOCKED_BODY);
  });

  it('別的組織：對別人的物件、不存在的物件，回應逐位元相同，都是 404', async () => {
    const id = await established();
    actAs(kit.orgB);
    const others = await sublet(id);
    const missing = await sublet(newUlid());
    expect(others.status).toBe(404);
    expect(await others.text()).toBe(await missing.text());
  });

  it('回應不因別人的申請或物件而不同：別人先成立同一個建號，我的申請階段仍是同一份 409', async () => {
    const key = nextAnchorKey();
    const mine = await register(key);
    const before = await (await sublet(mine)).text();

    actAs(kit.orgB);
    await established(key);
    actAs(kit.orgA);
    const res = await sublet(mine);
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(before);
  });

  it('別人成立的物件不能讓我通過：我的節點不是已核對', async () => {
    const key = nextAnchorKey();
    actAs(kit.orgB);
    await established(key);
    actAs(kit.orgA);
    const mine = await register(key);
    await advanceOwnership(kit, mine, 'pending_verification');
    expect((await sublet(mine)).status).toBe(409);
  });
});

describe('設備 PUT /api/properties/[id]', () => {
  it('申請階段：新增與修改設備被擋下，物件原樣不變', async () => {
    const id = await register();
    const res = await put(id, { equipment: EQUIPMENT });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual(BLOCKED_BODY);
    expect((await get(id)).equipment).toEqual([]);
  });

  it('申請階段：修改申請的內容（設備原樣送回）不受影響', async () => {
    const id = await register();
    const res = await put(id, { name: '改名了', address: '新地址', note: '新備註' });
    expect(res.status).toBe(200);
    expect(await get(id)).toMatchObject({ name: '改名了', address: '新地址', note: '新備註', equipment: [] });
  });

  it('物件成立之後放行：新增、修改、清空設備', async () => {
    const id = await established();
    expect((await put(id, { equipment: EQUIPMENT })).status).toBe(200);
    expect((await get(id)).equipment).toEqual(EQUIPMENT);
    expect((await put(id, { equipment: [{ name: '冷氣', quantity: 3 }] })).status).toBe(200);
    expect((await put(id, { equipment: [] })).status).toBe(200);
  });

  it('所有權已變更：設備與整戶單位的名稱、地址等欄位都不能改，回應與其他被擋的路徑相同', async () => {
    const id = await established();
    expect((await put(id, { equipment: EQUIPMENT })).status).toBe(200);
    await lapseOwnership(kit, id);

    for (const change of [{ equipment: [{ name: '冷氣', quantity: 5 }] }, { name: '只改名稱' }, { address: '新地址' }, { note: '新備註' }, { default_rent: 1 }]) {
      const blocked = await put(id, { equipment: EQUIPMENT, ...change });
      expect(blocked.status, JSON.stringify(change)).toBe(409);
      expect(await json(blocked)).toEqual(BLOCKED_BODY);
    }
    expect(await get(id)).toMatchObject({ name: '大安區溫馨兩房', equipment: EQUIPMENT });
    // 內容完全相同的儲存不算修改
    expect((await put(id, { equipment: EQUIPMENT })).status).toBe(200);
  });

  it('所有權已變更：封存仍然成功（DELETE），物件列留著', async () => {
    const id = await established();
    await lapseOwnership(kit, id);
    const res = await remove(req('DELETE'), ctx(id));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ data: { id, result: 'archived' } });
    expect((await get(id)).archived_at).not.toBeNull();
  });

  it('登錄申請與被個案擋住的後來一方：整戶的名稱與地址仍能修改，只有設備被擋', async () => {
    const key = nextAnchorKey();
    actAs(kit.orgB);
    await established(key);
    actAs(kit.orgA);
    const mine = await register(key);
    await advanceOwnership(kit, mine, 'pending_verification');
    expect((await put(mine, { name: '後來一方改名', address: '新地址' })).status).toBe(200);
    expect((await put(mine, { equipment: EQUIPMENT })).status).toBe(409);
  });

  it('回應不因別人的申請或物件而不同：所有權已變更的一方，B 登錄同一個建號前後，被擋的回應逐位元相同', async () => {
    const key = nextAnchorKey();
    const id = await established(key);
    await lapseOwnership(kit, id);
    const before = await (await put(id, { name: '不能改' })).text();
    actAs(kit.orgB);
    await register(key);
    actAs(kit.orgA);
    const after = await put(id, { name: '不能改' });
    expect(after.status).toBe(409);
    expect(await after.text()).toBe(before);
  });

  it('分租單位的物件列：所有權已變更之後，任何欄位都不能改', async () => {
    const whole = await established();
    const subId = (await json(await sublet(whole))).data.id;
    expect((await put(subId, { name: '三樓一號房' })).status).toBe(200);
    await lapseOwnership(kit, whole);
    const res = await put(subId, { name: '不能改' });
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual(BLOCKED_BODY);
    expect((await get(subId)).name).toBe('三樓一號房');
  });

  it('別的組織：對別人的物件、不存在的物件，回應逐位元相同，都是 404', async () => {
    const id = await register();
    actAs(kit.orgB);
    const others = await put(id, { equipment: EQUIPMENT });
    const missing = await put(newUlid(), { equipment: EQUIPMENT });
    expect(others.status).toBe(404);
    expect(await others.text()).toBe(await missing.text());
  });
});

describe('登錄 POST /api/properties 帶設備', () => {
  it('登錄是申請，不能帶設備：回 409，沒有建物件也沒有建單位', async () => {
    const before = await unitCount();
    const res = await POST(req('POST', { ...form({ equipment: EQUIPMENT }), anchor: { key: nextAnchorKey() } }));
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual(BLOCKED_BODY);
    expect(await unitCount()).toBe(before);
  });

  it('沒有設備的登錄照常成功', async () => {
    expect((await POST(req('POST', { ...form(), anchor: { key: nextAnchorKey() } }))).status).toBe(201);
  });
});

describe('建立案件與送簽的閘改認「物件已成立」（MIL-205 的來源換成同一個判定）', () => {
  const create = (id: string) => postContract(new NextRequest('http://localhost/api/contracts', { method: 'POST', body: JSON.stringify({ property_id: id, case_kind: 'lease' }) }));

  it('申請階段與所有權已變更：建立案件被擋下，回的碼維持 property_not_verified', async () => {
    const pending = await register();
    const res = await create(pending);
    expect(res.status).toBe(409);
    expect((await json(res)).code).toBe('property_not_verified');

    const lapsedId = await established();
    await lapseOwnership(kit, lapsedId);
    expect((await create(lapsedId)).status).toBe(409);
  });

  it('物件已成立而且節點已核對：放行，與換來源之前相同', async () => {
    const id = await established();
    const res = await create(id);
    expect(res.status).toBe(201);
  });
});
