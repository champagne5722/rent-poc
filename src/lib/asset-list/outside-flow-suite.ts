import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, MovableEnv } from '@/lib/movables/movable-test-env';
import { newUlid } from '@/lib/pg/ulid';
import { readOutsideFlow } from './outside-flow';

// 別的組織造成的流動狀況（#1114）。入口是定義者函式 registry.unit_outside_flow，只回狀態碼：
//   rented  租賃單位上有別人的租賃案件或包租案件生效中或退租中（不說是哪一種、哪一件、誰的、什麼期間）
//   listed  租賃單位上有屋主自己公開中的刊登
// 只有呼叫者組織持有（org_holds_unit）的單位讀得到；讀不到、不存在與沒有狀況，回應都是沒有那一列。
// PGlite 與真實 PostgreSQL 共用這一份。安全相關：跨組織讀取。

type HostKind = 'lease' | 'master_lease';

export function describeOutsideFlow(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    /** 屋主的新租賃單位；業者（env.practice）預設有一份有效的委託管理申請。 */
    async function unit(options: { delegated?: boolean } = {}): Promise<{ unitId: string; propertyId: string; requestId: string | null }> {
      const u = await env.ownerUnit();
      const requestId = options.delegated === false ? null : await env.kit.seedRequest('accepted', [u.unitId], { kind: 'management' });
      return { unitId: u.unitId, propertyId: u.propertyId, requestId };
    }
    const caseOn = (unitId: string, orgId: string, caseKind: HostKind, state: string) => env.kit.seedCase(null, unitId, { caseKind, orgId, state });
    async function publishOwnerListing(unitId: string, propertyId: string, status: 'draft' | 'published' | 'unlisted' = 'published') {
      const id = newUlid();
      await env.ownerQuery(
        `INSERT INTO org.listings (id, org_id, property_id, rental_unit_id, title, rent, deposit, city, district, public_address, property_type, lister_label)
         VALUES ($1, $2, $3, $4, '屋主的刊登', 25000, 50000, '臺北市', '大安區', '某路', '公寓', '屋主')`,
        [id, env.owner.orgId, propertyId, unitId],
        env.owner.orgId,
      );
      if (status === 'published') await env.ownerQuery(`UPDATE org.listings SET status = 'published', published_at = now() WHERE id = $1`, [id], env.owner.orgId);
      if (status === 'unlisted') {
        await env.ownerQuery(`UPDATE org.listings SET status = 'published', published_at = now() WHERE id = $1`, [id], env.owner.orgId);
        await env.ownerQuery(`UPDATE org.listings SET status = 'unlisted', unlisted_at = now(), unlisted_reason = 'manual' WHERE id = $1`, [id], env.owner.orgId);
      }
      return id;
    }
    const flowAs = (actor: Actor, unitIds: string[]) => env.as(actor, (tx) => readOutsideFlow(tx, unitIds));
    const codeAs = async (actor: Actor, unitId: string) => (await flowAs(actor, [unitId])).get(unitId) ?? null;

    describe('已出租（rented）：別的組織的租賃案件或包租案件生效中或退租中', () => {
      it.each([
        ['屋主主辦的租賃案件生效中', 'lease', 'active'],
        ['屋主主辦的租賃案件退租中', 'lease', 'move_out'],
      ] as const)('%s：受委託的業者讀到 rented', async (_name, kind, state) => {
        const u = await unit();
        await caseOn(u.unitId, env.owner.orgId, kind, state);
        expect(await codeAs(env.practice, u.unitId)).toBe('rented');
      });

      it.each(['active', 'move_out'])('別家業者主辦的包租案件%s：受委託的業者讀到 rented', async (state) => {
        const u = await unit();
        const other = await env.newOrg();
        await caseOn(u.unitId, other.orgId, 'master_lease', state);
        expect(await codeAs(env.practice, u.unitId)).toBe('rented');
      });

      it('別家業者主辦的租賃案件生效中：受委託的業者讀到 rented', async () => {
        const u = await unit();
        const other = await env.newOrg();
        await caseOn(u.unitId, other.orgId, 'lease', 'active');
        expect(await codeAs(env.practice, u.unitId)).toBe('rented');
      });

      it.each(['draft', 'signing', 'settling', 'closed', 'aborted'])('租賃案件只在 %s：不算已出租', async (state) => {
        const u = await unit();
        await caseOn(u.unitId, env.owner.orgId, 'lease', state);
        expect(await codeAs(env.practice, u.unitId)).toBeNull();
      });

      it.each(['draft', 'signing'])('包租案件只在 %s：別人的草稿與簽署中不算已出租', async (state) => {
        const u = await unit();
        const other = await env.newOrg();
        await caseOn(u.unitId, other.orgId, 'master_lease', state);
        expect(await codeAs(env.practice, u.unitId)).toBeNull();
      });

      it('委託管理案件生效中不算已出租（出租的是租賃與包租）', async () => {
        const u = await unit();
        const other = await env.newOrg();
        await env.kit.seedCase(null, u.unitId, { caseKind: 'management', orgId: other.orgId, state: 'active' });
        expect(await codeAs(env.practice, u.unitId)).toBeNull();
      });

      it('呼叫者自己主辦的案件不在這裡（自己的案件由案件讀取推導）', async () => {
        const u = await unit();
        await caseOn(u.unitId, env.practice.orgId, 'lease', 'active');
        expect(await codeAs(env.practice, u.unitId)).toBeNull();
      });

      // #1323：承租單位的包租業者自己的包租案件不產生 rented，所以不會蓋掉他自己的「待轉租」與「招租中」；
      // 屋主與受委託招租的另一家業者讀到 rented，看到「出租中」
      it.each(['active', 'move_out'])('呼叫者自己主辦的包租案件%s：不在這裡，不蓋掉包租業者自己的待轉租與招租中', async (state) => {
        const u = await unit();
        await caseOn(u.unitId, env.practice.orgId, 'master_lease', state);
        expect(await codeAs(env.practice, u.unitId)).toBeNull();
      });

      it('包租業者主辦的包租案件生效中：屋主讀到 rented', async () => {
        const u = await unit();
        await caseOn(u.unitId, env.practice.orgId, 'master_lease', 'active');
        expect(await codeAs(env.owner, u.unitId)).toBe('rented');
      });
    });

    describe('招租中（listed）：屋主自己公開中的刊登', () => {
      it('屋主有公開中的刊登：受委託的業者讀到 listed', async () => {
        const u = await unit();
        await publishOwnerListing(u.unitId, u.propertyId);
        expect(await codeAs(env.practice, u.unitId)).toBe('listed');
      });

      it('草稿與已下架的刊登讀不到', async () => {
        const draft = await unit();
        await publishOwnerListing(draft.unitId, draft.propertyId, 'draft');
        expect(await codeAs(env.practice, draft.unitId)).toBeNull();
        const unlisted = await unit();
        await publishOwnerListing(unlisted.unitId, unlisted.propertyId, 'unlisted');
        expect(await codeAs(env.practice, unlisted.unitId)).toBeNull();
      });

      it('業者憑案件刊登的不是屋主的刊登：不讀', async () => {
        const u = await unit();
        // 別家業者憑自己的案件刊登：路由的來源案件不是空值，不算屋主的刊登
        const other = await env.newOrg();
        const caseId = await caseOn(u.unitId, other.orgId, 'master_lease', 'draft');
        const id = newUlid();
        await env.ownerQuery(
          `INSERT INTO control.published_listings (listing_id, title, description, rent, deposit, management_fee, city, district, public_address, property_type, lister_label, published_at, approx_lat, approx_lng, equipment)
           VALUES ($1, '業者刊登', '', 1, 1, 0, '臺北市', '大安區', '某路', '公寓', '甲業者', now(), 25.0, 121.5, '[]'::jsonb)`,
          [id],
        );
        await env.ownerQuery(`INSERT INTO control.published_listing_routes (listing_id, org_id, rental_unit_id, source_case_id) VALUES ($1, $2, $3, $4)`, [id, other.orgId, u.unitId, caseId]);
        expect(await codeAs(env.practice, u.unitId)).toBeNull();
      });

      it('屋主的刊登與已出租同時存在：只回 rented', async () => {
        const u = await unit();
        const other = await env.newOrg();
        await caseOn(u.unitId, other.orgId, 'master_lease', 'active');
        // 案件狀態改變時屋主的刊登會被下架，所以先有案件、再發布刊登，驗證兩者並存時的優先順序
        await publishOwnerListing(u.unitId, u.propertyId);
        expect(await codeAs(env.practice, u.unitId)).toBe('rented');
      });
    });

    describe('讀不到的情況：與沒有狀況的回應相同（沒有那一列）', () => {
      async function rentedUnit(options: { delegated?: boolean } = {}) {
        const u = await unit(options);
        await caseOn(u.unitId, env.owner.orgId, 'lease', 'active');
        return u;
      }

      it('沒有委託：業者讀不到', async () => {
        const u = await rentedUnit({ delegated: false });
        expect(await flowAs(env.practice, [u.unitId])).toEqual(new Map());
      });

      it('委託已結束：業者讀不到', async () => {
        const u = await rentedUnit();
        await env.kit.endRequest(u.requestId!);
        expect(await flowAs(env.practice, [u.unitId])).toEqual(new Map());
      });

      it('不相關的組織讀不到', async () => {
        const u = await rentedUnit();
        expect(await flowAs(env.stranger, [u.unitId])).toEqual(new Map());
      });

      it('別人的案件只在草稿或簽署中、單位上沒有其他狀況：讀不到，與沒有案件相同', async () => {
        const u = await unit();
        await caseOn(u.unitId, env.owner.orgId, 'lease', 'signing');
        const none = await unit();
        expect(await flowAs(env.practice, [u.unitId, none.unitId])).toEqual(new Map());
      });

      it('不存在的單位與讀不到的單位，回應相同', async () => {
        const u = await rentedUnit({ delegated: false });
        const rowsOf = (ids: string[]) => env.as(env.practice, (tx) => tx.query(`SELECT * FROM registry.unit_outside_flow($1::text[])`, [ids]).then((r) => r.rows));
        expect(await rowsOf([u.unitId])).toEqual(await rowsOf([newUlid()]));
        expect(await rowsOf([u.unitId])).toEqual([]);
      });

      it('空清單與沒有組織脈絡回零列', async () => {
        const u = await rentedUnit();
        expect(await flowAs(env.practice, [])).toEqual(new Map());
        expect(await env.ownerQuery(`SELECT * FROM registry.unit_outside_flow($1::text[])`, [[u.unitId]])).toEqual([]);
      });
    });

    describe('回應內容只有單位編號與狀態碼', () => {
      it('欄位固定是 unit_id 與 code；內容沒有案件編號、組織、姓名、期間與金額', async () => {
        const u = await unit();
        const other = await env.newOrg();
        const caseId = await caseOn(u.unitId, other.orgId, 'master_lease', 'active');
        const rows = await env.as(env.practice, (tx) => tx.query<Record<string, unknown>>(`SELECT * FROM registry.unit_outside_flow($1::text[])`, [[u.unitId]]).then((r) => r.rows));
        expect(rows).toEqual([{ unit_id: u.unitId, code: 'rented' }]);
        const text = JSON.stringify(rows);
        for (const secret of [caseId, other.orgId, env.owner.orgId, env.practice.orgId, '王大明', '王先生', '甲業者', '測試案件', 'master_lease', 'active']) {
          expect(text, `回應不得含 ${secret}`).not.toContain(secret);
        }
        expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
      });

      it('租賃與包租的回應逐位元相同（不說是哪一種）', async () => {
        const a = await unit();
        await caseOn(a.unitId, env.owner.orgId, 'lease', 'active');
        const b = await unit();
        const other = await env.newOrg();
        await caseOn(b.unitId, other.orgId, 'master_lease', 'move_out');
        const codeOnly = async (id: string) => (await env.as(env.practice, (tx) => tx.query<{ code: string }>(`SELECT code FROM registry.unit_outside_flow($1::text[])`, [[id]]).then((r) => r.rows)))[0];
        expect(await codeOnly(a.unitId)).toEqual(await codeOnly(b.unitId));
      });
    });

    it('一次問多個單位：只回有狀況而且讀得到的單位', async () => {
      const rented = await unit();
      await caseOn(rented.unitId, env.owner.orgId, 'lease', 'active');
      const listed = await unit();
      await publishOwnerListing(listed.unitId, listed.propertyId);
      const idle = await unit();
      const hidden = await unit({ delegated: false });
      await caseOn(hidden.unitId, env.owner.orgId, 'lease', 'active');
      const result = await flowAs(env.practice, [rented.unitId, listed.unitId, idle.unitId, hidden.unitId, newUlid()]);
      expect(result).toEqual(
        new Map([
          [rented.unitId, 'rented'],
          [listed.unitId, 'listed'],
        ]),
      );
    });
  });
}
