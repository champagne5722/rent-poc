import type { OrgTx } from '../pg/with-tx';

// 接點：案件狀態還是生效中，但已經有一筆有效的終止，終止日已定（#1557 留給 #1603）。
//
// 為什麼要有：新約起租日到了，系統會自動結束上一件案件並把押金轉進續約案件，寫入之後不能回復。
// 上一件已經在走終止時，押金要照終止的流程結清，不得被當成續約轉走；續約案件在起租之前就確定終止時，押金也不得轉進去。
//
// 現在沒有這種資料，所以一律回 null：
// - 雙方同意提前終止（#1786）由經手方在「發起退租」登記，案件當下就進退租中。renewal-settlement.ts 用案件狀態擋下
//   （上一件是 source_not_active，續約案件是 renewal_not_continuing），不經過這裡。
// - 一方通知終止（#1603）會讓案件留在生效中，另存一筆終止通知。它併入時只改這個函式：回傳有效通知的終止日。
//   哪一筆終止有效只有一個判斷（#1784）：通知要接在 org.case_move_out 裡，這裡經 case-ledger 的 readTermination 讀，
//   不得自己讀事件或通知（src/lib/case-ledger/termination-date-source.guard.test.ts 會擋）。
//   同時把 renewal-settlement-suite.ts 標成 todo 的那一項換成用真的終止通知資料的測試。
//
// 規則不在這裡：讀到之後怎麼處理，寫在 renewal-settlement.ts 的 assess。
// - 上一件有：不結束、不轉押金（source_termination_pending）。
// - 續約案件有，而且終止日早於新約起租日：不結束、不轉押金（renewal_not_continuing）。
// 呼叫時 tx 的組織脈絡是這件案件所在的組織。只讀，不上鎖：呼叫端已經鎖住案件列。
// 之後的實作如果要鎖別的列，必須排在案件與押金台帳之後、稽核鏈之前（src/lib/ledger/README.md）。

export interface PendingTermination {
  /** 終止日，YYYY-MM-DD。 */
  terminationDate: string;
}

export type PendingTerminationReader = (tx: OrgTx, caseId: string) => Promise<PendingTermination | null>;

export const pendingTerminationOf: PendingTerminationReader = async () => null;
