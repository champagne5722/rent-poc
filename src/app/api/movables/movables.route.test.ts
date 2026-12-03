import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getVocabulary } from '../equipment-vocabulary/route';
import { GET as getMovable, PUT as putMovable } from './[id]/route';
import { POST as postMovable } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #509：動產的 API。登記、修改、讀取單筆。連線是 PGlite 的 app_rw，RLS 生效。
// 角色矩陣：管理員與業務人員能登記與修改，唯讀成員只能讀，別的組織與承租人讀不到。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const actAsRole = (orgId: string, role: 'admin' | 'staff' | 'viewer') =>
  actAsContext({ kind: 'org', orgId, orgKind: 'owner', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, payload?: unknown) =>
  new NextRequest('http://localhost/api/movables', { method, body: payload === undefined ? undefined : JSON.stringify(payload) });

const kindId = async (name: string) => {
  const { data } = await json(await getVocabulary(new NextRequest('http://localhost/api/equipment-vocabulary')));
  return (data as { id: string; name: string }[]).find((i) => i.name === name)!.id;
};
const register = async (body: Record<string, unknown> = {}, kind = '冷氣') => postMovable(req('POST', { kind_id: await kindId(kind), ...body }));
const registered = async (body: Record<string, unknown> = {}, kind = '冷氣') => (await json(await register(body, kind))).data as { id: string };

describe('POST /api/movables（登記）', () => {
  it('只帶種類就登記成功，回 201 與完整的動產', async () => {
    const res = await register();
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({
      kind_name: '冷氣',
      category_name: '家電',
      category_nature: 'physical',
      quantity: 1,
      status: 'in_use',
      name: null,
      acquired_on: null,
    });
    expect(data.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('數量、名稱、狀況、取得日期、位置說明都能帶', async () => {
    const { data } = await json(
      await register({ name: '大金', quantity: 2, condition_note: '堪用', acquired_on: '2024-01-02', location_note: '客廳' }),
    );
    expect(data).toMatchObject({ name: '大金', quantity: 2, condition_note: '堪用', acquired_on: '2024-01-02', location_note: '客廳' });
  });

  it('沒有種類回 400，種類不存在或是別的組織的回 404', async () => {
    expect((await postMovable(req('POST', {}))).status).toBe(400);
    expect((await postMovable(req('POST', { kind_id: '   ' }))).status).toBe(400);
    expect((await postMovable(req('POST', { kind_id: newUlid() }))).status).toBe(404);
    const kindOfA = await kindId('冷氣');
    actAs(kit.orgB);
    expect((await postMovable(req('POST', { kind_id: kindOfA }))).status).toBe(404);
  });

  it('數量、長度、取得日期的規則回 400', async () => {
    for (const body of [
      { quantity: 0 },
      { quantity: 10000 },
      { quantity: 1.5 },
      { quantity: '3' },
      { name: '字'.repeat(101) },
      { condition_note: '字'.repeat(101) },
      { location_note: '字'.repeat(101) },
      { acquired_on: '2999-01-01' },
      { acquired_on: '昨天' },
      { name: 5 },
    ]) {
      expect((await register(body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('種類或所屬類別已停用時回 409', async () => {
    const kind = await kindId('冷氣');
    const { categories } = await json(await getVocabulary(new NextRequest('http://localhost/api/equipment-vocabulary')));
    const { POST: disableKind } = await import('../equipment-vocabulary/[id]/disable/route');
    const { POST: disableCategory } = await import('../equipment-vocabulary/categories/[id]/disable/route');
    const dis = (route: typeof disableKind, id: string) => route(new NextRequest('http://localhost/x', { method: 'POST' }), ctx(id));
    expect((await dis(disableKind, kind)).status).toBe(200);
    expect((await postMovable(req('POST', { kind_id: kind }))).status).toBe(409);
    const bed = await kindId('床');
    const furniture = (categories as { id: string; name: string }[]).find((c) => c.name === '家具')!.id;
    expect((await dis(disableCategory, furniture)).status).toBe(200);
    expect((await postMovable(req('POST', { kind_id: bed }))).status).toBe(409);
  });

  it('性質是服務的種類，數量存 1', async () => {
    const { data } = await json(await register({ quantity: 4 }, '網路'));
    expect(data).toMatchObject({ category_nature: 'service', quantity: 1 });
  });

  it('本文帶取代的動產或拆分來源時不讀', async () => {
    const old = await registered();
    const { data } = await json(await register({ replaces_id: old.id, split_from_id: old.id }));
    expect(data).toMatchObject({ replaces_id: null, split_from_id: null });
  });
});

describe('GET /api/movables/[id]', () => {
  it('讀得到自己組織的動產', async () => {
    const m = await registered({ name: '大金' });
    const res = await getMovable(req('GET'), ctx(m.id));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ id: m.id, name: '大金' });
  });

  it('別的組織的、不存在的、格式錯誤的 ID，回應逐位元相同', async () => {
    const m = await registered();
    actAs(kit.orgB);
    const foreign = await snap(await getMovable(req('GET'), ctx(m.id)));
    expect(foreign.status).toBe(404);
    expect(await snap(await getMovable(req('GET'), ctx(newUlid())))).toEqual(foreign);
    expect(await snap(await getMovable(req('GET'), ctx('bad-id')))).toEqual(foreign);
  });
});

describe('PUT /api/movables/[id]', () => {
  const put = (id: string, body: unknown) => putMovable(req('PUT', body), ctx(id));

  it('只改有傳的欄位', async () => {
    const m = await registered({ name: '舊', quantity: 2 });
    const res = await put(m.id, { quantity: 5, location_note: '倉庫' });
    expect(res.status).toBe(200);
    expect((await json(res)).data).toMatchObject({ name: '舊', quantity: 5, location_note: '倉庫' });
  });

  it('null 清掉選填欄位', async () => {
    const m = await registered({ name: '舊', condition_note: '好' });
    expect((await json(await put(m.id, { name: null }))).data).toMatchObject({ name: null, condition_note: '好' });
  });

  it('本文帶 kind_id 回 400，種類沒有被改', async () => {
    const m = await registered();
    const res = await put(m.id, { kind_id: await kindId('床'), name: '改' });
    expect(res.status).toBe(400);
    expect((await json(await getMovable(req('GET'), ctx(m.id)))).data).toMatchObject({ kind_name: '冷氣', name: null });
  });

  it('規則錯誤回 400，別的組織的回 404', async () => {
    const m = await registered();
    expect((await put(m.id, { quantity: 0 })).status).toBe(400);
    expect((await put(m.id, { acquired_on: '2999-01-01' })).status).toBe(400);
    actAs(kit.orgB);
    expect((await put(m.id, { name: '偷改' })).status).toBe(404);
    expect((await put('bad-id', { name: 'x' })).status).toBe(404);
  });

  it('不再使用的動產回 409', async () => {
    const m = await registered();
    // 標記不再使用的對外函式由 #512 做。這裡用資料庫身分直接改，org_id 脈絡要設，否則 RLS 讓它改到 0 列
    await kit.asOwner(async (db) => {
      await db.query(`SELECT set_config('app.org_id', $1, false)`, [kit.orgA]);
      const done = await db.query(`UPDATE org.movables SET status = 'retired', retired_reason = 'scrapped' WHERE id = $1 RETURNING id`, [m.id]);
      expect(done.rows).toHaveLength(1);
    });
    expect((await put(m.id, { name: '改' })).status).toBe(409);
  });
});

describe('角色', () => {
  it('管理員與業務人員能登記與修改', async () => {
    for (const role of ['admin', 'staff'] as const) {
      actAsRole(kit.orgA, role);
      const res = await register();
      expect(res.status, role).toBe(201);
      const { id } = (await json(res)).data;
      expect((await putMovable(req('PUT', { name: role }), ctx(id))).status, role).toBe(200);
    }
  });

  it('唯讀成員能讀，登記與修改被拒，回應與沒有權限的 403 相同', async () => {
    const m = await registered();
    actAsRole(kit.orgA, 'viewer');
    expect((await getMovable(req('GET'), ctx(m.id))).status).toBe(200);
    const kind = await kindId('冷氣');
    expect((await postMovable(req('POST', { kind_id: kind }))).status).toBe(403);
    expect((await putMovable(req('PUT', { name: '改' }), ctx(m.id))).status).toBe(403);
    actAsRole(kit.orgA, 'admin');
    expect((await json(await getMovable(req('GET'), ctx(m.id)))).data.name).toBeNull();
  });

  it('承租人（沒有組織脈絡）與沒有登入的人讀不到', async () => {
    const m = await registered();
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, requestId: 'test' });
    expect((await getMovable(req('GET'), ctx(m.id))).status).toBe(403);
    expect((await postMovable(req('POST', { kind_id: newUlid() }))).status).toBe(403);
  });
});
