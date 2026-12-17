// 刊登照片並行寫入的測試本體（#866，migration 0300）。PGlite 與真實 PostgreSQL 跑同一組。
// 真實 PostgreSQL 才有兩條連線同時進行，PGlite 依序執行，結論相同。API 的行為在 listing-photos.route.test.ts。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildObjectKey } from '../file-store';
import { MAX_PHOTOS_PER_LISTING } from '../listings/photo-request';
import { addListingPhoto, removeListingPhoto, type StoredListingPhoto } from '../listings/photos';
import { publishListing, unlistListing } from '../listings/repository';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

export interface ListingPhotosEnv {
  withTx: WithTx;
  org: string;
  close(): Promise<void>;
}

export function describeListingPhotos(open: () => Promise<ListingPhotosEnv>): void {
  let env: ListingPhotosEnv;
  beforeAll(async () => {
    env = await open();
  });
  afterAll(() => env?.close());

  const run = <T>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.org }, fn);
  const draft = () =>
    run(async (tx) => {
      const [unitId, propertyId, id] = [newUlid(), newUlid(), newUlid()];
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '照片測試地址']);
      await tx.query("INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '照片', '照片測試地址')", [propertyId, env.org, unitId]);
      await tx.query(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label)
         VALUES ($1, $2, $3, $4, '照片', 10000, 20000, '臺北市', '大安區', '某路', '套房', '屋主自租')`,
        [id, env.org, propertyId, unitId],
      );
      return id;
    });
  const files = (listingId: string): StoredListingPhoto => {
    const file = (size: string) => ({ objectKey: buildObjectKey(env.org, 'listing', listingId, `${newUlid()}-${size}.webp`), sha256: 'a'.repeat(64) });
    return { card: file('card'), full: file('full') };
  };
  const add = (listingId: string) => run((tx) => addListingPhoto(tx, listingId, files(listingId)));
  const publicPhotos = (listingId: string) =>
    env.withTx({ kind: 'control' }, async (tx) => (await tx.query('SELECT 1 FROM control.published_listing_photos WHERE listing_id = $1', [listingId])).rows.length);

  describe('刊登照片的並行寫入', () => {
    it('剩一個空位時同時上傳三張，只有一張成功', async () => {
      const id = await draft();
      for (let i = 1; i < MAX_PHOTOS_PER_LISTING; i += 1) await add(id);
      const results = await Promise.all([add(id), add(id), add(id)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'too_many' }, { ok: false, reason: 'too_many' }]);
    });

    it('移除照片和發布同時發生，前台都不會留下已移除的照片', async () => {
      const id = await draft();
      for (let i = 0; i < 8; i += 1) {
        const added = await add(id);
        if (!added.ok) throw new Error(added.reason);
        await Promise.all([run((tx) => removeListingPhoto(tx, id, added.id)), run((tx) => publishListing(tx, id, { sourceCaseId: null, listerLabel: null, brokerEmploymentId: null }))]);
        expect(await publicPhotos(id)).toBe(0);
        await run((tx) => unlistListing(tx, id, 'manual'));
      }
    });

    it('檔案位置不在這筆刊登的路徑下時，資料庫拒絕', async () => {
      const [id, other] = [await draft(), await draft()];
      await expect(run((tx) => addListingPhoto(tx, id, files(other)))).rejects.toThrow(/listing_photos_key_prefix/);
    });
  });
}
