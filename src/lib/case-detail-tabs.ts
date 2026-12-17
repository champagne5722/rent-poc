// 案件詳情頁的頂層頁籤（#260）：哪些頁籤顯示、預設開哪一個。純函式，只管畫面層，不改權限與狀態轉移。
// 頁籤依階段分：概況（案件與合約的基本資料、成員、危險動作）、帳務、點交與修繕、結算、事件。
// 網址 `tab` 參數的值固定用下列英文短詞。
//
// 規格列的頁籤清單是上限。每個頁籤只在渲染時就知道的條件成立時顯示：案件種類、狀態、檢視者的權限。
// 條件與面板顯示「看不到」「目前無法操作」或 API 回 404 的條件相同。不顯示的頁籤不掛載面板，也就不呼叫它的 API。
//   帳務：GET /api/cases/[id]/ledger 對委託管理案件回 404（只有租賃類案件有帳務）。讀取權限是主辦組織或出租人（屋主）。
//   點交與修繕：委託管理案件沒有點交與修繕（not_applicable）。草稿、簽署中、已放棄的租賃類案件不可能有紀錄，也不能建立。
//     生效中以後才有：生效中能建立入住點交與登錄修繕，退租中能建立退租點交，結算中與已結案是查看。
//   結算：GET /api/cases/[id]/settlement 在結算中有表單或原因，已結案有紀錄或原因。其他狀態只會寫「還不能記錄」。
//   事件：至少一筆才顯示。

import { isEntrustmentCaseKind, type CaseState } from './cases';
import type { StatutoryCaseKind } from './cases/case-kind';

export const CASE_TAB = {
  overview: 'overview',
  billing: 'billing',
  handover: 'handover',
  settlement: 'settlement',
  events: 'events',
} as const;

export type CaseTabKey = (typeof CASE_TAB)[keyof typeof CASE_TAB];

/** 頁籤名稱的唯一來源。「下一步」的文字從這裡取名稱。 */
export const CASE_TAB_LABEL = {
  overview: '概況',
  billing: '帳務',
  handover: '點交與修繕',
  settlement: '結算',
  events: '事件',
} as const satisfies Record<CaseTabKey, string>;

export interface CaseTabsInput {
  caseKind: StatutoryCaseKind;
  state: CaseState;
  /** 檢視者讀得到帳務與點交：主辦組織，或屋主的唯讀版本。 */
  showLedger: boolean;
  /** 檢視者有結算的權限：主辦組織的可寫入版本（委託管理案件除外），或屋主頁的結算區段。 */
  showSettlement: boolean;
  /** 案件事件至少一筆。 */
  hasEvents: boolean;
}

export interface CaseTabSpec {
  key: CaseTabKey;
  label: string;
}

export interface CaseTabsPlan {
  tabs: CaseTabSpec[];
  /** 網址沒有有效的 `tab` 參數時開的頁籤：退租中開點交與修繕，結算中開結算，其餘開概況。 */
  defaultKey: CaseTabKey;
}

/** 租賃類案件（租賃、包租、轉租）有帳務、點交與修繕、結算。委託管理案件沒有。 */
const isLeaseFamily = (caseKind: StatutoryCaseKind) => !isEntrustmentCaseKind(caseKind);

/** 點交與修繕有內容或動作的狀態：生效中以後。 */
const HANDOVER_STATES: readonly CaseState[] = ['active', 'move_out', 'settling', 'closed'];

/** 結算有內容或動作的狀態：結算中與已結案。 */
const SETTLEMENT_STATES: readonly CaseState[] = ['settling', 'closed'];

const tab = (key: CaseTabKey): CaseTabSpec => ({ key, label: CASE_TAB_LABEL[key] });

export function caseTabsPlan({ caseKind, state, showLedger, showSettlement, hasEvents }: CaseTabsInput): CaseTabsPlan {
  const tabs: CaseTabSpec[] = [tab(CASE_TAB.overview)];
  if (showLedger && isLeaseFamily(caseKind)) tabs.push(tab(CASE_TAB.billing));
  if (showLedger && isLeaseFamily(caseKind) && HANDOVER_STATES.includes(state)) tabs.push(tab(CASE_TAB.handover));
  if (showSettlement && isLeaseFamily(caseKind) && SETTLEMENT_STATES.includes(state)) tabs.push(tab(CASE_TAB.settlement));
  if (hasEvents) tabs.push(tab(CASE_TAB.events));
  const wanted: CaseTabKey = state === 'move_out' ? CASE_TAB.handover : state === 'settling' ? CASE_TAB.settlement : CASE_TAB.overview;
  const defaultKey = tabs.some((t) => t.key === wanted) ? wanted : CASE_TAB.overview;
  return { tabs, defaultKey };
}
