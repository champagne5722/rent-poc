import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { INQUIRY_NOTICE_VERSION } from '@/lib/inquiries';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, setupRouteDb, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createForProperty } from '../properties/[id]/listing/route';
import { POST as publish } from '../listings/[id]/publish/route';
import { POST as unlist } from '../listings/[id]/unlist/route';
import { POST as submit } from '../rent/listings/[id]/inquiries/route';
import { GET as list } from './route';
import { GET as getOne, PATCH } from './[id]/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// #761：前台送出詢問、刊登者收到。PGlite，app_rw，RLS 生效。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (payload?: unknown) => new NextRequest('http://localhost/x', { method: 'POST', body: payload === undefined ? undefined : JSON.stringify(payload) });
const get = () => new NextRequest('http://localhost/x');

const form = {
  name: '小林',
  phone: '0912-345-678',
  email: 'Lin@Example.com',
  viewing_note: '平日晚上',
  message: '可以養貓嗎',
  consent: true,
  notice_version: INQUIRY_NOTICE_VERSION,
};

async function publishedListing(): Promise<string> {
  const propertyId = await createVerifiedProperty(kit);
  const res = await createForProperty(post({ title: '大安區套房', rent: 18000, deposit: 36000 }), ctx(propertyId));
  const id = (await json(res)).data.id;
  await publish(post(), ctx(id));
  return id;
}

const notifications = () =>
  withTx({ kind: 'org', orgId: kit.orgA }, async (tx) => (await tx.query<{ kind: string; link_path: string }>("SELECT kind, link_path FROM org.notifications WHERE kind = 'listing.inquiry'")).rows);

describe('前台送出詢問', () => {
  it('送出後刊登者的「詢問」看得到，並收到站內通知', async () => {
    const listingId = await publishedListing();
    const res = await submit(post(form), ctx(listingId));
    expect(res.status).toBe(201);

    const rows = (await json(await list())).data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ listing_id: listingId, listing_title: '大安區套房', name: '小林', email: 'lin@example.com', status: 'new' });
    const notes = await notifications();
    expect(notes).toEqual([{ kind: 'listing.inquiry', link_path: `/inquiries/${rows[0].id}` }]);
  });

  it('同一個 Email 24 小時內重送，回應相同，只留一筆、只通知一次', async () => {
    const listingId = await publishedListing();
    const first = await submit(post(form), ctx(listingId));
    const again = await submit(post({ ...form, email: 'lin@example.com' }), ctx(listingId));
    expect(await again.text()).toBe(await first.text());
    expect((await json(await list())).data).toHaveLength(1);
    expect(await notifications()).toHaveLength(1);
  });

  it('下架、不存在、格式錯誤的租屋，回應逐位元相同', async () => {
    const listingId = await publishedListing();
    await unlist(post(), ctx(listingId));
    const gone = await submit(post(form), ctx(listingId));
    const missing = await submit(post(form), ctx(newUlid()));
    const bad = await submit(post(form), ctx('bad'));
    expect(gone.status).toBe(404);
    const missingText = await missing.text();
    expect(await gone.text()).toBe(missingText);
    expect(await bad.text()).toBe(missingText);
  });

  it('沒同意告知、Email 或手機不對，回 400', async () => {
    const listingId = await publishedListing();
    expect((await submit(post({ ...form, consent: false }), ctx(listingId))).status).toBe(400);
    expect((await submit(post({ ...form, notice_version: 'old' }), ctx(listingId))).status).toBe(400);
    expect((await submit(post({ ...form, email: 'x' }), ctx(listingId))).status).toBe(400);
    expect((await submit(post({ ...form, phone: '12' }), ctx(listingId))).status).toBe(400);
  });
});

describe('刊登者處理詢問', () => {
  it('標記已聯絡；別的組織讀不到也改不了', async () => {
    const listingId = await publishedListing();
    await submit(post(form), ctx(listingId));
    const id = (await json(await list())).data[0].id;
    const res = await PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ status: 'contacted' }) }), ctx(id));
    expect((await json(res)).data.status).toBe('contacted');
    expect((await json(await getOne(get(), ctx(id)))).data.status).toBe('contacted');

    actAs(kit.orgB);
    expect((await json(await list())).data).toEqual([]);
    expect((await getOne(get(), ctx(id))).status).toBe(404);
    expect((await PATCH(new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ status: 'closed' }) }), ctx(id))).status).toBe(404);
  });
});
