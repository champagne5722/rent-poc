import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';

// 委託管理合約草稿擬好之後，通知屋主填委託人的戶籍地址、通訊地址與聯絡電話（GitHub #252，migration 0085_request_grants_and_cases）。
// 三項只由委託人自己填（公告應記載事項第 15 點），業者填不了。沒有這則通知時，屋主只能自己進合約頁才知道。
//
// 寫入由資料庫函式 `registry.notify_mandator_fill_contact` 做，因為通知要寫進屋主組織，業者組織的交易寫不進去。
// 不重複通知由資料庫的唯一鍵 `notifications_mandator_fill_once` 保證，這裡不另外檢查。
// 業者再請委託人處理（#1321，POST /api/contracts/[id]/mandator-reminder）也呼叫這裡：屋主讀過還沒處理時，函式再寫一則
// `mandate.fill_contact_again`；還有沒讀的回 already_notified。範本 v3 起，委託人還沒選電子通知也算還要處理（migration 0462）。
// 代辦申請的屋主沒有能登入的帳號，函式不通知（三項由屋主在代辦確認頁填）。

export type MandatorFillNoticeOutcome = 'notified' | 'already_notified' | 'proxy_owner' | 'not_needed' | 'not_found';

const OUTCOMES: readonly MandatorFillNoticeOutcome[] = ['notified', 'already_notified', 'proxy_owner', 'not_needed', 'not_found'];

/** 通知屋主填委託人資料。呼叫端是業者組織的交易，案件必須是這個組織的委託管理案件。回結果代碼，不回任何資料。 */
export async function notifyMandatorToFillContact(tx: OrgTx, mandateCaseId: string): Promise<MandatorFillNoticeOutcome> {
  const { rows } = await tx.query<{ outcome: string }>('SELECT outcome FROM registry.notify_mandator_fill_contact($1, $2)', [mandateCaseId, newUlid()]);
  const outcome = rows[0]?.outcome;
  return OUTCOMES.find((o) => o === outcome) ?? 'not_found';
}
