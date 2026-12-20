import type { CaseState } from '../case-model';
import type { RepairListMeta, RepairView } from '../repairs/types';

// 新版案件詳情「點交與修繕」頁籤的修繕部分（#1041，規格 #1028 的 R3、R4、R6）。純函式，只管畫面層，不改權限與狀態轉移。
// 權限與狀態的檢查在 API；這裡只看伺服器回的 meta 與紀錄狀態決定畫什麼。

export type RepairAction = 'start' | 'complete' | 'cancel';

/** 這筆紀錄現在能按哪些操作。狀態只能往前；未完成的得取消。唯讀（meta.canManage 為假）時沒有操作。 */
export function repairActions(view: Pick<RepairView, 'record'>, meta: Pick<RepairListMeta, 'canManage'>): RepairAction[] {
  const { record } = view;
  if (!meta.canManage || record.kind !== 'repair') return [];
  if (record.state === 'reported') return ['start', 'complete', 'cancel'];
  if (record.state === 'in_progress') return ['complete', 'cancel'];
  return [];
}

/** 轉租的修繕紀錄匯出：下載用 repair.read，寄給承租人用 repair.manage。沒有紀錄或不是轉租時不顯示。 */
export function repairExportMode(caseKind: string, meta: Pick<RepairListMeta, 'canManage'>, recordCount: number): { download: boolean; send: boolean } | null {
  if (caseKind !== 'sublease' || recordCount === 0) return null;
  return { download: true, send: meta.canManage };
}

const PANE_STATES: readonly string[] = ['active', 'move_out', 'settling', 'closed'];

/** 修繕區出現的條件：租賃類案件，生效中以後（與頁籤骨架一致）。 */
export function repairsPaneVisible(caseKind: string, state: CaseState | string): boolean {
  if (caseKind === 'management' || caseKind === 'letting_mandate') return false;
  return PANE_STATES.includes(state);
}
