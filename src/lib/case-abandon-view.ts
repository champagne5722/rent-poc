// 案件詳情裡「放棄案件」區段的顯示條件（MIL-253）。純函式，client 與 server 都能引用。
// 這裡只決定畫面要不要顯示入口。寫入的 route 另有自己的授權與狀態檢查，不靠這裡。

import type { CaseState } from './cases';

export interface AbandonViewInput {
  state: CaseState;
  /** 目前的組織是案件的主辦組織。 */
  isHost: boolean;
  /** 屋主頁等案件成員的唯讀版本。 */
  readOnly: boolean;
  canAbandon: boolean;
  abandonNeedsWithdraw: boolean;
}

/**
 * 「放棄案件」區段的樣子。
 * - `abandon`：草稿，有權限的人看到說明與按鈕。
 * - `withdraw_first`：簽署中，有權限的人只看到順序說明（先撤回送簽，回到草稿後才能放棄），沒有按鈕。
 * - `null`：不顯示。屋主、承租人、別的組織、viewer 與其他狀態都不顯示。
 */
export type AbandonView = { mode: 'abandon' } | { mode: 'withdraw_first' } | null;

export function abandonPanelView(input: AbandonViewInput): AbandonView {
  if (input.readOnly || !input.isHost) return null;
  if (input.state === 'draft' && input.canAbandon) return { mode: 'abandon' };
  if (input.state === 'signing' && input.abandonNeedsWithdraw) return { mode: 'withdraw_first' };
  return null;
}
