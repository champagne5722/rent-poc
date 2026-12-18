import { NextRequest } from 'next/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTx } from '@/lib/pg/database';
import { actAs, actAsContext, setupRouteDb, TEST_PARTY_ID, TEST_USER_ID, type RouteDb } from '@/lib/pg/route-test-kit';
import { newUlid } from '@/lib/pg/ulid';
import { GET as getVocabulary } from '../equipment-vocabulary/route';
import { DELETE as deletePhoto, GET as getPhoto } from './[id]/photos/[photoId]/route';
import { GET as listPhotos, POST as postPhoto } from './[id]/photos/route';
import { POST as postMovable } from './route';

vi.mock('@/lib/current-request-context', async () => ({
  requestContext: (await import('@/lib/pg/route-test-kit')).stubRequestContext,
}));

// 檔案寫進記憶體版的 FileStore，檢查「移除後檔案消失」與「被擋下時不留孤兒檔」。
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
    delete: async (key: string) => {
      stored.delete(key);
    },
  }),
}));

// #513：動產照片的 API。上傳、移除、讀取。連線是 PGlite 的 app_rw，RLS、觸發器與 authorize() 都生效。
// 角色矩陣：管理員與業務人員能上傳與移除，唯讀成員只能讀，別的組織與承租人讀不到。

let kit: RouteDb;
beforeAll(async () => {
  kit = await setupRouteDb();
});
afterAll(() => kit.close());
beforeEach(async () => {
  await kit.reset();
  actAs(kit.orgA);
  stored.clear();
});

const actAsRole = (orgId: string, role: 'admin' | 'staff' | 'viewer') =>
  actAsContext({ kind: 'org', orgId, hasPracticeEntity: false, userId: TEST_USER_ID, partyId: TEST_PARTY_ID, role, requestId: 'test' });
const json = (res: Response) => res.json() as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const snap = async (res: Response) => ({ status: res.status, body: await res.text() });
const ctx = (id: string, photoId = '') => ({ params: Promise.resolve({ id, photoId }) });
const getReq = () => new NextRequest('http://localhost/api/movables/x/photos', { method: 'GET' });
const delReq = () => new NextRequest('http://localhost/api/movables/x/photos/y', { method: 'DELETE' });
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
function formReq(files: Array<{ field: string; bytes: Uint8Array; name: string; type: string }>) {
  const form = new FormData();
  for (const f of files) form.append(f.field, new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
  return new NextRequest('http://localhost/api/movables/x/photos', { method: 'POST', body: form });
}
const jpegForm = () => formReq([{ field: 'photo', bytes: JPEG, name: 'a.jpg', type: 'image/jpeg' }]);

const registered = async () => {
  const { data } = await json(await getVocabulary(new NextRequest('http://localhost/api/equipment-vocabulary')));
  const kind = (data as { id: string; name: string }[]).find((i) => i.name === '冷氣')!.id;
  const res = await postMovable(new NextRequest('http://localhost/api/movables', { method: 'POST', body: JSON.stringify({ kind_id: kind }) }));
  return (await json(res)).data.id as string;
};
const upload = async (movableId: string) => json(await postPhoto(jpegForm(), ctx(movableId)));
const uploadedN = async (movableId: string, n: number) => {
  for (let i = 0; i < n; i++) expect((await postPhoto(jpegForm(), ctx(movableId))).status).toBe(201);
};
const inA = <T>(fn: (tx: Parameters<Parameters<typeof withTx>[1]>[0]) => Promise<T>) => withTx({ kind: 'org', orgId: kit.orgA }, fn);
const photoRows = () => inA(async (tx) => (await tx.query<{ id: string; object_key: string }>('SELECT id, object_key FROM org.movable_photos')).rows);

describe('POST /api/movables/[id]/photos（上傳）', () => {
  it('JPEG 與 PNG 都收，回 201，物件鍵在該組織的路徑下，檔案寫進儲存，回應不含物件鍵', async () => {
    const id = await registered();
    const res = await postPhoto(jpegForm(), ctx(id));
    expect(res.status).toBe(201);
    const { data } = await json(res);
    expect(data).toMatchObject({ movable_id: id, content_type: 'image/jpeg', byte_size: JPEG.byteLength, file_name: 'a.jpg' });
    expect(JSON.stringify(data)).not.toContain('org/');
    const png = await postPhoto(formReq([{ field: 'photo', bytes: PNG, name: 'b.png', type: 'image/png' }]), ctx(id));
    expect(png.status).toBe(201);
    const rows = await photoRows();
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.object_key.startsWith(`org/${kit.orgA}/movable/${id}/`)).toBe(true);
      expect(stored.has(row.object_key)).toBe(true);
    }
  });

  it('第 6 張回 409，不寫檔，張數仍是 5', async () => {
    const id = await registered();
    await uploadedN(id, 5);
    const before = stored.size;
    const res = await postPhoto(jpegForm(), ctx(id));
    expect(res.status).toBe(409);
    expect((await json(res)).error).toContain('5 張');
    expect(stored.size).toBe(before);
    expect(await photoRows()).toHaveLength(5);
  });

  it('非 JPEG 與 PNG 回 400，超過 10 MB 回 413，沒有檔案回 400，都不寫檔', async () => {
    const id = await registered();
    const gif = formReq([{ field: 'photo', bytes: new Uint8Array([0x47, 0x49, 0x46, 0x38, 1]), name: 'a.gif', type: 'image/jpeg' }]);
    expect((await postPhoto(gif, ctx(id))).status).toBe(400);
    const pdf = formReq([{ field: 'photo', bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 1]), name: 'a.jpg', type: 'image/jpeg' }]);
    expect((await postPhoto(pdf, ctx(id))).status).toBe(400);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set([0xff, 0xd8, 0xff]);
    expect((await postPhoto(formReq([{ field: 'photo', bytes: big, name: 'big.jpg', type: 'image/jpeg' }]), ctx(id))).status).toBe(413);
    expect((await postPhoto(formReq([]), ctx(id))).status).toBe(400);
    expect(stored.size).toBe(0);
    expect(await photoRows()).toHaveLength(0);
  });

  it('剛好 10 MB 通過', async () => {
    const id = await registered();
    const exact = new Uint8Array(10 * 1024 * 1024);
    exact.set([0xff, 0xd8, 0xff]);
    expect((await postPhoto(formReq([{ field: 'photo', bytes: exact, name: 'ok.jpg', type: 'image/jpeg' }]), ctx(id))).status).toBe(201);
  });

  it('不再使用的動產回 409，不寫檔', async () => {
    const id = await registered();
    await inA((tx) => tx.query(`UPDATE org.movables SET status = 'retired', retired_reason = 'scrapped' WHERE id = $1`, [id]));
    const res = await postPhoto(jpegForm(), ctx(id));
    expect(res.status).toBe(409);
    expect(stored.size).toBe(0);
  });

  it('動產不存在、格式錯誤、是別的組織的，回應逐位元相同', async () => {
    const id = await registered();
    const unknown = await snap(await postPhoto(jpegForm(), ctx(newUlid())));
    expect(unknown.status).toBe(404);
    expect(await snap(await postPhoto(jpegForm(), ctx('not-a-ulid')))).toEqual(unknown);
    actAs(kit.orgB);
    expect(await snap(await postPhoto(jpegForm(), ctx(id)))).toEqual(unknown);
    expect(stored.size).toBe(0);
  });

  it('寫一筆稽核事件，payload 只放照片編號與檔案類型', async () => {
    const id = await registered();
    const { data } = await upload(id);
    const audit = await inA(async (tx) => (await tx.query<{ object_id: string; payload: Record<string, unknown> }>(`SELECT object_id, payload FROM audit.events WHERE action = 'movable.photo_add'`)).rows);
    expect(audit).toEqual([{ object_id: id, payload: { photo_id: data.id, content_type: 'image/jpeg' } }]);
  });
});

describe('GET /api/movables/[id]/photos 與 GET .../[photoId]（讀取）', () => {
  it('列表依上傳順序，單張下載回原檔與正確的標頭', async () => {
    const id = await registered();
    const first = (await upload(id)).data;
    const second = (await json(await postPhoto(formReq([{ field: 'photo', bytes: PNG, name: 'b.png', type: 'image/png' }]), ctx(id)))).data;
    const list = await json(await listPhotos(getReq(), ctx(id)));
    expect(list.data.map((p: { id: string }) => p.id)).toEqual([first.id, second.id]);
    const res = await getPhoto(getReq(), ctx(id, second.id));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it('檔案內容與紀錄的 SHA-256 不符時回 404，不提供下載', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    const [row] = await photoRows();
    stored.set(row.object_key, new Uint8Array([0xff, 0xd8, 0xff, 9, 9]));
    expect((await getPhoto(getReq(), ctx(id, photo.id))).status).toBe(404);
  });

  it('別的組織讀不到：列表、單張都與不存在的回應逐位元相同', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    const unknownList = await snap(await listPhotos(getReq(), ctx(newUlid())));
    const unknownPhoto = await snap(await getPhoto(getReq(), ctx(newUlid(), newUlid())));
    expect(unknownList.status).toBe(404);
    expect(unknownPhoto.status).toBe(404);
    actAs(kit.orgB);
    expect(await snap(await listPhotos(getReq(), ctx(id)))).toEqual(unknownList);
    expect(await snap(await getPhoto(getReq(), ctx(id, photo.id)))).toEqual(unknownPhoto);
    actAs(kit.orgA);
    expect(await snap(await getPhoto(getReq(), ctx(id, newUlid())))).toEqual(unknownPhoto);
  });

  it('承租人（沒有組織脈絡）讀不到，也不能上傳與移除', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    actAsContext({ kind: 'party', userId: TEST_USER_ID, partyId: TEST_PARTY_ID, requestId: 'test' });
    expect((await listPhotos(getReq(), ctx(id))).status).toBe(403);
    expect((await getPhoto(getReq(), ctx(id, photo.id))).status).toBe(403);
    expect((await postPhoto(jpegForm(), ctx(id))).status).toBe(403);
    expect((await deletePhoto(delReq(), ctx(id, photo.id))).status).toBe(403);
    expect(await photoRows()).toHaveLength(1);
  });
});

describe('DELETE /api/movables/[id]/photos/[photoId]（移除）', () => {
  it('移除後資料列與檔案都消失，再移除回 404，再上傳不受上限影響', async () => {
    const id = await registered();
    await uploadedN(id, 5);
    const [row] = await photoRows();
    const res = await deletePhoto(delReq(), ctx(id, row.id));
    expect(res.status).toBe(200);
    expect((await json(res)).data).toEqual({ id: row.id });
    expect((await photoRows()).map((r) => r.id)).not.toContain(row.id);
    expect(stored.has(row.object_key)).toBe(false);
    expect((await deletePhoto(delReq(), ctx(id, row.id))).status).toBe(404);
    expect((await postPhoto(jpegForm(), ctx(id))).status).toBe(201);
  });

  it('寫一筆稽核事件，payload 只放照片編號', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    await deletePhoto(delReq(), ctx(id, photo.id));
    const audit = await inA(async (tx) => (await tx.query<{ payload: Record<string, unknown> }>(`SELECT payload FROM audit.events WHERE action = 'movable.photo_remove'`)).rows);
    expect(audit).toEqual([{ payload: { photo_id: photo.id } }]);
  });

  it('不再使用的動產回 409，資料列與檔案都留著，仍讀得到', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    await inA((tx) => tx.query(`UPDATE org.movables SET status = 'retired', retired_reason = 'scrapped' WHERE id = $1`, [id]));
    expect((await deletePhoto(delReq(), ctx(id, photo.id))).status).toBe(409);
    const [row] = await photoRows();
    expect(stored.has(row.object_key)).toBe(true);
    expect((await getPhoto(getReq(), ctx(id, photo.id))).status).toBe(200);
  });

  it('別的組織移除不到，與不存在的回應逐位元相同，照片還在', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    const unknown = await snap(await deletePhoto(delReq(), ctx(newUlid(), newUlid())));
    expect(unknown.status).toBe(404);
    actAs(kit.orgB);
    expect(await snap(await deletePhoto(delReq(), ctx(id, photo.id)))).toEqual(unknown);
    expect(await photoRows()).toHaveLength(1);
  });
});

describe('角色矩陣', () => {
  it('管理員與業務人員能上傳與移除', async () => {
    const id = await registered();
    for (const role of ['admin', 'staff'] as const) {
      actAsRole(kit.orgA, role);
      const res = await postPhoto(jpegForm(), ctx(id));
      expect(res.status, role).toBe(201);
      expect((await deletePhoto(delReq(), ctx(id, (await json(res)).data.id))).status, role).toBe(200);
    }
  });

  it('唯讀成員能讀，上傳與移除被擋下，不寫檔，照片還在', async () => {
    const id = await registered();
    const photo = (await upload(id)).data;
    const before = stored.size;
    actAsRole(kit.orgA, 'viewer');
    expect((await listPhotos(getReq(), ctx(id))).status).toBe(200);
    expect((await getPhoto(getReq(), ctx(id, photo.id))).status).toBe(200);
    expect((await postPhoto(jpegForm(), ctx(id))).status).toBe(403);
    expect((await deletePhoto(delReq(), ctx(id, photo.id))).status).toBe(403);
    expect(stored.size).toBe(before);
    expect(await photoRows()).toHaveLength(1);
  });
});
