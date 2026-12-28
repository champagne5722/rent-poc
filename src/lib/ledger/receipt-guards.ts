// 入帳確認在鎖內做的三項檢查（#1721）：案件狀態、入帳日的範圍、押金上限。
// 只給 confirmReceipt 用。分成獨立的檔，confirm-receipt.ts 只多兩個呼叫。
//
// 為什麼在鎖內：route 的權限檢查（動作表的案件狀態）在鎖之前，同時送出的結案可能在檢查與寫入之間提交。
// 這裡先鎖住案件列（和結案、取消應收期別同一把鎖），再讀狀態，所以入帳與結案只會有一個先成立，另一個照最新的狀態判斷。
// 資料庫另有觸發器擋下已結束的案件新增分錄（migration 0620），這裡是讓使用者看得懂的那一層。

import { ledgerActions } from '../access/actions/ledger';
import { getDepositBalance, getDepositLedger } from '../case-ledger/reads';
import { lockCase } from '../case-store/case-lock';
import type { OrgTx } from '../pg/with-tx';
import type { ConfirmReceiptFailure, ReceiptCandidate } from './receipt-types';

/** 能登錄入帳的案件狀態，和動作表的 ledger.record_payment 同一份。 */
const RECEIPT_STATES: readonly string[] = ledgerActions['ledger.record_payment'].states;

/**
 * 補登的下限：入帳日不得早於租期開始日往前這麼多天。
 * 簽約時收的押金與第一期租金會早於起租日，所以不能用起租日當下限；一年以上就不像是這份租約的款項。
 * 這個數字規格沒有寫，是 #1721 先採的保守值，待使用者決定。
 */
export const RECEIPT_EARLIEST_DAYS_BEFORE_TERM = 366;
/** 案件沒有租期、也沒有應收期別時的下限：今天往前這麼多年。同上，待使用者決定。 */
export const RECEIPT_EARLIEST_YEARS_WITHOUT_TERM = 10;

/**
 * 鎖住案件並回傳鎖住之後的狀態。案件不存在或讀不到時回 null。
 * 上鎖順序是經手紀錄（授權時）、合約、案件、押金台帳、稽核鏈，和結案、續約結束相同。
 */
export async function lockReceiptCase(tx: OrgTx, caseId: string): Promise<string | null> {
  await lockCase(tx, caseId);
  const { rows } = await tx.query<{ state: string }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
  return rows[0]?.state ?? null;
}

/**
 * 入帳日能接受的第一天與最後一天（都含）。
 * 最後一天是今天（台北，control.clock_now()：網站永遠是資料庫時間，只有示範資料的種子能撥時鐘）：入帳確認記的是已經收到的款項。
 * 第一天是租期開始日往前 366 天。租期取案件的租期，案件沒有時取最早的應收期別起日（和取消應收期別的 leaseTermBounds 同一個來源）；
 * 都沒有時是今天往前 10 年。
 */
export async function receiptDateWindow(tx: OrgTx, caseId: string): Promise<{ earliest: string; latest: string }> {
  const { rows } = await tx.query<{ earliest: string; latest: string }>(
    `SELECT to_char(coalesce(
              coalesce(c.term_start, (SELECT min(p.period_start) FROM org.receivable_periods p WHERE p.org_id = c.org_id AND p.case_id = c.id)) - $2::int,
              (t.today - make_interval(years => $3::int))::date), 'YYYY-MM-DD') AS earliest,
            to_char(t.today, 'YYYY-MM-DD') AS latest
       FROM org.cases c, (SELECT (control.clock_now() AT TIME ZONE 'Asia/Taipei')::date AS today) t
      WHERE c.id = $1 AND c.org_id = current_setting('app.org_id', true)`,
    [caseId, RECEIPT_EARLIEST_DAYS_BEFORE_TERM, RECEIPT_EARLIEST_YEARS_WITHOUT_TERM],
  );
  if (!rows[0]) throw new Error(`讀不到案件 ${caseId} 的入帳日範圍`);
  return rows[0];
}

/**
 * 這筆入帳現在能不能登錄。能登錄回 null，不能回失敗原因。呼叫前必須已經鎖住案件與押金台帳。
 * - 案件狀態：必須是動作表允許入帳的狀態（生效中、退租中、結算中）。
 * - 入帳日：必須在 receiptDateWindow 的範圍內。
 * - 押金：押金餘額加上這一筆不得超過約定金額。用餘額而不是累計已收：扣抵或返還之後補收差額仍能登錄，
 *   續約時從上一件轉入的押金也算在內（PR #1715 的 deposit_transferred_in 貸記這件案件的押金），所以調高押金的續約只能再收差額。
 *   超過時直接擋下，不提供確認後放行：押金超過約定金額沒有正當的情況，要改約定金額是另一件事（待使用者決定）。
 */
export async function refuseReceipt(tx: OrgTx, candidate: ReceiptCandidate, caseState: string | null): Promise<ConfirmReceiptFailure | null> {
  if (caseState === null || !RECEIPT_STATES.includes(caseState)) return { code: 'wrong_state' };

  const window = await receiptDateWindow(tx, candidate.caseId);
  // 日期都是 YYYY-MM-DD，字串比較即可
  if (candidate.valueDate < window.earliest || candidate.valueDate > window.latest) return { code: 'value_date_out_of_range', ...window };

  if (candidate.purpose === 'security_deposit') {
    const ledger = await getDepositLedger(tx, candidate.caseId);
    const expectedAmount = ledger?.expectedAmount ?? 0;
    const balance = await getDepositBalance(tx, candidate.caseId);
    if (balance + candidate.amount > expectedAmount) {
      return { code: 'deposit_exceeds_expected', expectedAmount, balance, acceptable: Math.max(0, expectedAmount - balance) };
    }
  }
  return null;
}
