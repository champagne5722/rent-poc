import { checkAccess } from '../authorize';
import { getCase } from '../case-store';
import type { OrgTx } from '../pg/with-tx';
import { parseDate } from '../receivables/dates';
import { effectiveNoticeOf } from '../termination-notices/read';
import { cancelPeriodsAfterTermination } from './open';

export type TerminatePeriodsResult =
  | { ok: true; cancelledPeriods: string[] }
  | { ok: false; reason: 'not_found' | 'wrong_state' | 'invalid_date' }
  | { ok: false; reason: 'out_of_term'; termStart: string | null; termEnd: string | null }
  /** 送來的終止日和有效的終止通知不同（#1603）。terminationDate 是通知的終止日。 */
  | { ok: false; reason: 'termination_date_mismatch'; terminationDate: string };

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
 * 案件有終止通知時（#1603），終止日必須等於有效那一筆通知的終止日，不同時回 termination_date_mismatch，什麼都不改：
 * 讀取（getTerminationDate）用有效的通知，寫入也用同一個來源。案件已在結算中，通知不能再更正，所以檢查之後不會再變。
 * 權限由呼叫端先用 hasCancelPeriodsAccess() 確認（只放行主辦組織的路徑，不能用 authorize() 取代）。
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
  // 有終止通知時，終止日只有一個：有效的那一筆。通知更正過之後，畫面或舊請求帶來的舊日期不得用來取消期別（取消不能復原）
  const notice = await effectiveNoticeOf(tx, caseId);
  if (notice && notice.terminationDate !== terminationDate) return { ok: false, reason: 'termination_date_mismatch', terminationDate: notice.terminationDate };
  return { ok: true, cancelledPeriods: await cancelPeriodsAfterTermination(tx, caseId, terminationDate) };
}

/**
 * 呼叫者有沒有取消這個案件應收期別的授權（`ledger.cancel_periods`）。POST cancel-periods 與 GET settlement 的 `canCancelPeriods` 共用這一份判斷。
 * 只有主辦組織的路徑算數：以案件成員身分（別的組織的出租人）通過動作表也回 false。
 * 代管案件的業者要委託範圍含收租，沒有生效中的委託或範圍不含時回 false。動作表在進行中的三個狀態都放行，案件狀態由 `terminateCasePeriods` 另外檢查。
 * 接著要取消時傳 `forWrite: true`（同 `checkAccess`）；只給畫面用時不傳。
 */
export async function hasCancelPeriodsAccess(tx: OrgTx, caseId: string, options: { forWrite?: boolean } = {}): Promise<boolean> {
  const access = await checkAccess(tx, 'ledger.cancel_periods', { type: 'case', id: caseId }, options);
  return access.allowed && access.grant.via === 'host_org';
}

/**
 * 呼叫者現在能不能取消應收期別，給畫面決定要不要顯示按鈕：有授權（`hasCancelPeriodsAccess`），而且案件在結算中。
 * 取消不能復原，所以只在結算中做；不在結算中時 POST 回 409 wrong_state，這裡回 false。
 */
export async function canCancelPeriods(tx: OrgTx, caseId: string): Promise<boolean> {
  if (!(await hasCancelPeriodsAccess(tx, caseId))) return false;
  const kase = await getCase(tx, caseId);
  return kase?.kind === 'lease' && kase.state === 'settling';
}

/**
 * 案件的終止日（#1038）：最新一筆發起退租事件（move_out_started）記下的終止日。
 * 結束原因不是提前終止（到期、沒有記錄），或沒有發起退租事件時是 null。最新一筆是到期時也是 null，不回頭找舊的。
 * 有終止通知時用有效的那一筆（#1603）：發起退租的事件寫入後不能改，更正只在通知上。
 * 權限由呼叫端先確認。
 */
export async function getTerminationDate(tx: OrgTx, caseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ payload: Record<string, unknown> }>(
    `SELECT payload FROM org.case_events WHERE case_id = $1 AND type = 'move_out_started' ORDER BY id DESC LIMIT 1`,
    [caseId],
  );
  const payload = rows[0]?.payload;
  if (!payload || payload.endReason !== 'early_termination') return null;
  const notice = await effectiveNoticeOf(tx, caseId);
  if (notice) return notice.terminationDate;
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
