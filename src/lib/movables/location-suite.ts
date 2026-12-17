import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newUlid } from '@/lib/pg/ulid';
import type { Actor, MovableEnv } from './movable-test-env';
import { getMovable, movableUnitFailure, registerMovable, replaceMovable, retireMovable, updateMovable } from './index';

// 動產的位置與閘（#510，規格 #461「位置與閘」）的測試本體。PGlite 版是 location.test.ts，真實 PostgreSQL 版是 location.pg.test.ts。

export function describeMovableLocation(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    /** 直接寫資料庫，回錯誤的代碼與訊息。證明閘不靠應用程式。 */
    const direct = async (actor: Actor, sql: string, params: unknown[]) => {
      try {
        await env.as(actor, (tx) => tx.query(sql, params));
        return null;
      } catch (error) {
        return { code: (error as { code?: string }).code, message: (error as Error).message };
      }
    };
    const insertAt = async (actor: Actor, unitId: string) =>
      direct(actor, `INSERT INTO org.movables (id, org_id, kind_id, rental_unit_id) VALUES ($1, $2, $3, $4)`, [newUlid(), actor.orgId, await env.kindId(actor, '冷氣'), unitId]);
    const tryRegister = async (actor: Actor, unitId: string) => {
      const kindId = await env.kindId(actor, '冷氣');
      return env.as(actor, (tx) => registerMovable(tx, { kindId, rentalUnitId: unitId }));
    };
    const lapseNode = (orgId: string, anchorId: string) =>
      env.ownerQuery(`UPDATE org.ownership_nodes SET status = 'lapsed', status_changed_at = now() WHERE anchor_id = $1 AND status = 'verified'`, [anchorId], orgId);
    const archive = (orgId: string, propertyId: string) => env.ownerQuery('UPDATE org.properties SET archived_at = now() WHERE id = $1', [propertyId], orgId);

    /**
     * 應用程式與資料庫的結果必須一致：同一個情境，先問 TypeScript，再直接寫資料庫。
     * 放不進去時，登記、移入與直接新增都被擋下。
     */
    async function expectPlacement(actor: Actor, unitId: string, expected: 'ok' | 'unit_not_found' | 'unit_archived' | 'unit_not_established') {
      const loose = await env.register(actor, '冷氣');
      const move = await env.as(actor, (tx) => updateMovable(tx, loose.id, { rentalUnitId: unitId }));
      const registered = await tryRegister(actor, unitId);
      const inserted = await insertAt(actor, unitId);
      expect(await env.as(actor, (tx) => movableUnitFailure(tx, unitId))).toBe(expected === 'ok' ? null : expected);
      if (expected === 'ok') {
        expect(move).toMatchObject({ ok: true, movable: { rental_unit_id: unitId }, changed: ['rental_unit_id'] });
        expect(registered).toMatchObject({ ok: true, movable: { rental_unit_id: unitId } });
        expect(inserted).toBeNull();
      } else {
        expect(move).toEqual({ ok: false, reason: expected });
        expect(registered).toEqual({ ok: false, reason: expected });
        expect(inserted?.code).toBe(expected === 'unit_not_found' ? '23503' : 'PE001');
      }
    }

    /** 已經放進去的動產：其他欄位照改，移得出去，標得掉。 */
    async function expectNotStuck(actor: Actor, ids: { moveOut: string; retire: string }) {
      expect(await env.as(actor, (tx) => updateMovable(tx, ids.moveOut, { conditionNote: '搬出前檢查過' }))).toMatchObject({ ok: true });
      expect(await env.as(actor, (tx) => updateMovable(tx, ids.moveOut, { rentalUnitId: null, locationNote: '倉庫' }))).toMatchObject({
        ok: true,
        movable: { rental_unit_id: null, location_note: '倉庫' },
      });
      expect(await env.as(actor, (tx) => retireMovable(tx, ids.retire, { reason: 'removed_out', quantity: 1 }))).toMatchObject({ ok: true, retired: { status: 'retired' } });
    }

    describe('存在性', () => {
      it('不存在、別的組織的、格式錯誤的租賃單位，回應相同；資料庫的錯誤也逐字相同，不管別人的物件有沒有成立', async () => {
        const established = await env.ownerUnit();
        const pending = await env.kit.seedUnit({ established: false, ownerHolds: false });
        for (const unitId of [newUlid(), established.unitId, pending.unitId, 'not-a-ulid']) {
          expect(await tryRegister(env.stranger, unitId)).toEqual({ ok: false, reason: 'unit_not_found' });
        }
        const errors = [];
        for (const unitId of [newUlid(), established.unitId, pending.unitId]) errors.push(await insertAt(env.stranger, unitId));
        expect(errors[0]).toMatchObject({ code: '23503' });
        expect(errors[1]).toEqual(errors[0]);
        expect(errors[2]).toEqual(errors[0]);
      });
    });

    describe('閘：規格 #461 的差異表', () => {
      it('物件已成立，自己的節點已核對：放得進去，也能移到另一個租賃單位', async () => {
        const [a, b] = [await env.ownerUnit(), await env.ownerUnit()];
        await expectPlacement(env.owner, a.unitId, 'ok');
        const m = await env.register(env.owner, '冰箱', { rentalUnitId: a.unitId });
        expect(await env.as(env.owner, (tx) => updateMovable(tx, m.id, { rentalUnitId: b.unitId }))).toMatchObject({ ok: true, movable: { rental_unit_id: b.unitId } });
      });

      it('物件尚未成立：放不進去。沒有位置的動產不受限', async () => {
        const unit = await env.kit.seedUnit({ established: false, ownerHolds: false });
        await expectPlacement(env.owner, unit.unitId, 'unit_not_established');
        expect((await env.register(env.owner, '冷氣', { locationNote: '倉庫' })).rental_unit_id).toBeNull();
      });

      it('已封存的租賃單位：新增與移入被擋下，標記不再使用與移出不被擋下', async () => {
        const unit = await env.ownerUnit();
        const [moveOut, retire] = [await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId }), await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId, quantity: 2 })];
        await archive(env.owner.orgId, unit.propertyId);
        await expectPlacement(env.owner, unit.unitId, 'unit_archived');
        await expectNotStuck(env.owner, { moveOut: moveOut.id, retire: retire.id });
      });

      it('所有權已變更的一方：新增與移入被擋下，標記不再使用與移出不被擋下', async () => {
        const unit = await env.ownerUnit();
        const [moveOut, retire] = [await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId }), await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId, quantity: 2 })];
        await lapseNode(env.owner.orgId, unit.anchorId);
        await expectPlacement(env.owner, unit.unitId, 'unit_not_established');
        await expectNotStuck(env.owner, { moveOut: moveOut.id, retire: retire.id });
      });

      it('受託的業者：申請有效時放得進去，申請結束後和不存在的租賃單位相同，已放進去的動產不受影響', async () => {
        const unit = await env.ownerUnit();
        const requestId = await env.kit.seedRequest('accepted', [unit.unitId]);
        await env.ownerQuery(
          `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) VALUES ($1, $2, $3, '受託', '受託', $4)`,
          [newUlid(), env.practice.orgId, unit.unitId, requestId],
          env.practice.orgId,
        );
        await expectPlacement(env.practice, unit.unitId, 'ok');
        const [moveOut, retire] = [
          await env.register(env.practice, '冷氣', { rentalUnitId: unit.unitId }),
          await env.register(env.practice, '冷氣', { rentalUnitId: unit.unitId, quantity: 2 }),
        ];
        await env.kit.endRequest(requestId);
        await expectPlacement(env.practice, unit.unitId, 'unit_not_found');
        expect((await env.as(env.practice, (tx) => getMovable(tx, moveOut.id)))?.rental_unit_id).toBe(unit.unitId);
        await expectNotStuck(env.practice, { moveOut: moveOut.id, retire: retire.id });
      });
    });

    it('汰換已封存租賃單位裡的動產：舊的標得掉，新的不放進那個租賃單位；指定要放時被擋下，什麼都沒改', async () => {
      const unit = await env.ownerUnit();
      const old = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
      await archive(env.owner.orgId, unit.propertyId);
      expect(await env.as(env.owner, (tx) => replaceMovable(tx, old.id, { replacement: { kind: 'register', rentalUnitId: unit.unitId } }))).toEqual({ ok: false, reason: 'unit_archived' });
      expect(await env.as(env.owner, (tx) => getMovable(tx, old.id))).toMatchObject({ status: 'in_use' });
      expect(await env.as(env.owner, (tx) => replaceMovable(tx, old.id, { replacement: { kind: 'register' } }))).toMatchObject({
        ok: true,
        retired: { id: old.id, retired_reason: 'replaced' },
        replacement: { rental_unit_id: null, replaces_id: old.id },
      });
    });

    describe('同一個組織對同一個租賃單位只有一列沒封存的營運資料（ADR-0111 決議 5）', () => {
      const another = (unitId: string) =>
        direct(env.owner, `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address) VALUES ($1, $2, $3, '第二列', '第二列')`, [newUlid(), env.owner.orgId, unitId]);

      it('已有一列沒封存：第二列被擋下。封存之後能再建一列，而且以新的那一列判定，動產放得進去', async () => {
        const unit = await env.ownerUnit();
        expect((await another(unit.unitId))?.code).toBe('23505');
        await archive(env.owner.orgId, unit.propertyId);
        expect(await another(unit.unitId)).toBeNull();
        await expectPlacement(env.owner, unit.unitId, 'ok');
      });

      it('業者接受同一個單位的新申請：舊申請的來源列封存，由新的取代，不管舊申請是結束還是仍有效', async () => {
        const [entity] = await env.ownerQuery<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [env.practice.orgId]);
        await env.ownerQuery(`INSERT INTO registry.practice_licenses (id, entity_id, kind, state) VALUES ($1, $2, 'management', 'verified')`, [newUlid(), entity.id]);
        for (const ended of [true, false]) {
          const unit = await env.ownerUnit();
          const accept = async () => {
            const requestId = await env.kit.seedRequest('pending_practice', [unit.unitId]);
            await env.ownerQuery('UPDATE registry.mandate_requests SET submitted_at = now() WHERE id = $1', [requestId]);
            const manager = await env.kit.seedManager();
            const { rows } = await env.as(env.practice, (tx) =>
              tx.query<{ outcome: string }>('SELECT * FROM registry.accept_mandate_request($1, $2, $3, $4)', [requestId, manager, newUlid(), new Date()]),
            );
            expect(rows).toEqual([{ outcome: 'accepted' }]);
            return requestId;
          };
          const first = await accept();
          if (ended) await env.kit.endRequest(first);
          const second = await accept();
          const visible = await env.as(env.practice, async (tx) =>
            (await tx.query<{ source_request_id: string }>('SELECT source_request_id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL', [unit.unitId])).rows,
          );
          expect(visible).toEqual([{ source_request_id: second }]);
          // 屋主自己的營運資料不受影響
          const { rows: owners } = await env.as(env.owner, (tx) => tx.query('SELECT archived_at FROM org.properties WHERE rental_unit_id = $1', [unit.unitId]));
          expect(owners).toEqual([{ archived_at: null }]);
          await expectPlacement(env.practice, unit.unitId, 'ok');
        }
      });
    });
  });
}
