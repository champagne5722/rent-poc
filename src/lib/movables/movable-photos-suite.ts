import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildObjectKey, type StoredPhoto } from '@/lib/file-store';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx, WithTx } from '@/lib/pg/with-tx';
import { listVocabulary } from '@/lib/properties';
import {
  addMovablePhoto,
  checkCanAddMovablePhoto,
  findMovablePhotoFile,
  listMovablePhotos,
  MAX_PHOTOS_PER_MOVABLE,
  removeMovablePhoto,
} from './photos';
import { registerMovable } from './repository';

// 動產照片（#513，規格 #461）的測試本體。PGlite 版是 movable-photos.test.ts，
// 真實 PostgreSQL 版是 movable-photos.pg.test.ts，兩邊共用這一份，所以每個測試都成對。
// 連線身分是 app_rw。每個測試用新的組織，彼此不干擾。
// 並行上傳的測試在真實 PostgreSQL 才有兩條連線同時進行，PGlite 版是依序執行，結論相同。

export interface MovablePhotosHarness {
  withTx: WithTx;
  /** 建立兩個全新的組織，回傳 ID。 */
  createOrgs(): Promise<[string, string]>;
  close(): Promise<void>;
}

export function describeMovablePhotos(label: string, open: () => Promise<MovablePhotosHarness>): void {
  describe(label, () => {
    let h: MovablePhotosHarness;
    beforeAll(async () => {
      h = await open();
    });
    afterAll(() => h.close());

    const run = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>, partyId?: string) =>
      h.withTx({ kind: 'org', orgId, ...(partyId ? { partyId } : {}) } as const, fn);

    const registerMovableIn = async (orgId: string) => {
      const kind = (await run(orgId, (tx) => listVocabulary(tx, { includeDisabled: true }))).find((i) => i.name === '冷氣');
      if (!kind) throw new Error('找不到種類 冷氣');
      const result = await run(orgId, (tx) => registerMovable(tx, { kindId: kind.id }));
      if (!result.ok) throw new Error(`登記失敗：${result.reason}`);
      return result.movable.id;
    };
    const stored = (orgId: string, movableId: string, overrides: Partial<StoredPhoto> = {}): StoredPhoto => ({
      objectKey: buildObjectKey(orgId, 'movable', movableId, `${newUlid()}.jpg`),
      sha256: 'a'.repeat(64),
      contentType: 'image/jpeg',
      byteSize: 100,
      fileName: 'a.jpg',
      ...overrides,
    });
    const add = async (orgId: string, movableId: string) => {
      const result = await run(orgId, (tx) => addMovablePhoto(tx, movableId, stored(orgId, movableId)));
      if (!result.ok) throw new Error(`新增照片失敗：${result.reason}`);
      return result.photo;
    };
    const addN = async (orgId: string, movableId: string, n: number) => {
      for (let i = 0; i < n; i++) await add(orgId, movableId);
    };
    const count = async (orgId: string, movableId: string) =>
      (await run(orgId, (tx) => tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.movable_photos WHERE movable_id = $1', [movableId]))).rows[0].n;
    const retire = (orgId: string, movableId: string) =>
      run(orgId, (tx) => tx.query(`UPDATE org.movables SET status = 'retired', retired_reason = 'scrapped' WHERE id = $1`, [movableId]));
    const auditRows = (orgId: string) =>
      run(orgId, async (tx) =>
        (await tx.query<{ action: string; object_id: string; payload: Record<string, unknown> }>(
          `SELECT action, object_id, payload FROM audit.events WHERE action LIKE 'movable.photo_%' ORDER BY seq`,
        )).rows,
      );

    describe('新增與上限', () => {
      it('新增後讀得到，回傳不含物件鍵，上傳者取自交易脈絡，不接受寫入端指定', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const result = await run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId, { byteSize: 321, fileName: '客廳.jpg' })));
        expect(result.ok && result.photo).toMatchObject({ movable_id: movableId, content_type: 'image/jpeg', byte_size: 321, file_name: '客廳.jpg' });
        expect(JSON.stringify(result)).not.toContain('org/');
        const list = await run(org, (tx) => listMovablePhotos(tx, movableId));
        expect(list).toHaveLength(1);
        expect(list[0].uploaded_by_party_id).toBeNull();
      });

      it('每件動產最多 5 張，第 6 張被擋，張數不變', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        await addN(org, movableId, MAX_PHOTOS_PER_MOVABLE);
        expect(await run(org, (tx) => checkCanAddMovablePhoto(tx, movableId))).toEqual({ ok: false, reason: 'too_many' });
        const sixth = await run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId)));
        expect(sixth).toEqual({ ok: false, reason: 'too_many' });
        expect(await count(org, movableId)).toBe(5);
      });

      it('上限在 TypeScript 與資料庫是同一個值，直接寫入第 6 張被觸發器擋下', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        expect((await run(org, (tx) => tx.query<{ n: number }>('SELECT org.movable_photo_limit() AS n'))).rows[0].n).toBe(MAX_PHOTOS_PER_MOVABLE);
        await addN(org, movableId, 5);
        const insert = (tx: OrgTx) =>
          tx.query(
            `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name)
             VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'image/png', 10, 'b.png')`,
            [newUlid(), movableId, buildObjectKey(org, 'movable', movableId, `${newUlid()}.png`), 'b'.repeat(64)],
          );
        await expect(run(org, insert)).rejects.toThrow(/最多 5 張/);
        expect(await count(org, movableId)).toBe(5);
      });

      it('每件動產各自計數：一件滿了，另一件仍能新增', async () => {
        const [org] = await h.createOrgs();
        const a = await registerMovableIn(org);
        const b = await registerMovableIn(org);
        await addN(org, a, 5);
        expect((await run(org, (tx) => addMovablePhoto(tx, b, stored(org, b)))).ok).toBe(true);
      });

      it('並行上傳第 5 張與第 6 張，只有一張成功，總數不超過 5 張', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        await addN(org, movableId, 4);
        const results = await Promise.all([
          run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId))),
          run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId))),
        ]);
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'too_many' }]);
        expect(await count(org, movableId)).toBe(5);
      });

      it('並行上傳多張到空的動產，總數停在 5 張', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const results = await Promise.all(Array.from({ length: 8 }, () => run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId)))));
        expect(results.filter((r) => r.ok)).toHaveLength(5);
        expect(await count(org, movableId)).toBe(5);
      });
    });

    describe('物件鍵與資料列的規則', () => {
      it('物件鍵不以該組織與該動產的路徑開頭被擋下', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const movableId = await registerMovableIn(orgA);
        const otherMovable = await registerMovableIn(orgA);
        const bad = [
          buildObjectKey(orgB, 'movable', movableId, `${newUlid()}.jpg`),
          buildObjectKey(orgA, 'repair', movableId, `${newUlid()}.jpg`),
          buildObjectKey(orgA, 'movable', otherMovable, `${newUlid()}.jpg`),
          buildObjectKey(orgA, 'movable', `${movableId}x`, `${newUlid()}.jpg`),
        ];
        for (const objectKey of bad) {
          expect(await run(orgA, (tx) => addMovablePhoto(tx, movableId, stored(orgA, movableId, { objectKey })))).toEqual({
            ok: false,
            reason: 'bad_object_key',
          });
        }
        expect(await count(orgA, movableId)).toBe(0);
      });

      it('資料庫的 CHECK 也擋：直接寫入別的組織的物件鍵', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const movableId = await registerMovableIn(orgA);
        await expect(
          run(orgA, (tx) =>
            tx.query(
              `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name)
               VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'image/jpeg', 10, 'a.jpg')`,
              [newUlid(), movableId, buildObjectKey(orgB, 'movable', movableId, `${newUlid()}.jpg`), 'a'.repeat(64)],
            ),
          ),
        ).rejects.toThrow(/movable_photos_key_prefix/);
      });

      it('資料庫只收 JPEG 與 PNG、10 MB 以內、SHA-256 必須是 64 位十六進位', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const insert = (extra: { contentType?: string; byteSize?: number; sha256?: string }) =>
          run(org, (tx) =>
            tx.query(
              `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name)
               VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, 'a')`,
              [
                newUlid(),
                movableId,
                buildObjectKey(org, 'movable', movableId, `${newUlid()}.jpg`),
                extra.sha256 ?? 'a'.repeat(64),
                extra.contentType ?? 'image/jpeg',
                extra.byteSize ?? 10,
              ],
            ),
          );
        await expect(insert({ contentType: 'image/gif' })).rejects.toThrow(/content_type/);
        await expect(insert({ byteSize: 10 * 1024 * 1024 + 1 })).rejects.toThrow(/byte_size/);
        await expect(insert({ sha256: 'xyz' })).rejects.toThrow(/sha256/);
        await insert({ contentType: 'image/png', byteSize: 10 * 1024 * 1024 });
        expect(await count(org, movableId)).toBe(1);
      });

      it('資料列寫入後不得修改，要換照片就移除再新增', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const photo = await add(org, movableId);
        await expect(run(org, (tx) => tx.query(`UPDATE org.movable_photos SET sha256 = $2 WHERE id = $1`, [photo.id, 'c'.repeat(64)]))).rejects.toThrow(/不得修改/);
      });

      it('動產不存在、格式錯誤、是別的組織的，結果都是找不到', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const movableOfA = await registerMovableIn(orgA);
        for (const movableId of [newUlid(), 'not-a-ulid', movableOfA]) {
          expect(await run(orgB, (tx) => checkCanAddMovablePhoto(tx, movableId))).toEqual({ ok: false, reason: 'not_found' });
          expect(await run(orgB, (tx) => addMovablePhoto(tx, movableId, stored(orgB, movableId)))).toEqual({ ok: false, reason: 'not_found' });
        }
      });
    });

    describe('移除', () => {
      it('移除後資料列消失，回物件鍵讓呼叫端刪檔，再新增不受上限影響', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const photos: { id: string }[] = [];
        for (let i = 0; i < 5; i++) photos.push(await add(org, movableId));
        const key = (await run(org, (tx) => findMovablePhotoFile(tx, movableId, photos[2].id)))!.objectKey;
        expect(await run(org, (tx) => removeMovablePhoto(tx, movableId, photos[2].id))).toEqual({ ok: true, objectKey: key });
        expect(await count(org, movableId)).toBe(4);
        expect(await run(org, (tx) => findMovablePhotoFile(tx, movableId, photos[2].id))).toBeNull();
        expect((await run(org, (tx) => listMovablePhotos(tx, movableId))).map((p) => p.id)).toEqual(photos.filter((_, i) => i !== 2).map((p) => p.id));
        expect((await run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId)))).ok).toBe(true);
      });

      it('不存在的、已移除的、屬於另一件動產的照片都是找不到', async () => {
        const [org] = await h.createOrgs();
        const a = await registerMovableIn(org);
        const b = await registerMovableIn(org);
        const photoOfB = await add(org, b);
        const photoOfA = await add(org, a);
        expect(await run(org, (tx) => removeMovablePhoto(tx, a, newUlid()))).toEqual({ ok: false, reason: 'not_found' });
        expect(await run(org, (tx) => removeMovablePhoto(tx, a, 'not-a-ulid'))).toEqual({ ok: false, reason: 'not_found' });
        expect(await run(org, (tx) => removeMovablePhoto(tx, a, photoOfB.id))).toEqual({ ok: false, reason: 'not_found' });
        expect((await run(org, (tx) => removeMovablePhoto(tx, a, photoOfA.id))).ok).toBe(true);
        expect(await run(org, (tx) => removeMovablePhoto(tx, a, photoOfA.id))).toEqual({ ok: false, reason: 'not_found' });
        expect(await count(org, b)).toBe(1);
      });

      it('別的組織移除不到，照片還在', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const movableId = await registerMovableIn(orgA);
        const photo = await add(orgA, movableId);
        expect(await run(orgB, (tx) => removeMovablePhoto(tx, movableId, photo.id))).toEqual({ ok: false, reason: 'not_found' });
        expect(await run(orgB, (tx) => tx.query(`DELETE FROM org.movable_photos WHERE id = $1 RETURNING id`, [photo.id]))).toMatchObject({ rows: [] });
        expect(await count(orgA, movableId)).toBe(1);
      });
    });

    describe('不再使用的動產', () => {
      it('新增被擋，檢查函式也回不再使用', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        await add(org, movableId);
        await retire(org, movableId);
        expect(await run(org, (tx) => checkCanAddMovablePhoto(tx, movableId))).toEqual({ ok: false, reason: 'retired' });
        expect(await run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId)))).toEqual({ ok: false, reason: 'retired' });
        expect(await count(org, movableId)).toBe(1);
      });

      it('移除被擋，照片還在，仍然讀得到', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const photo = await add(org, movableId);
        await retire(org, movableId);
        expect(await run(org, (tx) => removeMovablePhoto(tx, movableId, photo.id))).toEqual({ ok: false, reason: 'retired' });
        expect(await run(org, (tx) => removeMovablePhoto(tx, movableId, newUlid()))).toEqual({ ok: false, reason: 'not_found' });
        expect(await run(org, (tx) => listMovablePhotos(tx, movableId))).toHaveLength(1);
        expect(await run(org, (tx) => findMovablePhotoFile(tx, movableId, photo.id))).not.toBeNull();
      });

      it('資料庫的觸發器也擋：直接新增與直接刪除都失敗', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const photo = await add(org, movableId);
        await retire(org, movableId);
        await expect(
          run(org, (tx) =>
            tx.query(
              `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name)
               VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'image/jpeg', 10, 'a.jpg')`,
              [newUlid(), movableId, buildObjectKey(org, 'movable', movableId, `${newUlid()}.jpg`), 'a'.repeat(64)],
            ),
          ),
        ).rejects.toThrow(/不再使用的動產不得新增照片/);
        await expect(run(org, (tx) => tx.query(`DELETE FROM org.movable_photos WHERE id = $1`, [photo.id]))).rejects.toThrow(/不再使用的動產不得移除照片/);
        expect(await count(org, movableId)).toBe(1);
      });
    });

    describe('隔離', () => {
      it('別的組織讀不到列表、單張與資料列，結果與沒有照片的動產逐位元相同', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const movableId = await registerMovableIn(orgA);
        const photo = await add(orgA, movableId);
        const emptyMovable = await registerMovableIn(orgA);
        expect(await run(orgB, (tx) => listMovablePhotos(tx, movableId))).toEqual([]);
        expect(await run(orgB, (tx) => findMovablePhotoFile(tx, movableId, photo.id))).toBeNull();
        expect(await run(orgB, (tx) => tx.query('SELECT id FROM org.movable_photos'))).toMatchObject({ rows: [] });
        expect(await run(orgA, (tx) => listMovablePhotos(tx, emptyMovable))).toEqual([]);
      });

      it('在自己的組織替別的組織的動產寫照片，被資料庫擋下', async () => {
        const [orgA, orgB] = await h.createOrgs();
        const movableOfA = await registerMovableIn(orgA);
        await expect(
          run(orgB, (tx) =>
            tx.query(
              `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name)
               VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'image/jpeg', 10, 'a.jpg')`,
              [newUlid(), movableOfA, buildObjectKey(orgB, 'movable', movableOfA, `${newUlid()}.jpg`), 'a'.repeat(64)],
            ),
          ),
        ).rejects.toThrow();
        expect(await count(orgA, movableOfA)).toBe(0);
      });
    });

    describe('稽核', () => {
      it('新增與移除各寫一筆，payload 只放編號與列舉值', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        const photo = await add(org, movableId);
        await run(org, (tx) => removeMovablePhoto(tx, movableId, photo.id));
        const rows = await auditRows(org);
        expect(rows).toEqual([
          { action: 'movable.photo_add', object_id: movableId, payload: { photo_id: photo.id, content_type: 'image/jpeg' } },
          { action: 'movable.photo_remove', object_id: movableId, payload: { photo_id: photo.id } },
        ]);
        expect(JSON.stringify(rows)).not.toContain('a.jpg');
      });

      it('被擋下的新增與移除不寫稽核事件', async () => {
        const [org] = await h.createOrgs();
        const movableId = await registerMovableIn(org);
        await addN(org, movableId, 5);
        await run(org, (tx) => addMovablePhoto(tx, movableId, stored(org, movableId)));
        await run(org, (tx) => removeMovablePhoto(tx, movableId, newUlid()));
        expect((await auditRows(org)).map((r) => r.action)).toEqual(Array(5).fill('movable.photo_add'));
      });
    });
  });
}
