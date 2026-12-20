import type { CaseState } from '../case-model';

// 新版案件詳情「結算」頁籤（#1043）。純函式，只管畫面層，不改權限與狀態轉移。
// 結算有內容或動作的狀態：結算中（記錄並結案）與已結案（唯讀紀錄），與頁籤骨架（case-detail-tabs）一致。

const PANE_STATES: readonly string[] = ['settling', 'closed'];

/** 結算頁籤的內容出現的條件：租賃類案件，結算中與已結案。委託類案件沒有結算。 */
export function settlementPaneVisible(caseKind: string, state: CaseState | string): boolean {
  if (caseKind === 'management' || caseKind === 'letting_mandate') return false;
  return PANE_STATES.includes(state);
}
