import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { Actor, MovableEnv } from '@/lib/movables/movable-test-env';
import { listHostedListings, getHostedListing } from './hosted-read';

// 屋主唯讀業者在自己物件上的刊登（#1024）。入口是定義者函式 registry.owner_visible_listings，
// 判斷函式只有 registry.listing_viewer_is_owner 一個，列表與詳情都經過它。安全相關：跨組織讀取。
// PGlite 與真實 PostgreSQL 共用這一份。每個判定條件各有一個不成立的案例，結果與沒有刊登相同。

interface Seeded {
  unitId: string;
  requestId: string;
  caseId: string;
  listingId: string;
}

export function describeHostedListingRead(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const host = () => env.practice.orgId;
    const inHost = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => env.ownerQuery<T>(sql, params, host());

    /** 業者在屋主的租賃單位上，憑一件案件建立一筆刊登。 */
    async function seed(options: { status?: 'draft' | 'published' | 'unlisted'; caseKind?: 'master_lease' | 'letting_mandate' | 'management'; withRequest?: boolean; unitId?: string } = {}): Promise<Seeded> {
      const unitId = options.unitId ?? (await env.ownerUnit()).unitId;
      const caseKind = options.caseKind ?? 'master_lease';
      const requestId =
        options.withRequest === false
          ? null
          : await env.kit.seedRequest('accepted', [unitId], { kind: caseKind === 'letting_mandate' ? 'letting_mandate' : caseKind === 'management' ? 'management' : 'master_lease' });
      const caseId = await env.kit.seedCase(requestId, unitId, { caseKind, state: 'draft' });
      const existing = await inHost<{ id: string }>(`SELECT id FROM org.properties WHERE rental_unit_id = $1`, [unitId]);
      const propertyId = existing[0]?.id ?? newUlid();
      if (!existing[0]) await inHost(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '業者的物件列', '台北市大安區某路 1 號')`, [propertyId, host(), unitId]);
      const listingId = newUlid();
      await inHost(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, description, rent, deposit, city, district, public_address, property_type, lister_label, source_case_id)
         VALUES ($1, $2, $3, $4, '業者的刊登', '業者的說明', 25000, 50000, '臺北市', '大安區', '某路', '公寓', '甲業者有限公司', $5)`,
        [listingId, host(), propertyId, unitId, caseId],
      );
      const status = options.status ?? 'published';
      if (status === 'published') await inHost(`UPDATE org.listings SET status = 'published', published_at = now() WHERE id = $1`, [listingId]);
      if (status === 'unlisted') await inHost(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'manual' WHERE id = $1`, [listingId]);
      return { unitId, requestId: requestId ?? '', caseId, listingId };
    }
    const addMember = (caseId: string, partyId: string, relation: string) =>
      inHost(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation) VALUES ($1, $2, $3, $4, $5)`, [newUlid(), host(), caseId, partyId, relation]);

    const listAs = (actor: Actor, unitId: string) => env.as(actor, (tx) => listHostedListings(tx, unitId));
    const detailAs = (actor: Actor, unitId: string, id: string) => env.as(actor, (tx) => getHostedListing(tx, unitId, id));

    describe('判斷函式 registry.listing_viewer_is_owner', () => {
      const isOwner = async (viewerOrg: string, viewerParty: string, listingOrg: string, caseId: string | null) =>
        (await env.ownerQuery<{ r: boolean }>('SELECT registry.listing_viewer_is_owner($1, $2, $3, $4) AS r', [viewerOrg, viewerParty, listingOrg, caseId]))[0].r;

      it('刊登者自己的組織不是屋主，不看案件', async () => {
        const s = await seed();
        expect(await isOwner(host(), env.practice.partyId, host(), s.caseId)).toBe(false);
        expect(await isOwner(host(), env.practice.partyId, host(), null)).toBe(false);
      });
      it('申請由屋主的組織送出的案件：屋主的組織是屋主', async () => {
        const s = await seed();
        expect(await isOwner(env.owner.orgId, newUlid(), host(), s.caseId)).toBe(true);
      });
      it('沒有申請的委託租賃案件：案件的 mandator 成員是屋主，沒有成員關係不是', async () => {
        const t = await seed({ withRequest: false, caseKind: 'letting_mandate' });
        expect(await isOwner(env.owner.orgId, env.owner.partyId, host(), t.caseId)).toBe(false);
        await addMember(t.caseId, env.owner.partyId, 'mandator');
        expect(await isOwner(env.owner.orgId, env.owner.partyId, host(), t.caseId)).toBe(true);
      });
      it('沒有申請的包租案件：出租人分不出是屋主還是業者的人，照員工關係處理，不是刊登者組織的成員就不算屋主（migration 0610）', async () => {
        const s = await seed({ withRequest: false });
        await addMember(s.caseId, env.owner.partyId, 'lessor');
        expect(await isOwner(env.owner.orgId, env.owner.partyId, host(), s.caseId)).toBe(false);
      });
      it('兩條路徑的時間條件一致：案件已結束、成員關係已結束，都照樣是屋主', async () => {
        const s = await seed();
        await env.kit.setCaseState(host(), s.caseId, 'closed');
        expect(await isOwner(env.owner.orgId, newUlid(), host(), s.caseId)).toBe(true);
        const t = await seed({ withRequest: false, caseKind: 'letting_mandate' });
        await addMember(t.caseId, env.owner.partyId, 'mandator');
        await env.kit.setCaseState(host(), t.caseId, 'terminated');
        await inHost(`UPDATE org.case_members SET valid_period = tstzrange(now() - interval '2 day', now() - interval '1 day', '[)') WHERE case_id = $1`, [t.caseId]);
        expect(await isOwner(env.owner.orgId, env.owner.partyId, host(), t.caseId)).toBe(true);
      });
      it('承租人、經紀人等其他關係不是屋主', async () => {
        const s = await seed({ withRequest: false });
        await addMember(s.caseId, env.owner.partyId, 'lessee');
        expect(await isOwner(env.owner.orgId, env.owner.partyId, host(), s.caseId)).toBe(false);
      });
      it('沒有來源案件的刊登，別的組織不是屋主', async () => {
        expect(await isOwner(env.owner.orgId, env.owner.partyId, host(), null)).toBe(false);
      });
      it('無關的組織不是屋主', async () => {
        const s = await seed();
        expect(await isOwner(env.stranger.orgId, env.stranger.partyId, host(), s.caseId)).toBe(false);
      });
    });

    describe('照片（#1111）', () => {
      const addPhoto = (listingId: string, position: number) => {
        const id = newUlid();
        const key = (size: string) => `org/${host()}/listing/${listingId}/${id}-${size}.webp`;
        return inHost(
          `INSERT INTO org.listing_photos (id, org_id, listing_id, position, card_key, card_sha256, full_key, full_sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, host(), listingId, position, key('card'), 'a'.repeat(64), key('full'), 'b'.repeat(64)],
        ).then(() => id);
      };

      it('公開中的刊登帶照片編號，順序同前台（封面在前）；沒有照片是空陣列', async () => {
        const s = await seed();
        expect((await listAs(env.owner, s.unitId))[0]!.photoIds).toEqual([]);
        const second = await addPhoto(s.listingId, 2);
        const cover = await addPhoto(s.listingId, 1);
        const list = await listAs(env.owner, s.unitId);
        expect(list[0]!.photoIds).toEqual([cover, second]);
        expect((await detailAs(env.owner, s.unitId, s.listingId))!.photoIds).toEqual([cover, second]);
      });

      it('已下架的刊登照片編號是空陣列（下架後的照片由 #1151 的讀取函式處理）', async () => {
        const s = await seed();
        await addPhoto(s.listingId, 1);
        await inHost(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'manual' WHERE id = $1`, [s.listingId]);
        expect((await listAs(env.owner, s.unitId))[0]).toMatchObject({ status: 'unlisted', photoIds: [] });
      });

      it('照片編號只跟自己的刊登走，不會混到別的租賃單位的刊登', async () => {
        const a = await seed();
        const b = await seed();
        const pa = await addPhoto(a.listingId, 1);
        const pb = await addPhoto(b.listingId, 1);
        expect((await listAs(env.owner, a.unitId))[0]!.photoIds).toEqual([pa]);
        expect((await listAs(env.owner, b.unitId))[0]!.photoIds).toEqual([pb]);
      });
    });

    describe('列表與詳情', () => {
      it('屋主讀得到業者憑包租案件的刊登，只有公開欄位', async () => {
        const s = await seed();
        const list = await listAs(env.owner, s.unitId);
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ id: s.listingId, status: 'published', title: '業者的刊登', rent: 25000, listerLabel: '甲業者有限公司', sourceCaseKind: 'master_lease' });
        const text = JSON.stringify(list);
        for (const hidden of [s.caseId, s.requestId, host()]) expect(text).not.toContain(hidden);
        expect(await detailAs(env.owner, s.unitId, s.listingId)).toEqual(list[0]);
      });
      it('委託租賃案件的刊登也讀得到；已下架的保留，草稿看不到', async () => {
        const unit = (await env.ownerUnit()).unitId;
        const a = await seed({ unitId: unit, caseKind: 'letting_mandate', status: 'unlisted' });
        const b = await seed({ unitId: unit, status: 'draft' });
        const list = await listAs(env.owner, unit);
        expect(list.map((l) => l.id)).toEqual([a.listingId]);
        expect(await detailAs(env.owner, unit, b.listingId)).toBeNull();
      });
      it('沒有申請的委託租賃案件：屋主是案件成員（委託人）才讀得到', async () => {
        const s = await seed({ withRequest: false, caseKind: 'letting_mandate' });
        expect(await listAs(env.owner, s.unitId)).toEqual([]);
        await addMember(s.caseId, env.owner.partyId, 'mandator');
        expect(await listAs(env.owner, s.unitId)).toHaveLength(1);
      });
      it('不相關的組織讀不到，列表與詳情都是空，與沒有刊登相同', async () => {
        const s = await seed();
        expect(await listAs(env.stranger, s.unitId)).toEqual([]);
        expect(await detailAs(env.stranger, s.unitId, s.listingId)).toBeNull();
        expect(await detailAs(env.owner, s.unitId, newUlid())).toBeNull();
      });
      it('刊登者自己的組織用這個入口也是零列（自己的刊登走自己的 API）', async () => {
        const s = await seed();
        expect(await listAs(env.practice, s.unitId)).toEqual([]);
      });
      it('別的租賃單位的刊登不會混進來', async () => {
        const a = await seed();
        const b = await seed();
        expect((await listAs(env.owner, a.unitId)).map((l) => l.id)).toEqual([a.listingId]);
        expect(await detailAs(env.owner, a.unitId, b.listingId)).toBeNull();
      });
      it('委託管理案件不是刊登的來源，這類刊登不算', async () => {
        const s = await seed({ caseKind: 'management' });
        expect(await listAs(env.owner, s.unitId)).toEqual([]);
      });
      it('第三個組織在同一個租賃單位上也有物件：列表與詳情都是空的', async () => {
        const s = await seed();
        const third = await env.newOrg();
        await env.ownerQuery(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '第三組織的物件列', '台北市大安區某路 1 號')`, [newUlid(), third.orgId, s.unitId], third.orgId);
        expect(await listAs(third, s.unitId)).toEqual([]);
        expect(await detailAs(third, s.unitId, s.listingId)).toBeNull();
      });
      it('屋主與案件結束：案件結束後仍讀得到該單位的已下架刊登', async () => {
        const s = await seed({ status: 'unlisted' });
        await env.kit.setCaseState(host(), s.caseId, 'closed');
        expect((await listAs(env.owner, s.unitId)).map((l) => l.id)).toEqual([s.listingId]);
      });
      it('函式結束後組織脈絡還原', async () => {
        const s = await seed();
        const org = await env.as(env.owner, async (tx) => {
          await listHostedListings(tx, s.unitId);
          return (await tx.query<{ o: string }>(`SELECT current_setting('app.org_id', true) AS o`)).rows[0].o;
        });
        expect(org).toBe(env.owner.orgId);
      });
    });
  });
}
