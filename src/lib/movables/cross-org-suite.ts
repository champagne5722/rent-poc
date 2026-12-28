import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { createInspection, updateDraft } from '@/lib/inspection-records';
import { newUlid } from '@/lib/pg/ulid';
import { annexRowOf } from '@/lib/equipment';
import { createRepair, listRepairsOfMovable, parseReportInput } from '@/lib/repairs';
import type { EquipmentAnnexRow, Movable } from '@/lib/types';
import type { Actor, MovableEnv } from './movable-test-env';
import { annexMovables, hostedMovableInspections, hostedMovableRepairs, ownerMovablesForCase, replaceMovable, retireMovable } from './index';

// 兩個跨組織的唯讀入口：受託的管理方讀屋主的動產（#515），屋主讀管理方的修繕與點交紀錄（#521）。安全相關。
// 每個判定條件各有一個不成立的案例，都是零列，與沒有資料相同。

interface Mandate {
  unitId: string;
  anchorId: string;
  requestId: string;
  mandateCase: string;
  leaseCase: string;
}

export function describeMovableCrossOrg(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const contractOf = async (caseId: string) =>
      (await env.ownerQuery<{ id: string }>('SELECT org.case_contract_id(org_id, id) AS id FROM org.cases WHERE id = $1', [caseId], env.practice.orgId))[0].id;

    /** 屋主的租賃單位、一份委託管理申請、委託管理案件（草稿）與代管的租賃案件。委託還沒生效。 */
    async function pendingMandate(): Promise<Mandate> {
      const unit = await env.ownerUnit();
      const requestId = await env.kit.seedRequest('accepted', [unit.unitId], { contractSent: true });
      const mandateCase = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'management' });
      const leaseCase = await env.kit.seedCase(requestId, unit.unitId, { caseKind: 'lease' });
      return { unitId: unit.unitId, anchorId: unit.anchorId, requestId, mandateCase, leaseCase };
    }
    async function complete(m: Mandate): Promise<Mandate> {
      await env.ownerQuery(`UPDATE org.contracts SET status = 'completed' WHERE id = $1`, [await contractOf(m.mandateCase)], env.practice.orgId);
      await env.kit.setCaseState(env.practice.orgId, m.mandateCase, 'active');
      await env.kit.setRequestStatus(m.requestId, 'completed');
      return m;
    }
    const activeMandate = async () => complete(await pendingMandate());
    /** 同一個租賃單位另有一份已完成的委託：判定要求剛好一份。 */
    async function secondMandate(m: Mandate): Promise<void> {
      const requestId = await env.kit.seedRequest('accepted', [m.unitId], { contractSent: true });
      const mandateCase = await env.kit.seedCase(requestId, m.unitId, { caseKind: 'management' });
      await complete({ ...m, requestId, mandateCase });
    }
    /** 不成立的情形，兩個入口共用。 */
    const BROKEN: [string, () => Promise<Mandate>][] = [
      ['申請還沒完成', pendingMandate],
      ['屋主不再持有物件', async () => {
        const m = await activeMandate();
        await env.kit.removeOwnerKey(m.anchorId);
        return m;
      }],
      ['委託管理案件已終止', async () => {
        const m = await activeMandate();
        await env.kit.setCaseState(env.practice.orgId, m.mandateCase, 'terminated');
        return m;
      }],
      ['同一個租賃單位有兩份符合的申請', async () => {
        const m = await activeMandate();
        await secondMandate(m);
        return m;
      }],
    ];

    describe('受託的管理方唯讀屋主的動產', () => {
      const readAs = (actor: Actor, caseId: string) => env.as(actor, (tx) => ownerMovablesForCase(tx, caseId));

      it('讀得到屋主放在委託租賃單位的使用中動產，含性質與取代過的所有舊編號', async () => {
        const m = await activeMandate();
        const first = await env.register(env.owner, '冷氣', { name: '第一代', rentalUnitId: m.unitId });
        const second = await env.as(env.owner, (tx) => replaceMovable(tx, first.id, { replacement: { kind: 'register', name: '第二代' } }));
        if (!second.ok) throw new Error(second.reason);
        const third = await env.as(env.owner, (tx) => replaceMovable(tx, second.replacement.id, { replacement: { kind: 'register', name: '第三代' } }));
        if (!third.ok) throw new Error(third.reason);
        const net = await env.register(env.owner, '網路', { rentalUnitId: m.unitId });
        // 不在內：別的租賃單位的、沒有位置的、不再使用的、業者自己的
        await env.register(env.owner, '冰箱', { rentalUnitId: (await env.ownerUnit()).unitId });
        await env.register(env.owner, '冰箱');
        const scrapped = await env.register(env.owner, '冰箱', { rentalUnitId: m.unitId });
        await env.as(env.owner, (tx) => retireMovable(tx, scrapped.id, { reason: 'scrapped' }));

        expect(await readAs(env.practice, m.leaseCase)).toEqual([
          { movableId: third.replacement.id, provider: 'owner', kindName: '冷氣', model: '第三代', quantity: 1, nature: 'physical', replacedIds: [second.replacement.id, first.id] },
          { movableId: net.id, provider: 'owner', kindName: '網路', model: null, quantity: 1, nature: 'service', replacedIds: [] },
        ]);
      });

      it('回傳的欄位固定，不含持有關係、照片、所有權人與屋主組織的編號；讀完組織脈絡還是自己的', async () => {
        const m = await activeMandate();
        await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId });
        const { row, org } = await env.as(env.practice, async (tx) => ({
          row: (await tx.query<Record<string, unknown>>('SELECT * FROM registry.on_behalf_movables($1)', [m.leaseCase])).rows[0],
          org: (await tx.query<{ org: string }>(`SELECT current_setting('app.org_id') AS org`)).rows[0].org,
        }));
        expect(Object.keys(row)).toEqual([
          'movable_id', 'category_name', 'category_nature', 'kind_name', 'name', 'quantity', 'condition_note', 'acquired_on', 'location_note', 'replaced_ids',
        ]);
        expect(JSON.stringify(row)).not.toContain(env.owner.orgId);
        expect(org).toBe(env.practice.orgId);
      });

      it.each(BROKEN)('%s：零列，與屋主沒有動產相同', async (_label, make) => {
        const m = await make();
        await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId });
        expect(await readAs(env.practice, m.leaseCase)).toEqual([]);
      });

      it('屋主沒有動產：零列', async () => {
        expect(await readAs(env.practice, (await activeMandate()).leaseCase)).toEqual([]);
      });

      it('不是代管的租賃案件（委託管理案件、自管的租賃案件）：零列', async () => {
        const m = await activeMandate();
        await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId });
        expect(await readAs(env.practice, m.mandateCase)).toEqual([]);
        const selfManaged = newUlid();
        await env.ownerQuery(
          `INSERT INTO org.cases (id, org_id, state, case_kind, business_type, title, rental_unit_id) VALUES ($1, $2, 'draft', 'lease', 'self_managed', '自管', $3)`,
          [selfManaged, env.practice.orgId, m.unitId],
          env.practice.orgId,
        );
        expect(await readAs(env.practice, selfManaged)).toEqual([]);
      });

      it('跨組織滲透：別的組織、屋主自己、營運者脈絡與沒有組織脈絡，用任何案件編號都讀不到', async () => {
        const m = await activeMandate();
        await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId });
        for (const actor of [env.stranger, env.owner, await env.newOrg()]) {
          expect(await readAs(actor, m.leaseCase)).toEqual([]);
          expect(await readAs(actor, newUlid())).toEqual([]);
        }
        const raw = (settings: Record<string, string>) =>
          env.withTx({ kind: 'control' }, async (tx) => {
            for (const [key, value] of Object.entries(settings)) await tx.query('SELECT set_config($1, $2, true)', [key, value]);
            return (await tx.query('SELECT * FROM registry.on_behalf_movables($1)', [m.leaseCase])).rows;
          });
        expect(await raw({})).toEqual([]);
        expect(await raw({ 'app.org_id': env.practice.orgId })).toHaveLength(1);
        expect(await raw({ 'app.org_id': env.practice.orgId, 'app.operator_id': newUlid() })).toEqual([]);
      });

      it('業者改不了能讀哪一個租賃單位：自己填的委託標的清單不影響結果', async () => {
        const m = await activeMandate();
        const other = await env.ownerUnit();
        await env.register(env.owner, '冰箱', { rentalUnitId: other.unitId });
        // 另建一份合約、把別的單位寫進清單：讀的仍是申請完成時的快照
        const forged = newUlid();
        await env.as(env.practice, async (tx) => {
          await tx.query(`INSERT INTO org.contracts (id, org_id, contract_type) VALUES ($1, $2, 'management')`, [forged, env.practice.orgId]);
          await tx.query(
            `INSERT INTO org.contract_mandate_items (id, org_id, contract_id, position, property_id, property_name, property_address, rental_unit_id) VALUES ($1, $2, $3, 0, 'x', 'x', 'x', $4)`,
            [newUlid(), env.practice.orgId, forged, other.unitId],
          );
        });
        expect(await readAs(env.practice, m.leaseCase)).toEqual([]);
      });

      it('沒有寫入路徑：業者直接改屋主的動產是 0 列', async () => {
        const m = await activeMandate();
        const movable = await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId });
        const { rows } = await env.as(env.practice, (tx) => tx.query('UPDATE org.movables SET quantity = 9 WHERE id = $1 RETURNING id', [movable.id]));
        expect(rows).toEqual([]);
      });

      it('設備附件能挑的動產：代管的租賃合約有兩種來源，包租與轉租合約只有主辦組織自己的；入口讀不到時只剩自己的', async () => {
        const m = await activeMandate();
        await env.ownerQuery(
          `INSERT INTO org.properties (id, org_id, rental_unit_id, name, address, source_request_id) SELECT $1, $2, $3, '受託', '受託', $4`,
          [newUlid(), env.practice.orgId, m.unitId, (await env.kit.seedRequest('accepted', [m.unitId], { kind: 'master_lease' }))],
          env.practice.orgId,
        );
        const own = await env.register(env.practice, '書桌', { rentalUnitId: m.unitId });
        const owners = await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId });
        const pick = async (contractType: 'lease' | 'master_lease' | 'sublease', caseId: string | null) =>
          (await env.as(env.practice, (tx) => annexMovables(tx, { rentalUnitId: m.unitId, contractType, caseId }))).map((x) => [x.provider, x.movableId]);
        expect(await pick('lease', m.leaseCase)).toEqual([['host', own.id], ['owner', owners.id]]);
        expect(await pick('master_lease', m.leaseCase)).toEqual([['host', own.id]]);
        expect(await pick('sublease', m.leaseCase)).toEqual([['host', own.id]]);
        await env.kit.setCaseState(env.practice.orgId, m.mandateCase, 'terminated');
        expect(await pick('lease', m.leaseCase)).toEqual([['host', own.id]]);
      });
    });

    describe('屋主讀主辦組織的紀錄', () => {
      const annexOf = (movable: Movable): EquipmentAnnexRow =>
        annexRowOf({ movableId: movable.id, provider: 'owner', kindName: movable.kind_name, model: movable.name, quantity: movable.quantity, nature: movable.category_nature });

      /** 代管的租賃案件簽完約（附件列屋主的兩件動產），有一筆修繕與一份已確認的入住點交，都連到第一件。 */
      async function withRecords(make: () => Promise<Mandate> = activeMandate) {
        const m = await make();
        const [movable, other] = [await env.register(env.owner, '冷氣', { rentalUnitId: m.unitId }), await env.register(env.owner, '冰箱', { rentalUnitId: m.unitId })];
        const contractId = newUlid();
        await env.ownerQuery(`INSERT INTO org.contracts (id, org_id, contract_type, status, fields, case_id) VALUES ($1, $2, 'lease', 'completed', $3::jsonb, $4)`, [contractId, env.practice.orgId, JSON.stringify({ equipmentAnnex: [annexOf(movable), annexOf(other)] }), m.leaseCase], env.practice.orgId);
        await env.ownerQuery(ATTACH_CONTRACT_SQL, [m.leaseCase, contractId], env.practice.orgId);
        await env.ownerQuery(`UPDATE org.cases SET state = 'active' WHERE id = $1`, [m.leaseCase], env.practice.orgId);
        const lessee = newUlid();
        await env.ownerQuery(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '李承租')`, [lessee, `${lessee.toLowerCase()}@example.com`]);
        await env.ownerQuery(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessee', tstzrange(now() - interval '1 day', NULL, '[)'))`, [newUlid(), env.practice.orgId, m.leaseCase, lessee], env.practice.orgId);

        const report = parseReportInput({ description: '冷氣不冷', location: '主臥', annexRowNo: 0, reportedOn: '2026-05-01' }, true);
        if (!report.ok) throw new Error(report.error);
        await env.as(env.practice, async (tx) => {
          const repair = await createRepair(tx, { caseId: m.leaseCase, actorPartyId: env.practice.partyId, report: report.value });
          if (!repair.ok) throw new Error(repair.reason);
          const unlinked = await createRepair(tx, { caseId: m.leaseCase, actorPartyId: env.practice.partyId, report: { ...report.value, annexRowNo: null, description: '漏水' } });
          if (!unlinked.ok) throw new Error(unlinked.reason);
          const inspection = await createInspection(tx, { caseId: m.leaseCase, kind: 'move_in', actorPartyId: env.practice.partyId });
          if (!inspection.ok) throw new Error(inspection.reason);
          const recordId = inspection.view.record.id;
          await updateDraft(tx, { caseId: m.leaseCase, recordId, patch: { inspectedOn: '2026-04-01', meters: { electricity: 123, gas: 45 }, note: '整體備註', rows: [{ rowNo: 0, condition: '正常', note: '附遙控器' }, { rowNo: 1, condition: '有刮痕' }] } });
        });
        return { m, movable, other, lessee };
      }
      async function confirm(m: Mandate, lessee: string) {
        const [{ id }] = await env.ownerQuery<{ id: string }>(`SELECT id FROM org.inspection_records WHERE case_id = $1`, [m.leaseCase], env.practice.orgId);
        await env.as(env.practice, async (tx) => {
          await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, env.practice.partyId]);
          await tx.query(`SELECT set_config('app.party_id', $1, true)`, [lessee]); // 寫入者必須是承租人本人（0341）
          await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), env.practice.orgId, m.leaseCase, id, lessee]);
          await tx.query(`SELECT set_config('app.party_id', '', true)`);
          await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
        });
      }
      const recordsOf = (actor: Actor, movableId: string) =>
        env.as(actor, async (tx) => ({ repairs: await hostedMovableRepairs(tx, movableId), inspections: await hostedMovableInspections(tx, movableId) }));
      const NONE = { repairs: [], inspections: [] };

      it('讀得到連到這件動產的修繕與已確認的點交，而且只有這件動產的那一列', async () => {
        const { m, movable, other, lessee } = await withRecords();
        const repair = { reportedOn: '2026-05-01', location: '主臥', description: '冷氣不冷', state: 'reported', completedOn: null };
        // 點交還沒確認：只讀得到修繕
        expect(await recordsOf(env.owner, movable.id)).toEqual({ repairs: [repair], inspections: [] });
        await confirm(m, lessee);
        expect(await recordsOf(env.owner, movable.id)).toEqual({
          repairs: [repair],
          inspections: [{ kind: 'move_in', inspectedOn: '2026-04-01', state: 'confirmed', condition: '正常', note: '附遙控器' }],
        });
        expect((await recordsOf(env.owner, other.id)).inspections).toEqual([{ kind: 'move_in', inspectedOn: '2026-04-01', state: 'confirmed', condition: '有刮痕', note: '' }]);
        expect((await recordsOf(env.owner, other.id)).repairs).toEqual([]);
      });

      it('回傳的欄位固定：沒有報修人、處理者、費用、負擔者、內部備註、照片、度數、承租人與案件編號', async () => {
        const { m, movable, lessee } = await withRecords();
        await confirm(m, lessee);
        const rows = await env.as(env.owner, async (tx) => ({
          repair: (await tx.query<Record<string, unknown>>('SELECT * FROM registry.hosted_movable_repairs($1)', [movable.id])).rows[0],
          inspection: (await tx.query<Record<string, unknown>>('SELECT * FROM registry.hosted_movable_inspections($1)', [movable.id])).rows[0],
          org: (await tx.query(`SELECT current_setting('app.org_id') AS org`)).rows[0],
        }));
        expect(Object.keys(rows.repair)).toEqual(['reported_on', 'location', 'description', 'state', 'completed_on']);
        expect(Object.keys(rows.inspection)).toEqual(['kind', 'inspected_on', 'state', 'condition', 'note']);
        expect(rows.org).toEqual({ org: env.owner.orgId });
      });

      it('「現在的那一件」也比對得到：退租清點記下的新動產', async () => {
        const { m, movable } = await withRecords();
        const next = await env.as(env.owner, (tx) => replaceMovable(tx, movable.id, { replacement: { kind: 'register', name: '新型' } }));
        if (!next.ok) throw new Error(next.reason);
        await env.ownerQuery(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [m.leaseCase], env.practice.orgId);
        const created = await env.as(env.practice, (tx) => createInspection(tx, { caseId: m.leaseCase, kind: 'move_out', actorPartyId: env.practice.partyId }));
        if (!created.ok) throw new Error(created.reason);
        // 提供者是產權擁有方的列，取代關係經入口取得
        expect(created.view.record.rows[0]).toMatchObject({ movableId: movable.id, notInUnit: false, current: { movableId: next.replacement.id, model: '新型' } });
        const id = created.view.record.id;
        const [{ party_id: lessee }] = await env.ownerQuery<{ party_id: string }>(`SELECT party_id FROM org.case_members WHERE case_id = $1 AND relation = 'lessee'`, [m.leaseCase], env.practice.orgId);
        await env.as(env.practice, async (tx) => {
          await tx.query(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [id, env.practice.partyId]);
          await tx.query(`SELECT set_config('app.party_id', $1, true)`, [lessee]); // 寫入者必須是承租人本人（0341）
          await tx.query(`INSERT INTO org.inspection_confirmations (id, org_id, case_id, record_id, party_id, relation) VALUES ($1, $2, $3, $4, $5, 'lessee')`, [newUlid(), env.practice.orgId, m.leaseCase, id, lessee]);
          await tx.query(`SELECT set_config('app.party_id', '', true)`);
          await tx.query(`UPDATE org.inspection_records SET state = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
        });
        for (const movableId of [movable.id, next.replacement.id]) {
          expect((await recordsOf(env.owner, movableId)).inspections.map((i) => i.kind)).toEqual(['move_out']);
        }
      });

      it.each(BROKEN)('%s：零列，與沒有紀錄相同', async (label, make) => {
        // 委託終止之後，底下的租賃案件當下由屋主經手（#1594），業者寫不進去。所以這一種先由業者備好紀錄，再終止委託
        const endsLater = label === '委託管理案件已終止';
        const { m, movable, lessee } = await withRecords(endsLater ? activeMandate : make);
        await confirm(m, lessee);
        if (endsLater) await env.kit.setCaseState(env.practice.orgId, m.mandateCase, 'terminated');
        expect(await recordsOf(env.owner, movable.id)).toEqual(NONE);
      });

      it('案件不是代管（自管的租賃案件）：零列', async () => {
        const { movable, m } = await withRecords();
        await env.ownerQuery('ALTER TABLE org.cases DISABLE TRIGGER USER');
        try {
          await env.ownerQuery(`UPDATE org.cases SET business_type = 'self_managed' WHERE id = $1`, [m.leaseCase], env.practice.orgId);
        } finally {
          await env.ownerQuery('ALTER TABLE org.cases ENABLE TRIGGER USER');
        }
        expect(await recordsOf(env.owner, movable.id)).toEqual(NONE);
      });

      it('跨組織滲透：別的組織、管理方自己、營運者脈絡與沒有組織脈絡，用這件動產的編號都讀不到', async () => {
        const { m, movable, lessee } = await withRecords();
        await confirm(m, lessee);
        for (const actor of [env.stranger, env.practice]) {
          expect(await recordsOf(actor, movable.id)).toEqual(NONE);
          expect(await recordsOf(actor, newUlid())).toEqual(NONE);
        }
        const raw = (fn: string, settings: Record<string, string>) =>
          env.withTx({ kind: 'control' }, async (tx) => {
            for (const [key, value] of Object.entries(settings)) await tx.query('SELECT set_config($1, $2, true)', [key, value]);
            return (await tx.query(`SELECT * FROM registry.${fn}($1)`, [movable.id])).rows;
          });
        for (const fn of ['hosted_movable_repairs', 'hosted_movable_inspections']) {
          expect(await raw(fn, {})).toEqual([]);
          expect(await raw(fn, { 'app.org_id': env.owner.orgId })).toHaveLength(1);
          expect(await raw(fn, { 'app.org_id': env.owner.orgId, 'app.operator_id': newUlid() })).toEqual([]);
        }
      });

      it('沒有紀錄的動產：零列。自己主辦的案件不經入口，直接讀自己的資料，只回自己的動產', async () => {
        expect(await recordsOf(env.owner, (await env.register(env.owner, '床')).id)).toEqual(NONE);
        const { movable } = await withRecords();
        // 紀錄在業者的組織，動產是屋主的：業者用動產編號查自己的紀錄，只回自己的動產
        expect(await env.as(env.practice, (tx) => listRepairsOfMovable(tx, movable.id))).toEqual([]);
        expect(await env.as(env.owner, (tx) => listRepairsOfMovable(tx, movable.id))).toEqual([]);
      });
    });
  });
}
