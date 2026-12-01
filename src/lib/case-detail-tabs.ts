// 案件詳情頁的頂層頁籤（#260）：哪些頁籤顯示、預設開哪一個。純函式，只管畫面層，不改權限與狀態轉移。
// 頁籤依階段分：概況（案件與合約的基本資料、成員、危險動作）、帳務、點交（租賃另有修繕）、結算、事件。
// 網址 `tab` 參數的值固定用下列英文短詞。委託管理案件的「點交」與租賃案件的「點交與修繕」用同一個值。

import type { CaseState } from './cases';
import type { StatutoryCaseKind } from './cases/case-kind';

export const CASE_TAB = {
  overview: 'overview',
  billing: 'billing',
  handover: 'handover',
  settlement: 'settlement',
  events: 'events',
} as const;

export type CaseTabKey = (typeof CASE_TAB)[keyof typeof CASE_TAB];

export interface CaseTabsInput {
  caseKind: StatutoryCaseKind;
  state: CaseState;
  /** 看得到帳務與點交：主辦組織，或屋主的唯讀版本。 */
  showLedger: boolean;
  /** 看得到「系統外結算」：主辦組織的可寫入版本（委託管理案件除外），或屋主頁的結算區段。 */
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

export const CASE_TAB_LABEL = {
  overview: '概況',
  billing: '帳務',
  handoverManagement: '點交',
  handoverLease: '點交與修繕',
  settlement: '結算',
  events: '事件',
} as const;

export function caseTabsPlan({ caseKind, state, showLedger, showSettlement, hasEvents }: CaseTabsInput): CaseTabsPlan {
  const tabs: CaseTabSpec[] = [{ key: CASE_TAB.overview, label: CASE_TAB_LABEL.overview }];
  if (showLedger) {
    tabs.push({ key: CASE_TAB.billing, label: CASE_TAB_LABEL.billing });
    tabs.push({ key: CASE_TAB.handover, label: caseKind === 'management' ? CASE_TAB_LABEL.handoverManagement : CASE_TAB_LABEL.handoverLease });
  }
  if (showSettlement) tabs.push({ key: CASE_TAB.settlement, label: CASE_TAB_LABEL.settlement });
  if (hasEvents) tabs.push({ key: CASE_TAB.events, label: CASE_TAB_LABEL.events });
  const wanted: CaseTabKey = state === 'move_out' ? CASE_TAB.handover : state === 'settling' ? CASE_TAB.settlement : CASE_TAB.overview;
  const defaultKey = tabs.some((t) => t.key === wanted) ? wanted : CASE_TAB.overview;
  return { tabs, defaultKey };
}
