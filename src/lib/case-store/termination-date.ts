import type { OrgTx } from '../pg/with-tx';
import { parseDate } from '../receivables/dates';

/**
 * 案件的終止日（#1038）。這是終止日唯一的來源（#1786）：取消應收期別、結算頁、「結束此案件」與之後多收租金的計算都讀這裡。
 * 規則和資料庫的期間終點（registry.case_terms.terminated_on，migration 0514 的 mirror_case_termination）相同：
 * 看最近一筆真的改了狀態的發起退租或取消退租事件。是發起退租、原因是提前終止（含雙方同意提前終止）時回它記的終止日；
 * 是取消退租、原因是到期或沒有記錄、或日期不合法時是 null，不回頭找更早的。
 * 權限由呼叫端先確認。
 */
export async function getTerminationDate(tx: OrgTx, caseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ type: string; payload: Record<string, unknown> }>(
    `SELECT type, payload FROM org.case_events
      WHERE org_id = current_setting('app.org_id', true) AND case_id = $1
        AND type IN ('move_out_started', 'move_out_cancelled') AND from_state IS DISTINCT FROM to_state
      ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    [caseId],
  );
  if (rows[0]?.type !== 'move_out_started') return null;
  const payload = rows[0].payload;
  if (!payload || payload.endReason !== 'early_termination') return null;
  const date = payload.terminationDate;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  try {
    parseDate(date);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  return date;
}
