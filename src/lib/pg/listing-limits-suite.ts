// 刊登的資料庫限制（ADR-0101 決議 1、6，ADR-0111 決議 3）的測試本體。PGlite 與真實 PostgreSQL 跑同一組。
// 直接下 SQL：證明不靠應用程式的檢查，資料庫自己就擋得住。
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from './ulid';
import type { OrgTx, WithTx } from './with-tx';

export interface ListingLimitsEnv {
  withTx: WithTx;
  orgA: string;
  orgB: string;
  close(): Promise<void>;
}

interface Target {
  unitId: string;
  propertyId: string;
}

export function describeListingLimits(open: () => Promise<ListingLimitsEnv>): void {
  let env: ListingLimitsEnv;
  beforeAll(async () => {
    env = await open();
  });
  afterAll(() => env?.close());

  const org = <T>(fn: (tx: OrgTx) => Promise<T>) => env.withTx({ kind: 'org', orgId: env.orgA }, fn);

  async function newTarget(): Promise<Target> {
    const target = { unitId: newUlid(), propertyId: newUlid() };
    await org(async (tx) => {
      await tx.query('SELECT * FROM registry.create_pending_anchor($1, $2, $3)', [newUlid(), target.unitId, '刊登限制測試地址']);
      await tx.query("INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '刊登限制', '刊登限制測試地址')", [target.propertyId, env.orgA, target.unitId]);
    });
    return target;
  }

  async function insertListing(at: Target, over: { status?: 'draft' | 'published'; rent?: number; deposit?: number } = {}): Promise<string> {
    const id = newUlid();
    await org((tx) =>
      tx.query(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label, status, published_at)
         VALUES ($1, $2, $3, $4, '刊登限制', $5, $6, '臺北市', '大安區', '某路', '套房', '屋主自租', $7, CASE WHEN $7 = 'published' THEN now() END)`,
        [id, env.orgA, at.propertyId, at.unitId, over.rent ?? 10000, over.deposit ?? 20000, over.status ?? 'draft'],
      ),
    );
    return id;
  }
  const publish = (id: string) => org((tx) => tx.query(`UPDATE org.listings SET status = 'published', published_at = now(), unlisted_at = NULL, unlisted_reason = NULL WHERE id = $1`, [id]));
  const unlist = (id: string) => org((tx) => tx.query(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'manual' WHERE id = $1`, [id]));
  const codeOf = (run: Promise<unknown>) => run.then(() => null, (e: { code?: string; constraint?: string }) => ({ code: e.code, constraint: e.constraint }));

  describe('一個租賃單位同時只有一筆刊登中', () => {
    const taken = { code: '23505', constraint: 'listings_one_published_per_unit' };

    it('已有刊登中的：再新增一筆刊登中、把草稿改成刊登中，都被擋下', async () => {
      const target = await newTarget();
      await insertListing(target, { status: 'published' });
      expect(await codeOf(insertListing(target, { status: 'published' }))).toEqual(taken);
      const draft = await insertListing(target);
      expect(await codeOf(publish(draft))).toEqual(taken);
    });

    it('草稿與已下架的不佔位置：下架之後，別的草稿能刊登；原本那一筆不能同時再上架', async () => {
      const target = await newTarget();
      const first = await insertListing(target, { status: 'published' });
      const second = await insertListing(target);
      await unlist(first);
      await publish(second);
      expect(await codeOf(publish(first))).toEqual(taken);
    });

    it('不同的租賃單位互不影響', async () => {
      await insertListing(await newTarget(), { status: 'published' });
      expect(await codeOf(insertListing(await newTarget(), { status: 'published' }))).toBeNull();
    });
  });

  describe('押金不得超過兩個月租金', () => {
    const overCap = { code: '23514', constraint: 'listings_deposit_cap' };

    it('剛好兩個月可以，多一元被擋下，草稿與刊登中都一樣', async () => {
      const target = await newTarget();
      expect(await codeOf(insertListing(target, { rent: 15000, deposit: 30000 }))).toBeNull();
      expect(await codeOf(insertListing(target, { rent: 15000, deposit: 30001 }))).toEqual(overCap);
      expect(await codeOf(insertListing(target, { rent: 15000, deposit: 30001, status: 'published' }))).toEqual(overCap);
    });

    it('之後單獨調高押金或調低租金，超過上限也被擋下', async () => {
      const id = await insertListing(await newTarget(), { rent: 15000, deposit: 30000, status: 'published' });
      expect(await codeOf(org((tx) => tx.query('UPDATE org.listings SET deposit = 30001 WHERE id = $1', [id])))).toEqual(overCap);
      expect(await codeOf(org((tx) => tx.query('UPDATE org.listings SET rent = 14999 WHERE id = $1', [id])))).toEqual(overCap);
    });
  });
}
