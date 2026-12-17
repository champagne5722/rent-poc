// 大概位置的測試本體（#820）。PGlite 與真實 PostgreSQL 跑同一組，做法與 rls-catalog-suite.ts 相同。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

export interface ListingLocationEnv {
  withTx: WithTx;
  orgA: string;
  orgB: string;
  close(): Promise<void>;
}

interface Point {
  lat: number;
  lng: number;
}

/** 球面距離（公尺），半徑 6371008.8。和資料庫算偏移的公式無關，當獨立的尺。 */
function metres(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

async function insertListing(tx: OrgTx, orgId: string, at: Point | null): Promise<string> {
  const [unitId, propertyId, id] = [newUlid(), newUlid(), newUlid()];
  await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), unitId, '大概位置測試地址']);
  await tx.query("INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '大概位置', '大概位置測試地址')", [propertyId, orgId, unitId]);
  await tx.query(
    `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type,
       lister_label, status, published_at, marked_lat, marked_lng)
     VALUES ($1, $2, $3, $4, '大概位置', 10000, 20000, '臺北市', '大安區', '某路', '套房', '屋主自租', 'published', now(), $5, $6)`,
    [id, orgId, propertyId, unitId, at?.lat ?? null, at?.lng ?? null],
  );
  return id;
}

export function describeListingLocation(open: () => Promise<ListingLocationEnv>): void {
  let env: ListingLocationEnv;
  beforeAll(async () => {
    env = await open();
  });
  afterAll(() => env?.close());

  const org = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId }, fn);
  const approx = (id: string) =>
    env.withTx({ kind: 'control' }, async (tx) => {
      const { rows } = await tx.query<{ lat: number; lng: number }>(
        'SELECT approx_lat AS lat, approx_lng AS lng FROM control.published_listings WHERE listing_id = $1',
        [id],
      );
      return rows[0];
    });
  const publishAt = async (orgId: string, at: Point | null) => approx(await org(orgId, (tx) => insertListing(tx, orgId, at)));
  // 小格中央附近的點，加減十幾公尺仍在同一格
  const inCell = (row: number, col: number, dLat = 0.5, dLng = 0.5): Point => ({ lat: (55600 + row + dLat) * 0.00045, lng: (243000 + col + dLng) * 0.0005 });
  const offset = (from: Point, to: Point) => ({ lat: to.lat - from.lat, lng: to.lng - from.lng });
  const sameOffset = (a: Point, b: Point) => Math.abs(a.lat - b.lat) < 2.1e-5 && Math.abs(a.lng - b.lng) < 2.1e-5;

  describe('大概位置', () => {
    it('每一筆都在原位置 200 公尺內，小數 5 位，而且在圓內均勻分布', async () => {
      const id = await org(env.orgA, (tx) => insertListing(tx, env.orgA, inCell(0, 0)));
      const samples: { distance: number; east: boolean; north: boolean }[] = [];
      for (let i = 0; i < 600; i += 1) {
        const at = inCell(i * 3, i % 13, (i % 10) / 10 + 0.05, (i % 7) / 7 + 0.05);
        await org(env.orgA, (tx) => tx.query('UPDATE org.listings SET marked_lat = $2, marked_lng = $3 WHERE id = $1', [id, at.lat, at.lng]));
        const to = await approx(id);
        expect(Number(to.lat.toFixed(5))).toBe(to.lat);
        expect(Number(to.lng.toFixed(5))).toBe(to.lng);
        samples.push({ distance: metres(at, to), east: to.lng > at.lng, north: to.lat > at.lat });
      }
      expect(Math.max(...samples.map((s) => s.distance))).toBeLessThanOrEqual(200);
      // 圓內均勻：半徑一半以內佔面積的四分之一，所以約四分之一的點。集中在圓心時會遠高於這個比例。600 筆的標準差約 1.8%
      const share = (f: (s: (typeof samples)[number]) => boolean) => samples.filter(f).length / samples.length;
      expect(share((s) => s.distance <= 100)).toBeGreaterThan(0.16);
      expect(share((s) => s.distance <= 100)).toBeLessThan(0.34);
      expect(share((s) => s.east)).toBeGreaterThan(0.39);
      expect(share((s) => s.east)).toBeLessThan(0.61);
      expect(share((s) => s.north)).toBeGreaterThan(0.39);
      expect(share((s) => s.north)).toBeLessThan(0.61);
    }, 60_000);

    it('同一位置重算、下架再發布，都是同一個大概位置', async () => {
      const at = inCell(20, 20);
      const id = await org(env.orgA, (tx) => insertListing(tx, env.orgA, at));
      const first = await approx(id);
      await org(env.orgA, (tx) => tx.query("UPDATE org.listings SET title = '改標題' WHERE id = $1", [id]));
      expect(await approx(id)).toEqual(first);
      await org(env.orgA, (tx) => tx.query("UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'manual' WHERE id = $1", [id]));
      expect(await approx(id)).toBeUndefined();
      await org(env.orgA, (tx) => tx.query("UPDATE org.listings SET status = 'published', unlisted_at = NULL, unlisted_reason = NULL WHERE id = $1", [id]));
      expect(await approx(id)).toEqual(first);
    });

    it('同一個組織在同一小格的不同租屋，偏移量相同，不能用平均推回原位置', async () => {
      const [a, b] = [inCell(40, 40, 0.2, 0.2), inCell(40, 40, 0.8, 0.7)];
      expect(sameOffset(offset(a, await publishAt(env.orgA, a)), offset(b, await publishAt(env.orgA, b)))).toBe(true);
    });

    it('別的組織在同一小格的偏移量不同：不能用自己的刊登試出別人的偏移量', async () => {
      const cells = [0, 1, 2, 3].map((n) => inCell(60 + n, 60));
      const same = [];
      for (const at of cells) same.push(sameOffset(offset(at, await publishAt(env.orgA, at)), offset(at, await publishAt(env.orgB, at))));
      expect(same).toEqual([false, false, false, false]);
    });

    it('沒有位置的刊登，大概位置是空值', async () => {
      expect(await publishAt(env.orgA, null)).toEqual({ lat: null, lng: null });
    });

    it('應用程式角色讀不到密值，也不能執行算偏移的函式', async () => {
      const attempt = (sql: string) => org(env.orgA, (tx) => tx.query(sql));
      await expect(attempt('SELECT secret FROM control.listing_location_secret')).rejects.toThrow(/permission denied/);
      await expect(attempt(`SELECT * FROM control.approx_listing_location('${env.orgB}', 25.03, 121.54)`)).rejects.toThrow(/permission denied/);
    });

    it('只有緯度，或位置在臺灣以外時，資料庫拒絕', async () => {
      const put = (lat: number | null, lng: number | null) => org(env.orgA, (tx) => insertListing(tx, env.orgA, { lat, lng } as Point));
      await expect(put(25.03, null)).rejects.toThrow(/listings_marked_location/);
      await expect(put(35.68, 139.76)).rejects.toThrow(/listings_marked_location/);
    });
  });
}
