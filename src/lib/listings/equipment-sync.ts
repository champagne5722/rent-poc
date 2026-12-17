// 刊登上的設備是由動產帶入的快照（ADR-0111 決議 5）。發布時帶入當下的動產。
// 刊登中的刊登，動產有變動時跟著更新：廣告內容必須與事實相符（條例第 13 條第 1 項），搬走的設備不得繼續出現在前台。
// 草稿與已下架的不更新，重新發布時才帶入。
import { equipmentByUnit } from '../movables/equipment';
import type { OrgTx } from '../pg/with-tx';

/** 動產變動的同一個交易呼叫。units 是變動前後的租賃單位，空值略過。 */
export async function syncPublishedEquipment(tx: OrgTx, units: readonly (string | null)[]): Promise<void> {
  const unitIds = [...new Set(units.filter((u): u is string => u !== null))];
  if (unitIds.length === 0) return;
  const byUnit = await equipmentByUnit(tx, unitIds);
  for (const unitId of unitIds) {
    await tx.query(`UPDATE org.listings SET equipment = $2::jsonb WHERE rental_unit_id = $1 AND status = 'published' AND equipment IS DISTINCT FROM $2::jsonb`, [
      unitId,
      JSON.stringify(byUnit.get(unitId) ?? []),
    ]);
  }
}
