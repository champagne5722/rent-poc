import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ATTACH_CONTRACT_SQL } from '@/lib/case-store/link-sql';
import { annexRowOf } from '@/lib/equipment';
import { createInspection, submitInspection, updateDraft } from '@/lib/inspection-records';
import { newUlid } from '@/lib/pg/ulid';
import { createRepair, listRepairsOfMovable, parseReportInput } from '@/lib/repairs';
import type { EquipmentAnnexRow, Movable } from '@/lib/types';
import type { MovableEnv } from './movable-test-env';
import { replaceMovable, retireMovable, updateMovable } from './index';

// 設備附件、點交與修繕用動產編號（#516、#518、#519、#520）：資料庫的守門與退租清點的預填。
// 屋主自管的租賃案件，動產都是主辦組織自己的。提供者是產權擁有方的情形在 cross-org-suite.ts。

export function describeMovableRecords(label: string, open: () => Promise<MovableEnv>): void {
  describe(label, () => {
    let env: MovableEnv;
    beforeAll(async () => {
      env = await open();
    });
    afterAll(() => env?.close());

    const rowOf = (m: Movable): EquipmentAnnexRow => annexRowOf({ movableId: m.id, provider: 'host', kindName: m.kind_name, model: m.name, quantity: m.quantity, nature: m.category_nature });
    const sql = (text: string, params: unknown[] = []) => env.as(env.owner, (tx) => tx.query(text, params));
    const codeOf = (run: Promise<unknown>) => run.then(() => null, (e: { code?: string; message: string }) => e.code ?? e.message);

    /** 自管的租賃案件，合約已簽完，附件列出這些動產。 */
    async function signedCase(unitId: string, movables: Movable[], state = 'active'): Promise<string> {
      const [caseId, contractId] = [newUlid(), newUlid()];
      await sql(`INSERT INTO org.cases (id, org_id, case_kind, state, business_type, title, rental_unit_id) VALUES ($1, $2, 'lease', $3, 'self_managed', '測試案件', $4)`, [caseId, env.owner.orgId, state, unitId]);
      await sql(`INSERT INTO org.contracts (id, org_id, status, fields, case_id) VALUES ($1, $2, 'completed', $3::jsonb, $4)`, [contractId, env.owner.orgId, JSON.stringify({ equipmentAnnex: movables.map(rowOf) }), caseId]);
      await sql(ATTACH_CONTRACT_SQL, [caseId, contractId]);
      return caseId;
    }
    const create = (caseId: string, kind: 'move_in' | 'move_out') =>
      env.as(env.owner, async (tx) => {
        const result = await createInspection(tx, { caseId, kind, actorPartyId: env.owner.partyId });
        if (!result.ok) throw new Error(result.reason);
        return result.view;
      });
    const moveOut = async (caseId: string) => {
      await sql(`UPDATE org.cases SET state = 'move_out' WHERE id = $1`, [caseId]);
      return create(caseId, 'move_out');
    };

    describe('合約的設備附件：資料庫的形狀檢查', () => {
      const good = { movableId: newUlid(), provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', note: '' };
      const insert = (annex: unknown, type = 'lease') =>
        codeOf(sql(`INSERT INTO org.contracts (id, org_id, contract_type, fields) VALUES ($1, $2, $3, $4::jsonb)`, [newUlid(), env.owner.orgId, type, JSON.stringify({ equipmentAnnex: annex })]));

      it('每一列有動產編號與提供者才存得進去；空的附件與沒有附件都可以', async () => {
        expect(await insert([good])).toBeNull();
        expect(await insert([])).toBeNull();
        expect(await codeOf(sql('INSERT INTO org.contracts (id, org_id) VALUES ($1, $2)', [newUlid(), env.owner.orgId]))).toBeNull();
      });

      it.each<[string, unknown]>([
        ['缺動產編號', [{ ...good, movableId: undefined }]],
        ['缺提供者', [{ ...good, provider: undefined }]],
        ['提供者不認得', [{ ...good, provider: 'tenant' }]],
        ['數量是 0', [{ ...good, quantity: 0 }]],
        ['數量是小數', [{ ...good, quantity: 1.5 }]],
        ['缺備註', [{ ...good, note: undefined }]],
        ['同一件動產兩列', [good, good]],
        ['舊形狀的字串', ['冷氣 ×2']],
        ['不是陣列', { a: good }],
      ])('%s：被擋下', async (_label, annex) => {
        expect(await insert(annex)).toBe('23514');
      });

      it('產權擁有方的動產只給租賃合約用', async () => {
        const owners = [{ ...good, provider: 'owner' }];
        expect(await insert(owners)).toBeNull();
        expect(await insert(owners, 'master_lease')).toBe('23514');
        expect(await insert(owners, 'sublease')).toBe('23514');
      });
    });

    describe('點交的設備列', () => {
      it('入住點交由附件列複製，帶動產編號與提供者，沒有「現在的動產」', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { name: '大金', quantity: 2, rentalUnitId: unit.unitId });
        const view = await create(await signedCase(unit.unitId, [m]), 'move_in');
        expect(view.record.rows).toEqual([{ rowNo: 0, movableId: m.id, provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', condition: '', note: '' }]);
      });

      it('資料庫擋下附件以外的動產、缺編號或提供者的列、重複的列；建立與改草稿都一樣', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
        const caseId = await signedCase(unit.unitId, [m]);
        const row = { rowNo: 0, movableId: m.id, provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '', note: '' };
        const insert = (rows: unknown[], kind = 'move_in') =>
          codeOf(sql(`INSERT INTO org.inspection_records (id, org_id, case_id, kind, equipment_rows, created_by_party_id) VALUES ($1, $2, $3, $4, $5::jsonb, $6)`, [newUlid(), env.owner.orgId, caseId, kind, JSON.stringify(rows), env.owner.partyId]));
        const bad = [[{ ...row, movableId: newUlid() }], [{ ...row, provider: 'owner' }], [{ ...row, movableId: undefined }], [{ ...row, provider: undefined }], [row, { ...row, rowNo: 1 }], [{ ...row, notInUnit: true, current: null }]];
        for (const rows of bad) expect(await insert(rows), JSON.stringify(rows)).toBe('23514');
        // 退租點交的每一列必須記現在的那一件，或標成不在這個租賃單位，兩者剛好一個
        for (const extra of [{}, { current: null, notInUnit: false }, { current: { movableId: m.id }, notInUnit: true }]) expect(await insert([{ ...row, ...extra }], 'move_out')).toBe('23514');
        expect(await insert([row])).toBeNull();
        for (const rows of bad) expect(await codeOf(sql(`UPDATE org.inspection_records SET equipment_rows = $2::jsonb WHERE case_id = $1`, [caseId, JSON.stringify(rows)]))).toBe('23514');
      });

      it('送出之後改動產編號、提供者或現在的動產，都被擋下', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
        const caseId = await signedCase(unit.unitId, [m]);
        const { record } = await moveOut(caseId);
        await sql(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [record.id, env.owner.partyId]);
        for (const path of ['{0,movableId}', '{0,provider}', '{0,current,movableId}', '{0,notInUnit}']) {
          await expect(sql(`UPDATE org.inspection_records SET equipment_rows = jsonb_set(equipment_rows, $2::text[], '"x"') WHERE id = $1`, [record.id, path]), path).rejects.toThrow(/送出後內容不得修改/);
        }
      });
    });

    describe('退租清點：現在的那一件', () => {
      it('使用中的就是它；多代汰換找到最終的那一件；部分汰換顯示原本那一筆目前的數量；報廢、搬走與不再使用都不在這個租賃單位', async () => {
        const unit = await env.ownerUnit();
        const at = { rentalUnitId: unit.unitId };
        const [same, replaced, partial, scrapped, moved] = [
          await env.register(env.owner, '冰箱', at),
          await env.register(env.owner, '冷氣', at),
          await env.register(env.owner, '書桌', { ...at, quantity: 3 }),
          await env.register(env.owner, '洗衣機', at),
          await env.register(env.owner, '床', at),
        ];
        const caseId = await signedCase(unit.unitId, [same, replaced, partial, scrapped, moved]);
        const step = async (id: string, name: string, quantity?: number) => {
          const r = await env.as(env.owner, (tx) => replaceMovable(tx, id, { quantity, replacement: { kind: 'register', name } }));
          if (!r.ok) throw new Error(r.reason);
          return r.replacement;
        };
        const final = await step((await step(replaced.id, '第二代')).id, '第三代');
        await step(partial.id, '新書桌', 1);
        await env.as(env.owner, (tx) => retireMovable(tx, scrapped.id, { reason: 'scrapped' }));
        await env.as(env.owner, (tx) => updateMovable(tx, moved.id, { rentalUnitId: null }));

        const view = await moveOut(caseId);
        expect(view.record.rows.map((r) => [r.movableId, r.current?.movableId ?? null, r.notInUnit])).toEqual([
          [same.id, same.id, false],
          [replaced.id, final.id, false],
          [partial.id, partial.id, false],
          [scrapped.id, null, true],
          [moved.id, null, true],
        ]);
        expect(view.record.rows[1].current).toEqual({ movableId: final.id, name: '冷氣', model: '第三代', quantity: 1 });
        expect(view.record.rows[2]).toMatchObject({ quantity: 3, current: { quantity: 2 } });
      });

      it('草稿能改現在的那一件或標成不在；候選以外的被擋下，什麼都沒改', async () => {
        const unit = await env.ownerUnit();
        const [m, spare] = [await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId }), await env.register(env.owner, '冷氣', { name: '備用', rentalUnitId: unit.unitId })];
        const elsewhere = await env.register(env.owner, '冷氣');
        const retired = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
        await env.as(env.owner, (tx) => retireMovable(tx, retired.id, { reason: 'scrapped' }));
        const caseId = await signedCase(unit.unitId, [m]);
        const { record, currentOptions } = await moveOut(caseId);
        expect(currentOptions?.map((o) => o.movableId)).toEqual([m.id, spare.id]);
        const choose = (currentMovableId: string | null) =>
          env.as(env.owner, (tx) => updateDraft(tx, { caseId, recordId: record.id, patch: { rows: [{ rowNo: 0, currentMovableId, condition: '有刮痕' }] } }));
        for (const id of [elsewhere.id, retired.id, newUlid()]) expect(await choose(id)).toEqual({ ok: false, reason: 'current_unavailable' });
        expect(await choose(spare.id)).toMatchObject({ ok: true, view: { record: { rows: [{ movableId: m.id, notInUnit: false, current: { movableId: spare.id, model: '備用' }, condition: '有刮痕' }] } } });
        // 存過之後那一件又搬走：沒有改的選擇不重新檢查，其他欄位照樣存得進去
        await env.as(env.owner, (tx) => updateMovable(tx, spare.id, { rentalUnitId: null }));
        expect(await choose(spare.id)).toMatchObject({ ok: true });
        expect(await choose(null)).toMatchObject({ ok: true, view: { record: { rows: [{ current: null, notInUnit: true }] } } });
      });

      it('草稿建立之後動產又變：數量在存檔與送出時更新；整件汰換後擋下送出，重選才能送出', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId, quantity: 3 });
        const caseId = await signedCase(unit.unitId, [m]);
        const lessee = newUlid();
        await env.ownerQuery(`INSERT INTO control.parties (id, email, display_name) VALUES ($1, $2, '李承租')`, [lessee, `${lessee.toLowerCase()}@example.com`]);
        await sql(`INSERT INTO org.case_members (id, org_id, case_id, party_id, relation, valid_period) VALUES ($1, $2, $3, $4, 'lessee', tstzrange(now() - interval '1 day', NULL, '[)'))`, [newUlid(), env.owner.orgId, caseId, lessee]);
        const recordId = (await moveOut(caseId)).record.id;
        const fill = (row: object) =>
          env.as(env.owner, (tx) => updateDraft(tx, { caseId, recordId, patch: { inspectedOn: '2026-05-01', meters: { electricity: 1, gas: 1 }, rows: [{ rowNo: 0, condition: '正常', ...row }] } }));
        const submit = () => env.as(env.owner, (tx) => submitInspection(tx, { caseId, recordId, actorPartyId: env.owner.partyId }));
        const replace = async (quantity?: number) => {
          const r = await env.as(env.owner, (tx) => replaceMovable(tx, m.id, { quantity, replacement: { kind: 'register', name: '新' } }));
          if (!r.ok) throw new Error(r.reason);
          return r.replacement;
        };
        await replace(1);
        expect(await fill({ currentMovableId: m.id })).toMatchObject({ ok: true, view: { record: { rows: [{ current: { movableId: m.id, quantity: 2 } }] } } });
        const next = await replace();
        expect(await submit()).toEqual({ ok: false, reason: 'current_unavailable' });
        expect(await fill({ currentMovableId: next.id })).toMatchObject({ ok: true });
        await env.as(env.owner, (tx) => updateMovable(tx, next.id, { quantity: 5 }));
        expect(await submit()).toMatchObject({ ok: true, view: { record: { state: 'pending_lessee_confirmation', rows: [{ current: { movableId: next.id, quantity: 5 } }] } } });
      });

      it('入住點交不能帶現在的動產', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
        const caseId = await signedCase(unit.unitId, [m]);
        const { record } = await create(caseId, 'move_in');
        expect(await env.as(env.owner, (tx) => updateDraft(tx, { caseId, recordId: record.id, patch: { rows: [{ rowNo: 0, currentMovableId: m.id }] } }))).toEqual({ ok: false, reason: 'current_not_allowed' });
      });

      it('逐列對照用動產編號：狀況不同的是改變，標成不在的是缺少，兩者都算差異', async () => {
        const unit = await env.ownerUnit();
        const [a, b, c] = [await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId }), await env.register(env.owner, '冰箱', { rentalUnitId: unit.unitId }), await env.register(env.owner, '床', { rentalUnitId: unit.unitId })];
        const caseId = await signedCase(unit.unitId, [a, b, c]);
        const moveIn = await create(caseId, 'move_in');
        const fill = (recordId: string, conditions: string[]) =>
          env.as(env.owner, (tx) => updateDraft(tx, { caseId, recordId, patch: { inspectedOn: '2026-05-01', meters: { electricity: 1, gas: 1 }, rows: conditions.map((condition, rowNo) => ({ rowNo, condition })) } }));
        await fill(moveIn.record.id, ['正常', '正常', '正常']);
        await sql(`UPDATE org.inspection_records SET state = 'pending_lessee_confirmation', submitted_at = now(), submitted_by_party_id = $2 WHERE id = $1`, [moveIn.record.id, env.owner.partyId]);
        await env.as(env.owner, (tx) => retireMovable(tx, c.id, { reason: 'removed_out' }));
        const out = await moveOut(caseId);
        const done = await fill(out.record.id, ['正常', '破損', '已搬走']);
        if (!done.ok) throw new Error(done.reason);
        expect(done.view.comparison?.comparison.rows).toEqual([
          { kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' },
          { kind: 'changed', rowNo: 1, name: '冰箱', from: '正常', to: '破損' },
          { kind: 'missing', rowNo: 2, name: '床', condition: '正常' },
        ]);
      });
    });

    describe('修繕紀錄', () => {
      const report = (annexRowNo: number | null) => {
        const parsed = parseReportInput({ description: '不冷', location: '客廳', annexRowNo }, true);
        if (!parsed.ok) throw new Error(parsed.error);
        return parsed.value;
      };
      const repair = (caseId: string, annexRowNo: number | null) =>
        env.as(env.owner, async (tx) => {
          const r = await createRepair(tx, { caseId, actorPartyId: env.owner.partyId, report: report(annexRowNo) });
          if (!r.ok) throw new Error(r.reason);
          return r.view.record;
        });

      it('選附件列的報修記下那一列的動產編號，由動產查得到；沒有選的沒有編號', async () => {
        const unit = await env.ownerUnit();
        const [a, b] = [await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId }), await env.register(env.owner, '冰箱', { rentalUnitId: unit.unitId })];
        const caseId = await signedCase(unit.unitId, [a, b]);
        const linked = await repair(caseId, 1);
        const loose = await repair(caseId, null);
        expect(linked.annexRow).toMatchObject({ rowNo: 1, movableId: b.id, provider: 'host' });
        const { rows } = await sql('SELECT id, movable_id FROM org.repair_records WHERE case_id = $1 ORDER BY id', [caseId]);
        expect(rows).toEqual([{ id: linked.id, movable_id: b.id }, { id: loose.id, movable_id: null }]);
        const found = (id: string) => env.as(env.owner, (tx) => listRepairsOfMovable(tx, id));
        expect(await found(b.id)).toMatchObject([{ location: '客廳', description: '不冷', state: 'reported', completedOn: null }]);
        expect(await found(a.id)).toEqual([]);
        expect(await env.as(env.stranger, (tx) => listRepairsOfMovable(tx, b.id))).toEqual([]);
      });

      it('直接寫資料庫：動產編號與附件列不符、附件列與合約不符、沒有選列卻帶編號，都被擋下', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
        const caseId = await signedCase(unit.unitId, [m]);
        const row = { rowNo: 0, ...rowOf(m) };
        const insert = (annexRowNo: number | null, annexRow: unknown, movableId: string | null) =>
          codeOf(
            sql(
              `INSERT INTO org.repair_records (id, org_id, case_id, rental_unit_id, reporter_party_id, reporter_relation, report_channel, reported_on, description, annex_row_no, annex_row, movable_id, created_by_party_id)
               VALUES ($1, $2, $3, $4, $5, 'host', 'platform', '2026-05-01', '不冷', $6, $7::jsonb, $8, $5)`,
              [newUlid(), env.owner.orgId, caseId, unit.unitId, env.owner.partyId, annexRowNo, annexRow === null ? null : JSON.stringify(annexRow), movableId],
            ),
          );
        expect(await insert(0, row, m.id)).toBeNull();
        expect(await insert(0, row, newUlid())).toBe('23514');
        expect(await insert(0, row, null)).toBe('23514');
        expect(await insert(0, { ...row, name: '別的' }, m.id)).toBe('23514');
        expect(await insert(null, null, m.id)).toBe('23514');
        expect(await insert(1, { ...row, rowNo: 1 }, m.id)).toBe('23514');
      });

      it('動產編號寫入後不得改，完成前後都一樣；修繕紀錄不得刪除', async () => {
        const unit = await env.ownerUnit();
        const m = await env.register(env.owner, '冷氣', { rentalUnitId: unit.unitId });
        const caseId = await signedCase(unit.unitId, [m]);
        const { id } = await repair(caseId, 0);
        const change = () => sql('UPDATE org.repair_records SET movable_id = NULL WHERE id = $1', [id]);
        await expect(change()).rejects.toThrow(/動產編號寫入後不得修改/);
        await sql(`UPDATE org.repair_records SET state = 'completed', completed_at = now(), completed_on = reported_on, cost = 0, payer = 'lessor' WHERE id = $1`, [id]);
        await expect(change()).rejects.toThrow(/不得修改/);
        await expect(sql('DELETE FROM org.repair_records WHERE id = $1', [id])).rejects.toThrow(/不得刪除/);
      });
    });
  });
}
