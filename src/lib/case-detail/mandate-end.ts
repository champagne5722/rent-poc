import type { CaseKind, CaseState } from '../case-model';

// 新版案件詳情的委託到期與終止（#1044，規格 #1028 R13）。純函式，只決定畫面要顯示什麼。
// 終止的授權與狀態檢查在 POST /api/cases/[id]/terminate；到期由每日計時器 mandate_expiry 轉換（#1039），畫面沒有到期的操作。

export type MandateEndPhase = 'active' | 'expired' | 'terminated';

export interface CaseDetailMandateEnd {
  phase: MandateEndPhase;
  /** 案件名稱：委託管理或委託租賃，確認視窗用。 */
  caseName: string;
  /** 結束時這個租賃單位的刊登是否下架（委託租賃）。 */
  delists: boolean;
  /** 畫面是否給「終止委託」入口：生效中而且有 `mandate.terminate` 權限。 */
  canTerminate: boolean;
}

export interface MandateEndViewInput {
  kind: CaseKind;
  state: CaseState;
  termEnd: string | null;
  canTerminate: boolean;
  today: string;
}

const CASE_NAME: Partial<Record<CaseKind, string>> = { management: '委託管理', letting_mandate: '委託租賃' };

export function mandateEndView({ kind, state, canTerminate }: MandateEndViewInput): CaseDetailMandateEnd | null {
  const caseName = CASE_NAME[kind];
  if (!caseName) return null;
  if (state !== 'active' && state !== 'expired' && state !== 'terminated') return null;
  return { phase: state, caseName, delists: kind === 'letting_mandate', canTerminate: state === 'active' && canTerminate };
}

const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** 屬性欄的「到期日」。終止沒有終止日，所以已終止的案件不寫。 */
export function mandateEndFact({ state, termEnd, today }: { state: CaseState; termEnd: string | null; today: string }): { label: string; value: string } | null {
  if (!termEnd || state === 'terminated') return null;
  if (state === 'expired') return { label: '到期日', value: `${termEnd}（已到期）` };
  if (state !== 'active') return null;
  const left = dayNumber(termEnd) - dayNumber(today);
  const note = left > 0 ? `還有 ${left} 天` : left === 0 ? '今天是委託的最後一天' : '已過最後一天，系統會轉成已到期';
  return { label: '到期日', value: `${termEnd}（${note}）` };
}
