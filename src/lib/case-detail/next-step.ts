import type { CaseKind, CaseState, SpineStep } from '../case-model';
import { endedPrerequisiteNextStep, prerequisiteText } from '../labels/prerequisite-labels';
import { statusPresentation } from '../status-presentation';
import { mandateEndView } from './mandate-end';
import type { CaseDetailItem, CaseDetailView } from './view';

// 新版案件詳情的「下一步」一行（#913、#1044）。純函式，不讀資料庫：正式頁（load.ts）與展示站的案件詳情原型（#1353）匯入同一份規則。
// 負責人目前一律是 null：正式頁還沒有負責人的事實來源，畫面不顯示那一行。

type NextStep = CaseDetailView['nextStep'];

/** 已經結束的前提案件（#1675）。inSigning 是這件案件還有文件在簽署中，要先撤回才能放棄。 */
export interface EndedPrerequisites {
  names: readonly string[];
  inSigning: boolean;
}

/** 主辦組織看到的下一步：已放棄、等前提、生效中、退租中、結算中、已結束，否則是第一個還沒完成的到簽約項目。 */
export function nextStepOf(state: CaseState, step: SpineStep, waiting: readonly string[], items: readonly CaseDetailItem[], ended: EndedPrerequisites | null = null): NextStep {
  if (state === 'aborted') return { headline: '案件已放棄', owner: null, tone: 'neutral' };
  if (ended) return { headline: endedPrerequisiteNextStep(ended.names, ended.inSigning), owner: null, tone: 'warning' };
  if (waiting.length > 0) return { headline: prerequisiteText(waiting), owner: null, tone: 'warning' };
  if (state === 'active') return { headline: '生效中，沒有待處理的項目', owner: null, tone: 'success' };
  // 退租中與結算中在骨幹第六步（ended），但還沒結案：寫還要做的事，文字用舊版（case-next-step.ts）主辦組織的標題（#1394，留言 8038653305）
  if (state === 'move_out') return { headline: '完成退租點交', owner: null, tone: 'progress' };
  if (state === 'settling') return { headline: '在系統外完成結算後，到「系統外結算」記錄並結案', owner: null, tone: 'progress' };
  if (step === 'ended') return { headline: '案件已結束', owner: null, tone: 'neutral' };
  const open = items.find((i) => i.status !== 'done' && i.next);
  return open ? { headline: `${open.title}：${open.next}`, owner: null, tone: 'progress' } : { headline: '沒有待處理的項目', owner: null, tone: 'neutral' };
}

/** 委託管理與委託租賃結束後的「下一步」一行（#1044）：已到期與已終止各寫自己的說法，不用泛稱的「案件已結束」。 */
export function mandateNextStep(phase: 'expired' | 'terminated'): NextStep {
  return { headline: phase === 'expired' ? '委託已到期，案件已結束' : '委託已終止，案件已結束', owner: null, tone: 'neutral' };
}

/** 主辦組織的下一步：委託管理與委託租賃已到期或已終止時用 mandateNextStep，其他用 nextStepOf。 */
export function caseDetailNextStep({ kind, state, step, waiting, items, ended }: { kind: CaseKind; state: CaseState; step: SpineStep; waiting: readonly string[]; items: readonly CaseDetailItem[]; ended?: EndedPrerequisites | null }): NextStep {
  const mandate = mandateEndView({ kind, state, canTerminate: false });
  return mandate && mandate.phase !== 'active' ? mandateNextStep(mandate.phase) : nextStepOf(state, step, waiting, items, ended);
}

/** 別的組織的案件成員看到的下一步：只有案件狀態，文件項目由主辦組織處理。 */
export function memberNextStep(state: CaseState): NextStep {
  const presentation = statusPresentation('case', state);
  return { headline: `案件${presentation.label}，文件項目由主辦組織處理`, owner: null, tone: presentation.tone };
}
