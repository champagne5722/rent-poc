import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as publish } from '@/app/api/listings/[id]/publish/route';
import { POST as createForProperty } from '@/app/api/properties/[id]/listing/route';
import { formatWeeklyUsage, weeklyUsage } from '@/lib/front-usage/report';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { POST } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #824：匿名使用紀錄的 API、定義者函式與每週數字。PGlite，app_rw。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const V3 = '33333333-3333-4333-8333-333333333333';
const send = (body: unknown) => POST(new NextRequest('http://localhost/api/rent/usage', { method: 'POST', body: JSON.stringify(body) }));
const rows = () => kit.asOwner(async (db) => (await db.query<Record<string, unknown>>('SELECT * FROM control.front_usage_events ORDER BY visit_id, step')).rows);
const report = () => kit.asOwner((db) => weeklyUsage((sql) => db.query(sql)));
const control = (sql: string, params: unknown[] = []) => withTx({ kind: 'control' }, (tx) => tx.query(sql, params));

describe('記錄前台的事件', () => {
  it('每筆只有事件、來源、造訪編號、第幾個事件與整點的時間', async () => {
    expect((await send({ event: 'search_view', visit: V1 })).status).toBe(204);
    expect((await send({ event: 'listing_open', source: 'map', visit: V1 })).status).toBe(204);
    const saved = await rows();
    expect(Object.keys(saved[0]).sort()).toEqual(['detail', 'event', 'hour', 'id', 'step', 'visit_id']);
    expect(saved).toMatchObject([{ event: 'search_view', detail: null, visit_id: V1, step: 1 }, { event: 'listing_open', detail: 'map', visit_id: V1, step: 2 }]);
    expect(new Date(saved[0].hour as string).getTime() % 3_600_000).toBe(0);
  });

  it('不合格的事件回 400，不寫入', async () => {
    expect((await send({ event: 'publish_result', visit: V1 })).status).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it('一次造訪最多 200 筆，超過的不記，回應相同', async () => {
    await kit.asOwner((db) => db.query(`INSERT INTO control.front_usage_events (hour, event, visit_id, step) SELECT date_trunc('hour', now()), 'map_use', $1, n FROM generate_series(1, 200) n`, [V1]));
    expect((await send({ event: 'search_view', visit: V1 })).status).toBe(204);
    expect(await rows()).toHaveLength(200);
    await send({ event: 'search_view', visit: V2 });
    expect(await rows()).toHaveLength(201);
  });

  it('應用程式角色不能讀，也不能直接寫；函式拒絕不合格的事件與帶著組織脈絡的呼叫', async () => {
    await expect(control('SELECT * FROM control.front_usage_events')).rejects.toThrow(/permission denied/);
    await expect(control("INSERT INTO control.front_usage_events (hour, event) VALUES (date_trunc('hour', now()), 'publish_result')")).rejects.toThrow(/permission denied/);
    await expect(control("SELECT control.record_front_usage('scroll', NULL, $1)", [V1])).rejects.toThrow(/front_usage_events/);
    await expect(control("SELECT control.record_front_usage('listing_open', 'mail', $1)", [V1])).rejects.toThrow(/front_usage_events_detail/);
    await expect(control("SELECT control.record_front_usage('search_view', NULL, NULL)")).rejects.toThrow(/front_usage_events_visit/);
    await expect(withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query("SELECT control.record_front_usage('search_view', NULL, $1)", [V1]))).rejects.toThrow(/沒有組織脈絡/);
  });
});

describe('記錄發布的結果', () => {
  it('被擋下記原因，成功記 ok，都沒有造訪編號；發布的回應不變', async () => {
    const propertyId = await createVerifiedProperty(kit);
    const create = async (location: object) => {
      const res = await createForProperty(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ title: '套房', rent: 18000, deposit: 36000, ...location }) }), { params: Promise.resolve({ id: propertyId }) });
      return ((await res.json()) as { data: { id: string } }).data.id;
    };
    const press = (id: string) => publish(new NextRequest('http://localhost/x', { method: 'POST' }), { params: Promise.resolve({ id }) });
    const blocked = await press(await create({}));
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { code: string }).code).toBe('location_missing');
    expect((await press(await create({ marked_lat: 25.0337, marked_lng: 121.5434 }))).status).toBe(200);
    expect((await press('bad')).status).toBe(404);
    const saved = await rows();
    expect(saved.map((r) => [r.event, r.detail, r.visit_id]).sort()).toEqual([['publish_result', 'location_missing', null], ['publish_result', 'ok', null]]);
  });
});

describe('每週數字', () => {
  it('照造訪算出每個數字', async () => {
    // V1：點進 2 間後詢問，之後又看 1 間。V2：操作地圖、點進 1 間，沒有詢問。V3：只看了找租屋頁
    for (const [visit, event, source] of [
      [V1, 'search_view'], [V1, 'listing_open', 'list'], [V1, 'listing_open', 'map'], [V1, 'inquiry_sent'], [V1, 'listing_open', 'list'],
      [V2, 'search_view'], [V2, 'map_use'], [V2, 'listing_open', 'map'],
      [V3, 'search_view'],
    ]) await send({ visit, event, ...(source ? { source } : {}) });
    for (const result of ['ok', 'ok', 'ok', 'location_missing']) await control("SELECT control.record_front_usage('publish_result', $1, NULL)", [result]);
    const [week] = await report();
    expect(week).toMatchObject({ visits: 3, mapVisits: 1, inquiries: 1, opensBeforeFirstInquiry: 2, openVisits: 2, openThenInquiryVisits: 1, inquiryVisits: 1, publishOk: 3, publishBlocked: { location_missing: 1 } });
    const text = formatWeeklyUsage([week]);
    for (const line of ['先不判讀', '造訪數：3', '每次造訪的詢問數：0.33', '有操作地圖的造訪：33.3%（1／3）', '（平均）：2.00', '送出詢問的造訪：50.0%（1／2）', '沒送詢問就離開的造訪：66.7%（2／3）', '發布成功：75.0%（3／4）', '被擋下 location_missing：1']) expect(text).toContain(line);
  });

  it('跨週時分開算，用台北時間的星期一分界', async () => {
    // 2026-12-13 16:00Z 是台北 12 月 14 日（星期一）零點
    await kit.asOwner((db) => db.query("INSERT INTO control.front_usage_events (hour, event, visit_id, step) VALUES ('2026-12-13T15:00Z', 'search_view', $1, 1), ('2026-12-13T16:00Z', 'search_view', $2, 1)", [V1, V2]));
    expect((await report()).map((w) => [w.week, w.visits])).toEqual([['2026-12-07', 1], ['2026-12-14', 1]]);
  });

  it('沒有紀錄時說沒有', async () => {
    expect(formatWeeklyUsage(await report())).toBe('還沒有任何紀錄。');
  });
});
