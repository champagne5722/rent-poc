import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PHOTOS_PER_LISTING } from '@/lib/listings/photo-request';
import { createVerifiedProperty } from '@/lib/ownership/test-kit';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { POST as createForProperty } from '../properties/[id]/listing/route';
import { GET as searchFront } from '../rent/listings/route';
import { GET as getFront } from '../rent/listings/[id]/route';
import { GET as getFrontPhoto } from '../rent/photos/[id]/[size]/route';
import { POST as setCover } from './[id]/photos/[photoId]/cover/route';
import { DELETE as removePhoto, GET as getPhoto } from './[id]/photos/[photoId]/route';
import { POST as postPhoto } from './[id]/photos/route';
import { POST as publish } from './[id]/publish/route';
import { GET as getOne } from './[id]/route';
import { POST as unlist } from './[id]/unlist/route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

const stored = new Map<string, Uint8Array>();
vi.mock('@/lib/file-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/file-store')>()),
  getFileStore: () => ({
    write: async (key: string, bytes: Uint8Array) => {
      stored.set(key, bytes);
      return { sha256: '', byteSize: bytes.byteLength };
    },
    read: async (key: string) => stored.get(key) ?? null,
    exists: async (key: string) => stored.has(key),
    delete: async (key: string) => void stored.delete(key),
  }),
}));

// #866：刊登照片從上傳到前台看得到。PGlite，app_rw，RLS、觸發器與 authorize() 都生效。

let kit: RouteDb;
let jpeg: Uint8Array;
beforeAll(async () => {
  kit = await setupRouteDb();
  jpeg = new Uint8Array(
    await sharp({ create: { width: 60, height: 40, channels: 3, background: '#888' } })
      .withExif({ IFD0: { Make: 'SecretPhone' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '25/1 2/1 1/1' } })
      .jpeg()
      .toBuffer(),
  );
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  stored.clear();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (res: Response) => res.json() as Promise<Record<string, any>>;
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string, photoId = '') => ({ params: Promise.resolve({ id, photoId }) });
const req = (method = 'GET', body?: BodyInit) => new NextRequest('http://localhost/x', { method, body });
const form = (bytes: Uint8Array = jpeg) => {
  const f = new FormData();
  f.append('photo', new File([new Uint8Array(bytes)], '我家門口.jpg', { type: 'image/jpeg' }));
  return f;
};
const upload = (listingId: string, bytes?: Uint8Array) => postPhoto(req('POST', form(bytes)), ctx(listingId));
const uploaded = async (listingId: string): Promise<string> => {
  const res = await upload(listingId);
  expect(res.status).toBe(201);
  return (await json(res)).data.id;
};
const frontPhoto = (id: string, size = 'card') => getFrontPhoto(req(), { params: Promise.resolve({ id, size }) });
const front = async (id: string) => (await json(await getFront(req(), ctx(id)))).data;
const own = async (id: string) => (await json(await getOne(req(), ctx(id)))).data;

async function newDraft(): Promise<{ listingId: string; propertyId: string }> {
  const propertyId = await createVerifiedProperty(kit);
  const body = { title: '大安區套房', rent: 18000, deposit: 36000, marked_lat: 25.0337, marked_lng: 121.5434 };
  const res = await createForProperty(req('POST', JSON.stringify(body)), ctx(propertyId));
  return { listingId: (await json(res)).data.id, propertyId };
}

describe('上傳', () => {
  it('只存重新編碼的兩個檔，沒有原始檔，也沒有拍攝資料與原檔名', async () => {
    const { listingId } = await newDraft();
    const photo = await uploaded(listingId);
    expect((await own(listingId)).photo_ids).toEqual([photo]);
    expect([...stored.keys()].map((k) => k.replace(/^.*-/, '')).sort()).toEqual(['card.webp', 'full.webp']);
    for (const [key, bytes] of stored) {
      expect(key.startsWith(`org/${kit.orgA}/listing/${listingId}/`)).toBe(true);
      expect((await sharp(bytes).metadata()).exif).toBeUndefined();
      expect(Buffer.from(bytes).includes('SecretPhone')).toBe(false);
    }
  });

  it('不是照片、檔案壞掉：回 400 與看得懂的原因，不留檔案', async () => {
    const { listingId } = await newDraft();
    const bad = await upload(listingId, new TextEncoder().encode('%PDF-1.4'));
    expect([bad.status, (await json(bad)).error]).toEqual([400, '照片只收 JPEG 與 PNG']);
    const broken = await upload(listingId, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]));
    expect([broken.status, (await json(broken)).error]).toEqual([400, '照片讀不出來，檔案可能壞了']);
    expect(stored.size).toBe(0);
  });

  it('到上限後回 409，不留孤兒檔；同時上傳也不會超過上限', async () => {
    const { listingId } = await newDraft();
    for (let i = 0; i < MAX_PHOTOS_PER_LISTING - 1; i += 1) await uploaded(listingId);
    const both = await Promise.all([upload(listingId), upload(listingId)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await upload(listingId)).status).toBe(409);
    expect((await own(listingId)).photo_ids).toHaveLength(MAX_PHOTOS_PER_LISTING);
    expect(stored.size).toBe(MAX_PHOTOS_PER_LISTING * 2);
  });

  it('資料庫的上限與程式相同', async () => {
    const { rows } = await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query<{ n: number }>('SELECT org.listing_photo_limit() AS n'));
    expect(rows[0].n).toBe(MAX_PHOTOS_PER_LISTING);
  });
});

describe('前台看到的照片', () => {
  it('草稿的照片前台讀不到；發布後第一張是封面，順序照上傳，兩種尺寸都讀得到', async () => {
    const { listingId } = await newDraft();
    const [a, b] = [await uploaded(listingId), await uploaded(listingId)];
    expect((await frontPhoto(a)).status).toBe(404);
    await publish(req('POST'), ctx(listingId));
    expect(await front(listingId)).toMatchObject({ cover_photo_id: a, photo_ids: [a, b] });
    expect((await json(await searchFront(req()))).data[0]).toMatchObject({ id: listingId, cover_photo_id: a });
    for (const size of ['card', 'full']) {
      const res = await frontPhoto(b, size);
      expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control')]).toEqual([200, 'image/webp', 'private, max-age=86400']);
      expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).width).toBe(60);
    }
  });

  it('刊登中新增、設封面、移除，前台立即更新；移除後檔案也刪掉', async () => {
    const { listingId } = await newDraft();
    await publish(req('POST'), ctx(listingId));
    const [a, b, c] = [await uploaded(listingId), await uploaded(listingId), await uploaded(listingId)];
    expect((await front(listingId)).photo_ids).toEqual([a, b, c]);
    expect((await setCover(req('POST'), ctx(listingId, c))).status).toBe(200);
    expect(await front(listingId)).toMatchObject({ cover_photo_id: c, photo_ids: [c, a, b] });
    expect((await own(listingId)).photo_ids).toEqual([c, a, b]);
    expect((await removePhoto(req('DELETE'), ctx(listingId, c))).status).toBe(200);
    expect(await front(listingId)).toMatchObject({ cover_photo_id: a, photo_ids: [a, b] });
    expect((await frontPhoto(c)).status).toBe(404);
    expect(stored.size).toBe(4);
  });

  it('下架後讀不到，和不存在、格式錯誤、尺寸錯誤的回應相同；再發布時照片還在', async () => {
    const { listingId } = await newDraft();
    const photo = await uploaded(listingId);
    await publish(req('POST'), ctx(listingId));
    const badSize = await snap(await frontPhoto(photo, 'original'));
    await unlist(req('POST'), ctx(listingId));
    const missing = await snap(await frontPhoto(newUlid()));
    expect(missing.status).toBe(404);
    expect([await snap(await frontPhoto(photo)), await snap(await frontPhoto('bad')), badSize]).toEqual([missing, missing, missing]);
    await publish(req('POST'), ctx(listingId));
    expect((await front(listingId)).photo_ids).toEqual([photo]);
  });

  it('前台的回應沒有組織、物件的編號與檔案位置', async () => {
    const { listingId, propertyId } = await newDraft();
    const photo = await uploaded(listingId);
    await publish(req('POST'), ctx(listingId));
    const res = await frontPhoto(photo);
    const seen = JSON.stringify([await front(listingId), (await json(await searchFront(req()))).data, [...res.headers]]);
    for (const secret of [kit.orgA, propertyId, 'org/', '.webp']) expect(seen).not.toContain(secret);
  });

  it('沒有照片也能發布，封面是空值', async () => {
    const { listingId } = await newDraft();
    expect((await publish(req('POST'), ctx(listingId))).status).toBe(200);
    expect(await front(listingId)).toMatchObject({ cover_photo_id: null, photo_ids: [] });
  });
});

describe('權限與隔離', () => {
  it('別的組織不能上傳、讀取、設封面與移除，回應與不存在相同', async () => {
    const { listingId } = await newDraft();
    const photo = await uploaded(listingId);
    actAs(kit.orgB);
    const results = await Promise.all([upload(listingId), getPhoto(req(), ctx(listingId, photo)), setCover(req('POST'), ctx(listingId, photo)), removePhoto(req('DELETE'), ctx(listingId, photo))].map(async (r) => snap(await r)));
    const missing = await snap(await getOne(req(), ctx(newUlid())));
    expect(results).toEqual([missing, missing, missing, missing]);
    actAs(kit.orgA);
    expect((await getPhoto(req(), ctx(listingId, photo))).status).toBe(200);
  });

  it('照片編號屬於自己的另一筆刊登時，設封面與移除都回不存在', async () => {
    const [one, two] = [await newDraft(), await newDraft()];
    const photo = await uploaded(one.listingId);
    expect((await setCover(req('POST'), ctx(two.listingId, photo))).status).toBe(404);
    expect((await removePhoto(req('DELETE'), ctx(two.listingId, photo))).status).toBe(404);
    expect((await own(one.listingId)).photo_ids).toEqual([photo]);
  });

  it('物件封存後不能新增，仍然能移除，前台立即看不到', async () => {
    const { listingId, propertyId } = await newDraft();
    const photo = await uploaded(listingId);
    await publish(req('POST'), ctx(listingId));
    await withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query('UPDATE org.properties SET archived_at = now() WHERE id = $1', [propertyId]));
    expect((await upload(listingId)).status).toBe(409);
    expect((await frontPhoto(photo)).status).toBe(200);
    expect((await removePhoto(req('DELETE'), ctx(listingId, photo))).status).toBe(200);
    expect((await frontPhoto(photo)).status).toBe(404);
  });

  it('唯讀成員看得到縮圖，不能上傳、設封面與移除', async () => {
    const { listingId } = await newDraft();
    const photo = await uploaded(listingId);
    actAsContext({ kind: 'org', orgId: kit.orgA, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role: 'viewer', requestId: 't' });
    expect((await getPhoto(req(), ctx(listingId, photo))).status).toBe(200);
    expect([await upload(listingId), await setCover(req('POST'), ctx(listingId, photo)), await removePhoto(req('DELETE'), ctx(listingId, photo))].map((r) => r.status)).toEqual([403, 403, 403]);
  });

  it('組織脈絡內不能呼叫前台讀檔的函式', async () => {
    const call = withTx({ kind: 'org', orgId: kit.orgA }, (tx) => tx.query("SELECT * FROM org.published_listing_photo_file($1, 'card')", [newUlid()]));
    await expect(call).rejects.toThrow(/control 交易/);
  });
});
