// 新版案件詳情「點交與修繕」頁籤的「發起退租」表單（#1043，規格 #1028 User Story 6，API 在 #1038）。純函式，沒有 I/O。
// 結束原因選填：到期，或提前終止（再填終止日與原因）。包租案件提前終止另外說明是不是屋主提前終止，是的話填知悉日。
// 終止日在不在租期內由伺服器判斷（400 out_of_term）。伺服器依案件種類決定要不要看屋主欄位，這裡照案件種類顯示。
// 屋主提前終止包租時，伺服器回 subleaseNotice：包租業者要在知悉的次日起五日內通知轉租承租人（條例第 30 條第 1 項，R12）。

import { END_REASON_TEXT_MAX } from '@/lib/inspection-records/end-reason';
import { isValidEffectiveDate } from '@/lib/ledger/header';

export type EndReasonChoice = '' | 'expiry' | 'early_termination';

export interface MoveOutForm {
  endReason: EndReasonChoice;
  terminationDate: string;
  reason: string;
  /** 包租案件提前終止：是不是屋主提前終止。 */
  byLessor: '' | 'yes' | 'no';
  /** 屋主提前終止包租時，包租業者知悉的日期。 */
  knownOn: string;
}

export type MoveOutField = 'endReason' | 'terminationDate' | 'reason' | 'byLessor' | 'knownOn';
export type MoveOutErrors = Partial<Record<MoveOutField, string>>;

/** 畫面由上到下的欄位順序。 */
export const MOVE_OUT_FIELDS: readonly MoveOutField[] = ['endReason', 'terminationDate', 'reason', 'byLessor', 'knownOn'];

export const MOVE_OUT_FIELD_ERRORS = {
  terminationDate: '請填終止日，必須是存在的日期。',
  reasonRequired: '請填提前終止的原因。',
  reasonTooLong: `提前終止的原因最多 ${END_REASON_TEXT_MAX} 字。`,
  byLessor: '請選擇是不是屋主提前終止。',
  knownOnRequired: '屋主提前終止時，請填包租業者知悉的日期。',
  knownOnFuture: '知悉日不能晚於今天。',
} as const;

export const emptyMoveOutForm = (): MoveOutForm => ({ endReason: '', terminationDate: '', reason: '', byLessor: '', knownOn: '' });

/** 這個案件種類提前終止時，要不要問是不是屋主提前終止。只有包租案件。 */
export const asksLessorTermination = (caseKind: string): boolean => caseKind === 'master_lease';

export function validateMoveOut(form: MoveOutForm, caseKind: string, today: string): MoveOutErrors {
  const errors: MoveOutErrors = {};
  if (form.endReason !== 'early_termination') return errors;
  if (!isValidEffectiveDate(form.terminationDate)) errors.terminationDate = MOVE_OUT_FIELD_ERRORS.terminationDate;
  const reason = form.reason.trim();
  if (reason === '') errors.reason = MOVE_OUT_FIELD_ERRORS.reasonRequired;
  else if ([...reason].length > END_REASON_TEXT_MAX) errors.reason = MOVE_OUT_FIELD_ERRORS.reasonTooLong;
  if (asksLessorTermination(caseKind)) {
    if (form.byLessor === '') errors.byLessor = MOVE_OUT_FIELD_ERRORS.byLessor;
    else if (form.byLessor === 'yes') {
      if (form.knownOn === '' || !isValidEffectiveDate(form.knownOn)) errors.knownOn = MOVE_OUT_FIELD_ERRORS.knownOnRequired;
      else if (form.knownOn > today) errors.knownOn = MOVE_OUT_FIELD_ERRORS.knownOnFuture;
    }
  }
  return errors;
}

export const firstMoveOutError = (errors: MoveOutErrors): MoveOutField | null => MOVE_OUT_FIELDS.find((f) => errors[f] !== undefined) ?? null;

export type MoveOutBody =
  | { endReason: 'expiry' }
  | { endReason: 'early_termination'; terminationDate: string; reason: string; terminatedByLessor?: boolean; knownOn?: string };

/** POST /api/cases/[id]/move-out 的本文。沒選結束原因時是 undefined，不送本文。呼叫前必須已通過 validateMoveOut。 */
export function toMoveOutBody(form: MoveOutForm, caseKind: string): MoveOutBody | undefined {
  if (form.endReason === '') return undefined;
  if (form.endReason === 'expiry') return { endReason: 'expiry' };
  const body: MoveOutBody = { endReason: 'early_termination', terminationDate: form.terminationDate, reason: form.reason.trim() };
  if (asksLessorTermination(caseKind) && form.byLessor !== '') {
    body.terminatedByLessor = form.byLessor === 'yes';
    if (form.byLessor === 'yes') body.knownOn = form.knownOn;
  }
  return body;
}

export interface SubleaseNotice {
  deadline: string;
  subleaseCaseIds: string[];
  total: number;
}

/** 屋主提前終止包租之後要提醒包租業者的事。沒有通知（不是屋主提前終止）時回 null。 */
export function moveOutNoticeText(notice: SubleaseNotice | null): { title: string; lines: string[] } | null {
  if (!notice) return null;
  const title = `請在 ${notice.deadline} 前通知轉租承租人（知悉的次日起五日內）`;
  const lines =
    notice.total === 0
      ? [`目前沒有還沒結束的轉租案件，不需要通知。期限是 ${notice.deadline}，之後若有轉租案件，仍須在這個日期前通知。`]
      : [
          `底下有 ${notice.total} 件還沒結束的轉租案件。包租業者必須在 ${notice.deadline} 前，通知這些轉租案件的承租人終止轉租契約（租賃住宅市場發展及管理條例第 30 條第 1 項）。`,
          '轉租案件不會自動結束，也不會自動通知承租人。系統已在站內通知提醒主辦組織。',
        ];
  return { title, lines };
}
