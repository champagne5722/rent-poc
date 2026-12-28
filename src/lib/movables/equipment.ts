import { equipmentListOf, type AnnexMovable } from '@/lib/equipment';
import type { ContractType } from '@/lib/labels';
import type { OrgTx } from '@/lib/pg/with-tx';
import type { EquipmentItem, MovableCategoryNature } from '@/lib/types';

// 租賃單位裡使用中的動產，給物件的設備顯示、刊登的快照與合約的設備附件用（#516、#517、#527）。

interface UnitMovableRow {
  rental_unit_id: string;
  id: string;
  kind_name: string;
  nature: MovableCategoryNature;
  name: string | null;
  quantity: number;
}

/** 目前組織自己放在這些租賃單位裡的使用中動產，依登記順序。別的組織放在同一個租賃單位的不在內。 */
async function ownMovablesIn(tx: OrgTx, rentalUnitIds: readonly string[]): Promise<UnitMovableRow[]> {
  if (rentalUnitIds.length === 0) return [];
  const { rows } = await tx.query<UnitMovableRow>(
    `SELECT m.rental_unit_id, m.id, v.name AS kind_name, c.nature, m.name, m.quantity
       FROM org.movables m
       JOIN org.equipment_vocabulary v ON v.org_id = m.org_id AND v.id = m.kind_id
       JOIN org.movable_categories c ON c.org_id = v.org_id AND c.id = v.category_id
      WHERE m.status = 'in_use' AND m.rental_unit_id = ANY($1::text[])
      ORDER BY m.id`,
    [[...rentalUnitIds]],
  );
  return rows;
}

/** 各租賃單位的設備清單（顯示用），依租賃單位編號。沒有動產的租賃單位不在結果裡。 */
export async function equipmentByUnit(tx: OrgTx, rentalUnitIds: readonly string[]): Promise<Map<string, EquipmentItem[]>> {
  const grouped = new Map<string, UnitMovableRow[]>();
  for (const row of await ownMovablesIn(tx, rentalUnitIds)) grouped.set(row.rental_unit_id, [...(grouped.get(row.rental_unit_id) ?? []), row]);
  return new Map([...grouped].map(([unitId, rows]) => [unitId, equipmentListOf(rows.map((r) => ({ kindName: r.kind_name, nature: r.nature, quantity: r.quantity })))]));
}

/** 受託的管理方讀到的屋主動產。replacedIds 是它取代過的所有舊編號，近的在前。 */
export interface OnBehalfMovable extends AnnexMovable {
  replacedIds: string[];
}

/**
 * 產權擁有方放在委託租賃單位的使用中動產（#515）。只給代管租賃案件的主辦組織。
 * 判定在資料庫：不是代管案件、不是自己的案件、委託已結束，都是空陣列，與屋主沒有動產相同。
 * 屋主處理接手的案件時，回屋主自己放在這個租賃單位裡的動產（#1594）；提供者照樣是產權擁有方。
 */
export async function ownerMovablesForCase(tx: OrgTx, caseId: string): Promise<OnBehalfMovable[]> {
  const { rows } = await tx.query<{ movable_id: string; kind_name: string; category_nature: MovableCategoryNature; name: string | null; quantity: number; replaced_ids: string[] }>(
    'SELECT movable_id, kind_name, category_nature, name, quantity, replaced_ids FROM registry.on_behalf_movables($1)',
    [caseId],
  );
  return rows.map((r) => ({
    movableId: r.movable_id,
    provider: 'owner' as const,
    kindName: r.kind_name,
    model: r.name,
    quantity: r.quantity,
    nature: r.category_nature,
    replacedIds: r.replaced_ids,
  }));
}

/**
 * 能放進設備附件的動產：主辦組織自己的在前，產權擁有方的在後，都是放在這個租賃單位裡的使用中動產。
 * 產權擁有方的只給租賃合約。包租與轉租合約只列主辦組織自己登記的（#461 定案 D6）。
 */
export async function annexMovables(tx: OrgTx, input: { rentalUnitId: string; contractType: ContractType; caseId: string | null }): Promise<AnnexMovable[]> {
  const own = (await ownMovablesIn(tx, [input.rentalUnitId])).map(
    (r): AnnexMovable => ({ movableId: r.id, provider: 'host', kindName: r.kind_name, model: r.name, quantity: r.quantity, nature: r.nature }),
  );
  if (input.contractType !== 'lease' || !input.caseId) return own;
  const owners = await ownerMovablesForCase(tx, input.caseId);
  return [...own, ...owners.map(({ replacedIds: _replacedIds, ...movable }) => (void _replacedIds, movable))];
}
