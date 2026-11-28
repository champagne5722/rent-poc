// 審核台判定前的結果說明（MIL-225 畫面段 U1）。純函式與固定文字，沒有 I/O。
//
// 營運者按下「送出判定」之後，畫面先打預覽 route，再用這裡的文字說明按下確認會發生什麼事。
// 這些文字只給平台營運者看，得提到其他組織存在，但不得顯示其他組織的名稱或 ID，所以這裡只收數字。
// 每句 40 字以內。法律用語與通知文字待法務確認（MIL-62）。
import { HELD_MESSAGE } from './messages';
import { OWNERSHIP_OUTCOMES, type OutcomePreview } from './outcome';

/** 預覽 route 回的六種結果。 */
export const OUTCOME_PREVIEW_VALUES: readonly OutcomePreview[] = [...OWNERSHIP_OUTCOMES, 'held', 'failed'];

/**
 * 預覽 route 回的內容（POST /api/desk/ownership/[id]/preview）。
 * 兩個數字只在所有權變更時出現。後端還沒提供時是 undefined，畫面必須照樣運作。
 */
export interface OutcomePreviewView {
  outcome: OutcomePreview;
  lapsingOrgCount?: number;
  activeCaseCount?: number;
}

export interface OutcomeDescription {
  /** 結果的名稱，顯示在說明的最上面。 */
  title: string;
  /** 說明，一句一行。 */
  lines: string[];
}

const nonNegativeInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

/**
 * 讀預覽 route 的 200 回應。結果不是六種之一時回 null，畫面當成預覽失敗。
 * 兩個數字只在所有權變更時讀，而且必須是非負整數，否則當成沒有。
 */
export function parsePreviewResponse(json: unknown): OutcomePreviewView | null {
  const data = (json as { data?: unknown } | null | undefined)?.data;
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  const outcome = OUTCOME_PREVIEW_VALUES.find((o) => o === record.outcome);
  if (!outcome) return null;
  if (outcome !== 'ownership_change') return { outcome };
  const lapsingOrgCount = nonNegativeInt(record.lapsing_org_count);
  const activeCaseCount = nonNegativeInt(record.active_case_count);
  return {
    outcome,
    ...(lapsingOrgCount !== undefined ? { lapsingOrgCount } : {}),
    ...(activeCaseCount !== undefined ? { activeCaseCount } : {}),
  };
}

/** 所有權變更的失效說明。有數字時寫出數字，沒有時只說明其他組織會失效。 */
export function lapsingLine(view: Pick<OutcomePreviewView, 'lapsingOrgCount' | 'activeCaseCount'>): string {
  const { lapsingOrgCount: orgs, activeCaseCount: cases } = view;
  if (orgs === undefined) return '將使其他組織的所有權失效。';
  const head = `將使 ${orgs} 個組織的所有權失效`;
  return cases === undefined ? `${head}。` : `${head}，這些組織有 ${cases} 個進行中的案件。`;
}

const FIXED_LINES: Record<Exclude<OutcomePreview, 'ownership_change'>, OutcomeDescription> = {
  establish: {
    title: '物件成立',
    lines: ['確認後，物件成立。', '申請人會收到站內通知。'],
  },
  join: {
    title: '申請人加入為共有人',
    lines: ['謄本的所有權部與既有的相同。', '確認後，申請人加入為共有人。', '其他共有人不會收到通知。'],
  },
  conflict: {
    title: '開個案，由你決定',
    lines: ['系統無法自動判定。', '確認後，系統會開個案，由你在個案裡決定。', '申請人看不到任何變化。'],
  },
  failed: {
    title: '核對未通過',
    lines: ['兩項比對有一項不符。', '確認後，申請會標為核對沒通過。', '申請人會收到站內通知。'],
  },
  held: {
    title: '不能在這裡判定',
    lines: ['這個項目已有未決的個案，不能在這裡判定。'],
  },
};

/** 一種結果對應的說明。所有權變更的失效說明依數字而定。 */
export function describeOutcome(view: OutcomePreviewView): OutcomeDescription {
  if (view.outcome !== 'ownership_change') return FIXED_LINES[view.outcome];
  return {
    title: '所有權部更換',
    lines: [
      '新謄本比較新，而且所有權部與既有的不同。',
      '確認後，所有權部會換成新的。',
      lapsingLine(view),
      '失效的組織會收到通知。',
      '這些組織既有的案件與合約不會自動取消。',
    ],
  };
}

/** 只有這種結果必須多一道勾選確認，送出判定時也只有這種結果帶 confirm_ownership_change。 */
export function needsOwnershipChangeConfirm(outcome: OutcomePreview): boolean {
  return outcome === 'ownership_change';
}

/** 項目已有未決的個案時，不能在這裡判定，確認的步驟不放確認按鈕。 */
export function canConfirmOutcome(outcome: OutcomePreview): boolean {
  return outcome !== 'held';
}

/** 所有權變更的核取方塊文字。 */
export const OWNERSHIP_CHANGE_CHECKBOX_LABEL = '我已確認新謄本是最新的，並了解上列組織會失效';

/** 後端回 409 ownership_change_unconfirmed，重新預覽之後顯示。 */
export const OUTCOME_CHANGED_MESSAGE = '結果已改變，請重新確認';

/** 預覽之外的實際結果（判定 route 的 outcome）。 */
export type DecisionOutcome = 'verified' | 'failed' | 'held';

/**
 * 預覽的結果在判定成功時應該對應的判定 outcome。
 * 判定 route 只回 verified、failed、held，所以成立、加入與所有權變更都對應 verified。
 * 舊的後端不處理所有權變更，會開個案回 held。與這裡的期待不同時，畫面顯示實際的結果。
 */
export function expectedDecisionOutcome(preview: OutcomePreview): DecisionOutcome {
  switch (preview) {
    case 'establish':
    case 'join':
    case 'ownership_change':
      return 'verified';
    case 'failed':
      return 'failed';
    case 'conflict':
    case 'held':
      return 'held';
  }
}

/** 判定送出後，實際結果的說明。不引用預覽的文字。 */
export const DECISION_RESULT_TEXT: Record<DecisionOutcome, string> = {
  verified: '已判定通過。登錄的一方會收到站內通知。',
  failed: '已判定不符。登錄的一方會收到站內通知。',
  held: HELD_MESSAGE,
};

/** 實際結果與預覽不同時，加在實際結果前面的一句。 */
export const OUTCOME_DIFFERS_TEXT = '實際結果與預覽不同。';
