import { caseNextStep } from '../case-next-step';
import { CASE_TAB, caseTabsPlan, type CaseTabKey, type CaseTabSpec } from '../case-detail-tabs';
import type { CaseKind, CaseState } from '../case-model';

// 新版案件詳情的頁籤骨架（#1046，規格 #1029「案件詳情的結構」）。純函式，只管畫面層，不改權限與狀態轉移。
// 頁籤的清單、名稱與預設頁籤沿用 case-detail-tabs（案件種類與狀態）。新版再加一條：沒有內容的頁籤不顯示。
// 帳務、點交與修繕、結算的內容歸 #1040 到 #1044，事件的內容歸 #966。它們做好之後，把內容放進 available，頁籤就出現。
// 別的組織的成員（scope 是 member）只有概況，讀不到主辦組織的帳務、點交與結算，所以不因骨架多看到操作。

/** 網址的頁籤參數。重新整理與分享連結時停在同一個頁籤。 */
export const CASE_TAB_PARAM = 'tab';

export interface CaseDetailTabsInput {
  kind: CaseKind;
  state: CaseState;
  scope: 'host' | 'member';
  /** 有內容可放的頁籤。概況永遠有內容，不必列。 */
  available: readonly CaseTabKey[];
}

export interface CaseDetailTabsPlan {
  tabs: CaseTabSpec[];
  /** 網址沒有有效的 `tab` 參數時開的頁籤。一定在 tabs 裡。 */
  defaultKey: CaseTabKey;
  /** 下一步要帶使用者去的頁籤；沒有，或目標頁籤沒有顯示時是 null。不會是概況。 */
  linkToTab: CaseTabKey | null;
}

export function caseDetailTabs({ kind, state, scope, available }: CaseDetailTabsInput): CaseDetailTabsPlan {
  const host = scope === 'host';
  const has = (key: CaseTabKey) => host && available.includes(key);
  const base = caseTabsPlan({ caseKind: kind, state, showLedger: host, showSettlement: host, hasEvents: has(CASE_TAB.events) });
  const tabs = base.tabs.filter((t) => t.key === CASE_TAB.overview || has(t.key));
  const shown = (key: CaseTabKey) => tabs.some((t) => t.key === key);
  const wanted = caseTabsPlan({ caseKind: kind, state, showLedger: true, showSettlement: true, hasEvents: false }).defaultKey;
  const defaultKey = shown(wanted) ? wanted : CASE_TAB.overview;
  // 下一步指向哪個頁籤，與舊版同一個函式（caseNextStep）；委託管理的「終止委託」在概況，這裡不需要連結
  const link = caseNextStep({ state, isHost: host, hasCurrentContract: true, caseKind: kind }).linkToTab;
  const linkToTab = link && link !== CASE_TAB.overview && shown(link) ? link : null;
  return { tabs, defaultKey, linkToTab };
}
