import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import { defaultDeclaration, recordDeclaration } from '@/lib/third-party-declarations/test-kit';
import { createTitleholder } from '@/lib/titleholders/test-kit';
import type { Actor, MovableEnv } from './movable-test-env';
import { countAssets, listAssets, replaceMovableHoldings, retireMovable, type AssetFilter } from './index';

// 資產清冊的讀取入口（#514，規格 #461）的測試本體。

export function describeAssetInventory(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const read = (actor: Actor, filter?: AssetFilter) => env.as(actor, (tx) => listAssets(tx, filter));
    const refs = async (actor: Actor, filter?: AssetFilter) => (await read(actor, filter)).map((a) => [a.assetType, a.assetId]);
    const unitOf = (actor: Actor) => env.kit.seedUnit({ established: true, ownerHolds: true }, actor.orgId, actor.partyId);

    it('兩種類型都回傳，用資產類型加資產編號指稱；物件帶地址與租賃單位，動產帶類別與租賃單位的名稱', async () => {
      const org = await env.newOrg();
      const unit = await unitOf(org);
      const m = await env.register(org, '冷氣', { name: '大金', quantity: 2, rentalUnitId: unit.unitId });
      const loose = await env.register(org, '床', { locationNote: '倉庫' });
      const assets = await read(org);
      expect(assets).toEqual([
        {
          assetType: 'property', assetId: unit.anchorId, assetClass: 'real_estate', displayName: '屋主的自訂名稱', locationSummary: '台北市大安區某路 1 號',
          holders: [{ name: '王○明', mode: null, share_num: null, share_den: null, is_presumed: false }], unconfirmed: false, usageStatus: 'in_use', category: null, quantity: null,
          units: [{ rental_unit_id: unit.unitId, name: '屋主的自訂名稱', label: null, suffix: '0000', archived: false }],
        },
        expect.objectContaining({ assetType: 'movable', assetId: m.id, assetClass: 'movable', displayName: '冷氣（大金）', locationSummary: '屋主的自訂名稱', quantity: 2, units: [] }),
        expect.objectContaining({ assetType: 'movable', assetId: loose.id, displayName: '床', locationSummary: '倉庫', unconfirmed: true, holders: [] }),
      ]);
      expect(assets[1].category).toMatchObject({ name: '家電', nature: 'physical' });
    });

    it('一個物件一列，租賃單位是子項；被合併的錨點讀存續錨點', async () => {
      const org = await env.newOrg();
      const [survivor, merged] = [await unitOf(org), await unitOf(org)];
      await env.ownerQuery('ALTER TABLE registry.anchors DISABLE TRIGGER USER');
      await env.ownerQuery(`UPDATE registry.anchors SET status = 'merged', merged_into_id = $2 WHERE id = $1`, [merged.anchorId, survivor.anchorId]);
      await env.ownerQuery('ALTER TABLE registry.anchors ENABLE TRIGGER USER');
      const assets = await read(org);
      expect(assets.map((a) => a.assetId)).toEqual([survivor.anchorId]);
      expect(assets[0].units.map((u) => u.rental_unit_id).sort()).toEqual([survivor.unitId, merged.unitId].sort());
    });

    it('只有自己持有的物件：登錄申請、所有權已變更與受託管理的物件不在內', async () => {
      const org = await env.newOrg();
      await env.kit.seedUnit({ established: false, ownerHolds: false }, org.orgId, org.partyId);
      const lapsed = await unitOf(org);
      await env.ownerQuery(`UPDATE org.ownership_nodes SET status = 'lapsed' WHERE anchor_id = $1`, [lapsed.anchorId], org.orgId);
      expect(await refs(org)).toEqual([]);
      const mandated = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [mandated.unitId]);
      await env.ownerQuery(`INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '受託', '受託', $4)`, [newUlid(), env.practice.orgId, mandated.unitId, requestId], env.practice.orgId);
      expect(await refs(env.practice, { assetType: 'property' })).toEqual([]);
    });

    it('別的組織讀不到；營運者脈絡與沒有組織脈絡是零列', async () => {
      const org = await env.newOrg();
      await unitOf(org);
      await env.register(org, '冷氣');
      expect(await refs(env.stranger)).toEqual([]);
      const raw = (settings: Record<string, string>) =>
        env.withTx({ kind: 'control' }, async (tx) => {
          for (const [key, value] of Object.entries(settings)) await tx.query('SELECT set_config($1, $2, true)', [key, value]);
          return (await tx.query('SELECT * FROM org.asset_inventory()')).rows;
        });
      expect(await raw({})).toEqual([]);
      expect(await raw({ 'app.org_id': org.orgId })).toHaveLength(2);
      expect(await raw({ 'app.org_id': org.orgId, 'app.operator_id': newUlid() })).toEqual([]);
    });

    it('篩選：資產類型、類別、使用狀態、歸屬待確認；預設只含使用中的，不再使用的不帶持有摘要', async () => {
      const org = await env.newOrg();
      const unit = await unitOf(org);
      const unconfirmed = await env.register(org, '冷氣');
      const holder = await env.as(org, async (tx) => {
        const created = await createTitleholder(tx);
        await recordDeclaration(tx, defaultDeclaration({ subjectId: created.id }));
        return created.id;
      });
      const held = await env.register(org, '床');
      const retired = await env.register(org, '書桌');
      await env.as(org, (tx) => retireMovable(tx, retired.id, { reason: 'scrapped' }));
      const property = ['property', unit.anchorId];
      expect(await refs(org)).toEqual([property, ['movable', unconfirmed.id], ['movable', held.id]]);
      expect(await refs(org, { assetType: 'property' })).toEqual([property]);
      expect(await refs(org, { assetType: 'movable', usageStatus: 'all' })).toEqual([['movable', unconfirmed.id], ['movable', held.id], ['movable', retired.id]]);
      expect(await refs(org, { categoryId: held.category_id })).toEqual([['movable', held.id]]);
      expect(await refs(org, { unconfirmed: true })).toEqual([['movable', unconfirmed.id]]);
      expect(await refs(org, { unconfirmed: false })).toEqual([property, ['movable', held.id]]);
      const [gone] = await read(org, { usageStatus: 'retired' });
      expect(gone).toMatchObject({ assetId: retired.id, holders: [], unconfirmed: false, usageStatus: 'retired' });
      await env.as(org, (tx) => replaceMovableHoldings(tx, unconfirmed.id, [{ titleholderId: holder, mode: 'sole', share: { num: 1, den: 1 } }]));
      expect(await refs(org, { unconfirmed: true })).toEqual([]);
    });

    it('性質是服務的動產照樣列出，沒有數量，件數排除它', async () => {
      const org = await env.newOrg();
      await unitOf(org);
      await env.register(org, '冷氣', { quantity: 3 });
      const net = await env.register(org, '網路');
      const assets = await read(org);
      expect(assets.find((a) => a.assetId === net.id)).toMatchObject({ category: { nature: 'service' }, quantity: null });
      expect(countAssets(assets)).toEqual({ properties: 1, movables: 3 });
    });
  });
}
