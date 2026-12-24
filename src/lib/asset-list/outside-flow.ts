import type { OrgTx } from '../pg/with-tx';
import type { OutsideFlow } from './flow';

// 別的組織造成的流動狀況（#1114）。入口與條件在資料庫（migration 0470）：registry.unit_outside_flow。
// 只回狀態碼，沒有那一列代表「讀不到、不存在，或沒有這種狀況」，三者不可區分。

/**
 * 誰能呼叫：已在 `inOrgTx` 內的組織。只問呼叫者持有的租賃單位（自己登錄的，或因為有效的委託而看得到的）。
 * 回傳：有狀況的單位 → 狀態碼。沒有的單位不在 Map 裡。
 */
export async function readOutsideFlow(tx: OrgTx, unitIds: readonly string[]): Promise<Map<string, OutsideFlow>> {
  if (unitIds.length === 0) return new Map();
  const { rows } = await tx.query<{ unit_id: string; code: OutsideFlow }>(`SELECT unit_id, code FROM registry.unit_outside_flow($1::text[])`, [[...unitIds]]);
  return new Map(rows.map((r) => [r.unit_id, r.code]));
}
