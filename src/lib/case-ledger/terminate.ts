import { getCase } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import { parseDate } from '../receivables/dates';
import { cancelPeriodsAfterTermination } from './open';

export type TerminatePeriodsResult = { ok: true; cancelledPeriods: string[] } | { ok: false; reason: 'not_found' | 'wrong_state' | 'invalid_date' };

/**
 * 提前終止後取消應收期別（R14，ADR-0050 決議 5）。案件必須在結算中：取消不能復原（資料庫觸發器擋 cancelled 回 active），
 * 而取消退租只在退租中，所以結算中之後才不會有「取消退租卻回不去」的情況。終止日格式或日期不合法回 invalid_date，什麼都不改。
 * 權限由呼叫端先 authorize()。
 */
export async function terminateCasePeriods(tx: OrgTx, caseId: string, terminationDate: string): Promise<TerminatePeriodsResult> {
  try {
    parseDate(terminationDate);
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, reason: 'invalid_date' };
    throw error;
  }
  const kase = await getCase(tx, caseId);
  if (!kase || kase.kind !== 'lease') return { ok: false, reason: 'not_found' };
  if (kase.state !== 'settling') return { ok: false, reason: 'wrong_state' };
  return { ok: true, cancelledPeriods: await cancelPeriodsAfterTermination(tx, caseId, terminationDate) };
}
