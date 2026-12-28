import { checkAccess } from '../authorize';
// 直接匯入檔案，不經過 case-store 的彙總檔：case-store 的結束此案件會匯入 pending-cancellation，經過彙總檔會循環匯入
import { getCase } from '../case-store/repository';
import { lockCase, lockMandatesOf } from '../case-store/case-lock';
import type { OrgTx } from '../pg/with-tx';
import { parseDate } from '../receivables/dates';
import { cancelStateAllowed, periodCancellers, type CancelCaller } from './cancel-authority';
import { cancelPeriodsAfterTermination } from './open';

export type TerminatePeriodsResult =
  /** releasedToPrepaid：這次取消的期別上原本配的租金，轉成預收租金的金額（#1784）。沒有時是 0。 */
  | { ok: true; cancelledPeriods: string[]; releasedToPrepaid: number }
  | { ok: false; reason: 'not_found' | 'wrong_state' | 'invalid_date' }
  | { ok: false; reason: 'out_of_term'; termStart: string | null; termEnd: string | null }
  /** 案件沒有記下終止日：結束原因不是提前終止、退租取消過，或沒有發起退租的紀錄（#1784）。 */
  | { ok: false; reason: 'no_termination_date' }
  /** 送來的終止日和案件的終止日不同（#1784）。terminationDate 是案件的終止日（欄位名稱和 #1603 的回應相同）。 */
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
 * 提前終止後取消應收期別（R14，ADR-0050 決議 5）。取消不能復原（資料庫觸發器擋 cancelled 回 active）。
 * 終止日格式或日期不合法回 invalid_date，什麼都不改。終止日不得早於租期開始，也不得晚於租期結束（#1038），超出時回 out_of_term。
 *
 * #1784：
 * - 先鎖住案件再讀狀態：和入帳確認、結案同一把鎖，取消期別與入帳依序進行，配置不會落在正要取消的期別上。
 * - 終止日必須等於案件的終止日（readTermination，唯一的來源）。案件沒有終止日回 no_termination_date，不同回 termination_date_mismatch，
 *   都什麼都不改：取消不能復原，不得用另一個日期取消。
 * - 配在被取消期別上的租金同一個交易轉回預收租金（cancelPeriodsAfterTermination）。
 * - 案件的狀態（cancelStateAllowed）：結算中都可以。退租中只有屋主、而且屋主有「結束此案件」的出口時可以
 *   （委託已失效的代管租賃、租期屆滿的包租）：那條出口直接從退租中結案，不先取消就沒有機會取消。其餘回 wrong_state。
 *   屋主使用代辦帳號時，由業者的管理員代為取消，條件和屋主相同。
 * - 誰能取消（委託有沒有效、範圍含不含收租、包租能不能結束、屋主能不能登入），在鎖住委託管理案件與案件之後再判斷一次，
 *   每一種呼叫者都一樣。route 的授權在鎖之前，等鎖的期間委託可能已經終止；取消不能復原，不得用等鎖之前的授權寫入。
 *   不再輪到這個人時回 not_found，和沒有權限相同。
 *
 * 身分與角色由呼叫端先確認：主辦組織用 hostCancelCaller()，屋主是案件的 lessor。`caller` 是呼叫者走哪一條路，預設主辦組織。
 */
export async function terminateCasePeriods(tx: OrgTx, caseId: string, terminationDate: string, caller: CancelCaller = 'host_org'): Promise<TerminatePeriodsResult> {
  try {
    parseDate(terminationDate);
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, reason: 'invalid_date' };
    throw error;
  }
  await lockMandatesOf(tx, caseId);
  await lockCase(tx, caseId);
  const kase = await getCase(tx, caseId);
  if (!kase || kase.kind !== 'lease') return { ok: false, reason: 'not_found' };
  if (!cancelStateAllowed(kase.state, caller)) return { ok: false, reason: 'wrong_state' };
  if (!(await periodCancellers(tx, caseId, caller)).includes(caller)) return { ok: false, reason: 'not_found' };
  const bounds = await leaseTermBounds(tx, caseId);
  if (!withinTerm(terminationDate, bounds)) return { ok: false, reason: 'out_of_term', ...bounds };
  const recorded = await readTermination(tx, caseId);
  if (recorded.kind !== 'date') return { ok: false, reason: 'no_termination_date' };
  if (recorded.date !== terminationDate) return { ok: false, reason: 'termination_date_mismatch', terminationDate: recorded.date };
  return { ok: true, ...(await cancelPeriodsAfterTermination(tx, caseId, terminationDate, { forProxyOwner: caller === 'host_admin_for_owner' })) };
}

/**
 * 呼叫者有沒有以主辦組織的身分取消這個案件應收期別的授權（`ledger.cancel_periods`）。POST cancel-periods 與 GET settlement 的 `canCancelPeriods` 共用這一份判斷。
 * 只有主辦組織的路徑算數：以案件成員身分（別的組織的出租人）通過動作表也回 false；屋主另走 periodCancellers（cancel-authority.ts）。
 * 代管案件的業者要委託範圍含收租，沒有生效中的委託或範圍不含時回 false。動作表在進行中的三個狀態都放行，案件狀態由 `terminateCasePeriods` 另外檢查。
 * 接著要取消時傳 `forWrite: true`（同 `checkAccess`）；只給畫面用時不傳。
 */
export async function hasCancelPeriodsAccess(tx: OrgTx, caseId: string, options: { forWrite?: boolean } = {}): Promise<boolean> {
  const access = await checkAccess(tx, 'ledger.cancel_periods', { type: 'case', id: caseId }, options);
  return access.allowed && access.grant.via === 'host_org';
}

/** 呼叫者的角色能不能代使用代辦帳號的屋主取消（`ledger.cancel_periods_for_owner`：代管租賃的管理員）。現在有沒有輪到由 periodCancellers 判斷。 */
export async function hasCancelForOwnerAccess(tx: OrgTx, caseId: string, options: { forWrite?: boolean } = {}): Promise<boolean> {
  const access = await checkAccess(tx, 'ledger.cancel_periods_for_owner', { type: 'case', id: caseId }, options);
  return access.allowed && access.grant.via === 'host_org';
}

/**
 * 主辦組織的人員取消應收期別時走哪一條路。POST cancel-periods、GET cancel-periods 與 GET settlement 共用。
 * - `host_org`：以業者自己的授權（hasCancelPeriodsAccess）。案件狀態由 terminateCasePeriods 另外檢查。
 * - `host_admin_for_owner`：業者自己沒有授權，但現在輪到使用代辦帳號、不能登入的屋主，而呼叫者是管理員。
 * - `null`：不能取消。
 */
export async function hostCancelCaller(tx: OrgTx, caseId: string, options: { forWrite?: boolean } = {}): Promise<Exclude<CancelCaller, 'lessor'> | null> {
  if (await hasCancelPeriodsAccess(tx, caseId, options)) return 'host_org';
  if (!(await hasCancelForOwnerAccess(tx, caseId, options))) return null;
  return (await periodCancellers(tx, caseId, 'host_admin_for_owner')).includes('host_admin_for_owner') ? 'host_admin_for_owner' : null;
}

/**
 * 主辦組織的人員現在能不能取消應收期別，給畫面決定要不要顯示按鈕與確認文字。
 * canCancel：走得到其中一條路，而且現在真的輪到他（periodCancellers）。不在能取消的狀態時 POST 回 409 wrong_state，這裡是 false。
 * forOwner：這次是代使用代辦帳號的屋主取消。
 */
export async function hostCancelStatus(tx: OrgTx, caseId: string): Promise<{ canCancel: boolean; forOwner: boolean }> {
  const caller = await hostCancelCaller(tx, caseId);
  if (caller === null || !(await periodCancellers(tx, caseId, caller)).includes(caller)) return { canCancel: false, forOwner: false };
  return { canCancel: true, forOwner: caller === 'host_admin_for_owner' };
}

/**
 * 案件的終止日讀出來的樣子。
 * - `none`：沒有終止日。沒有發起退租、結束原因是到期或沒有記錄，或退租取消過（之前記下的終止日不再算數）。
 * - `date`：提前終止，終止日是 `date`。
 * - `invalid`：結束原因是提前終止，卻沒有合法的終止日。正常的入口填不出來（發起退租會檢查），直接寫資料才會有。
 */
export type Termination = { kind: 'none' } | { kind: 'date'; date: string } | { kind: 'invalid' };

/**
 * 案件終止日唯一的來源（#1784）。讀取（getTerminationDate）、取消應收期別、結算與結束此案件的檢查都從這裡拿，
 * 由 termination-date-source.guard.test.ts 守住：別的檔不得自己讀發起退租事件的終止日。
 *
 * 取最新一筆真的改了狀態的「發起退租」或「取消退租」事件（和資料庫的期間終點 registry.mirror_case_termination 相同）：
 * - 最新的是取消退租（move_out_cancelled）：案件回到生效中，沒有終止日。重新發起退租時以新的那一筆為準，不回頭找舊的。
 * - 最新的是發起退租（move_out_started）：結束原因是提前終止才有終止日（#1038）。
 * 哪一筆最新看寫入順序（seq，migration 0630），不看事件編號與時間：那兩個是各個服務行程自己產生的，可能和轉移的先後相反。
 * 0630 之前的事件沒有 seq，一律比有的舊，彼此之間照舊看編號。
 * 終止日之後要能更正時（#1603 的終止通知），更正後的日期接在這個函式裡，其他地方不必改。
 * 權限由呼叫端先確認。
 */
export async function readTermination(tx: OrgTx, caseId: string): Promise<Termination> {
  const { rows } = await tx.query<{ type: string; payload: Record<string, unknown> }>(
    `SELECT type, payload FROM org.case_events WHERE case_id = $1 AND type IN ('move_out_started', 'move_out_cancelled') AND from_state IS DISTINCT FROM to_state
      ORDER BY seq DESC NULLS LAST, id DESC LIMIT 1`,
    [caseId],
  );
  const event = rows[0];
  if (!event || event.type !== 'move_out_started') return { kind: 'none' };
  const payload = event.payload;
  if (!payload || payload.endReason !== 'early_termination') return { kind: 'none' };
  const date = payload.terminationDate;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { kind: 'invalid' };
  try {
    parseDate(date);
  } catch (error) {
    if (error instanceof RangeError) return { kind: 'invalid' };
    throw error;
  }
  return { kind: 'date', date };
}

/**
 * 案件的終止日（#1038），給畫面與回應用：提前終止才有值，其他情況（含終止日不合法的異常資料）是 null。
 * 來源是 readTermination。權限由呼叫端先確認。
 */
export async function getTerminationDate(tx: OrgTx, caseId: string): Promise<string | null> {
  const termination = await readTermination(tx, caseId);
  return termination.kind === 'date' ? termination.date : null;
}
