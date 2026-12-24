import type { OrgTx } from '@/lib/pg/with-tx';
import { missingPremisesItems } from './missing';
import { PREMISES_MARK_VERSION, type PremisesMark, type PropertyPremisesMark } from './types';

// 物件的登記標示的讀寫（#1480，migration 0490_premises_marks）。registry 只能經定義者函式讀寫。
// 讀寫的條件由資料庫決定，這裡只轉形狀：讀哪一份、能不能改、寫在哪一個錨點，都看 migration 的檔頭。

interface MarkRow {
  mark: PremisesMark | null;
  version: number | null;
  updated_at: Date | null;
  can_edit: boolean;
}

/** 讀租賃單位所屬物件的登記標示。呼叫者組織沒有持有這個單位時回 null，與單位不存在相同。 */
export async function readPremisesMark(tx: OrgTx, unitId: string): Promise<PropertyPremisesMark | null> {
  const { rows } = await tx.query<MarkRow>('SELECT mark, version, updated_at, can_edit FROM registry.get_premises_mark($1)', [unitId]);
  const row = rows[0];
  if (!row) return null;
  return {
    mark: row.mark,
    missing: missingPremisesItems(row.mark),
    can_edit: row.can_edit === true,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

/**
 * 寫入的結果，照資料庫函式的代碼：
 * - ok：已整份取代。
 * - not_found：呼叫者組織沒有持有這個單位。
 * - read_only：呼叫者只因為申請而持有（業者）。
 * - archived：呼叫者自己指向這個單位的物件列都已封存。
 * - not_verified：物件已成立，但呼叫者在這個物件上沒有已核對的所有權。
 */
export type WritePremisesMarkResult = 'ok' | 'not_found' | 'read_only' | 'archived' | 'not_verified';

/** 整份取代租賃單位所屬物件的登記標示。mark 必須先經過 parsePremisesMark。 */
export async function writePremisesMark(tx: OrgTx, unitId: string, mark: PremisesMark, userId: string | null): Promise<WritePremisesMarkResult> {
  const { rows } = await tx.query<{ result: WritePremisesMarkResult }>('SELECT result FROM registry.put_premises_mark($1, $2::jsonb, $3, $4)', [
    unitId,
    JSON.stringify(mark),
    PREMISES_MARK_VERSION,
    userId,
  ]);
  return rows[0]?.result ?? 'not_found';
}
