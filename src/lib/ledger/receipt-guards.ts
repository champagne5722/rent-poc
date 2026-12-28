// 入帳日期與押金金額填錯時擋下（#1721）。只給 confirmReceipt 用。
//
// 呼叫前必須已經鎖住押金台帳（FOR UPDATE）：同一件案件的兩筆押金依序判斷，後到的讀得到先到的餘額。
// 資料庫有同一組規則的觸發器（migration 0622），入帳日的下限兩邊用同一個函式 org.case_receipt_floor 算。
// 這裡是讓使用者看得懂的那一層，資料庫擋的是沒有經過這裡的寫入。

import { getDepositBalance, getDepositLedger } from '../case-ledger/reads';
import type { OrgTx } from '../pg/with-tx';
import type { ConfirmReceiptFailure, ReceiptCandidate } from './receipt-types';

/**
 * 這筆入帳的日期與押金金額對不對。可以登錄回 null，不可以回原因。
 * - 入帳日不得晚於今天（台北，control.clock_now()：網站永遠是資料庫時間，只有示範資料的種子能撥時鐘）。
 * - 入帳日不得早於簽約日；租約先開始、之後才簽的（補登的舊約），不得早於租約開始日。沒有簽約日的紀錄時不猜，擋下請人補。
 * - 押金餘額加上這一筆不得超過約定金額。看餘額而不是累計已收：扣抵或返還之後補收差額仍能登錄，續約從上一件轉入的押金也算在內。
 */
export async function refuseReceipt(tx: OrgTx, candidate: ReceiptCandidate): Promise<ConfirmReceiptFailure | null> {
  const { rows } = await tx.query<{ latest: string; signed_on: string | null; earliest: string | null }>(
    `SELECT to_char((control.clock_now() AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS latest,
            to_char(f.signed_on, 'YYYY-MM-DD') AS signed_on,
            to_char(f.earliest, 'YYYY-MM-DD') AS earliest
       FROM org.case_receipt_floor($1) f`,
    [candidate.caseId],
  );
  if (!rows[0]) throw new Error(`讀不到案件 ${candidate.caseId} 的入帳日下限`);
  const { latest, signed_on: signedOn, earliest } = rows[0];
  // 日期都是 YYYY-MM-DD，字串比較即可
  if (candidate.valueDate > latest) return { code: 'value_date_in_future', latest };
  if (earliest === null) return { code: 'signing_date_missing' };
  if (candidate.valueDate < earliest) return { code: 'value_date_before_lease', earliest, basis: earliest === signedOn ? 'signed_on' : 'term_start' };

  if (candidate.purpose === 'security_deposit') {
    const expectedAmount = (await getDepositLedger(tx, candidate.caseId))?.expectedAmount ?? 0;
    const balance = await getDepositBalance(tx, candidate.caseId);
    if (balance + candidate.amount > expectedAmount) {
      return { code: 'deposit_exceeds_expected', expectedAmount, balance, acceptable: Math.max(0, expectedAmount - balance) };
    }
  }
  return null;
}
