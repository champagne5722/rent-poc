import { getCase } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import { parseDate } from '../receivables/dates';
import { cancelPeriodsAfterTermination } from './open';

export type TerminatePeriodsResult =
  | { ok: true; cancelledPeriods: string[] }
  | { ok: false; reason: 'not_found' | 'wrong_state' | 'invalid_date' }
  | { ok: false; reason: 'out_of_term'; termStart: string | null; termEnd: string | null };

/** 租期的第一天與最後一天（含）。案件沒有租期時，以應收期別最早的起日與最晚的迄日補上。都沒有時是 null，不檢查那一端。 */
export async function leaseTermBounds(tx: OrgTx, caseId: string): Promise<{ termStart: string | null; termEnd: string | null }> {
  const { rows } = await tx.query<{ term_start: string | null; term_end: string | null }>(
    `SELECT to_char(coalesce(c.term_start, (SELECT min(p.period_start) FROM org.receivable_periods p WHERE p.org_id = c.org_id AND p.case_id = c.id)), 'YYYY-MM-DD') AS term_start,
            to_char(coalesce(c.term_end, (SELECT max(p.period_end) FROM org.receivable_periods p WHERE p.org_id = c.org_id AND p.case_id = c.id)), 'YYYY-MM-DD') AS term_end
       FROM org.cases c
      WHERE c.id = $1 AND c.org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return { termStart: rows[0]?.term_start ?? null, termEnd: rows[0]?.term_end ?? null };
}

/** 終止日在不在租期內（含第一天與最後一天）。日期都是 YYYY-MM-DD，字串比較即可。 */
export function withinTerm(date: string, bounds: { termStart: string | null; termEnd: string | null }): boolean {
  if (bounds.termStart !== null && date < bounds.termStart) return false;
  if (bounds.termEnd !== null && date > bounds.termEnd) return false;
  return true;
}

/**
 * 提前終止後取消應收期別（R14，ADR-0050 決議 5）。案件必須在結算中：取消不能復原（資料庫觸發器擋 cancelled 回 active），
 * 而取消退租只在退租中，所以結算中之後才不會有「取消退租卻回不去」的情況。終止日格式或日期不合法回 invalid_date，什麼都不改。
 * 終止日不得早於租期開始，也不得晚於租期結束（#1038），超出時回 out_of_term，什麼都不改。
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
  const bounds = await leaseTermBounds(tx, caseId);
  if (!withinTerm(terminationDate, bounds)) return { ok: false, reason: 'out_of_term', ...bounds };
  return { ok: true, cancelledPeriods: await cancelPeriodsAfterTermination(tx, caseId, terminationDate) };
}
