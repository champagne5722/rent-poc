// 案件詳情裡「放棄案件」區段的顯示條件（MIL-253）。純函式，client 與 server 都能引用。
// 這裡只決定畫面要不要顯示入口。寫入的 route 另有自己的授權與狀態檢查，不靠這裡。

import type { AbandonBlocker, CaseState } from './cases';

export interface AbandonViewInput {
  state: CaseState;
  /** 目前的組織是案件的主辦組織。 */
  isHost: boolean;
  /** 屋主頁等案件成員的唯讀版本。 */
  readOnly: boolean;
  canAbandon: boolean;
  /** 還差什麼（`abandonBlocker`）。條件都符合時是 null。 */
  abandonBlocker: AbandonBlocker | null;
}

/**
 * 「放棄案件」區段的樣子。
 * - `abandon`：草稿或簽署中，沒有文件在簽，有權限的人看到說明與按鈕。
 * - `withdraw_first`：還有文件在簽，只看到順序說明（先撤回送簽），沒有按鈕。
 * - `abandon_completed`：契約已由雙方簽完，另一份必要文件沒有完成，或案件停在草稿（#1276 之前送出的不是目前的那一份）。要確認雙方已同意終止契約並寫原因（#855）。
 * - `null`：不顯示。屋主、承租人、別的組織、viewer 與其他狀態都不顯示。
 */
export type AbandonView = { mode: 'abandon'; draft: boolean } | { mode: 'withdraw_first' } | { mode: 'abandon_completed' } | null;

export function abandonPanelView(input: AbandonViewInput): AbandonView {
  if (input.readOnly || !input.isHost || !input.canAbandon) return null;
  switch (input.abandonBlocker) {
    case 'document_in_signing':
      return { mode: 'withdraw_first' };
    case 'completed_contract_needs_agreement':
      return { mode: 'abandon_completed' };
    case 'wrong_state':
      return null;
    case null:
      return { mode: 'abandon', draft: input.state === 'draft' };
  }
}
