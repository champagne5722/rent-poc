// 新版案件詳情「點交與修繕」頁籤的「發起退租」表單（#1043，規格 #1028 User Story 6，API 在 #1038）。純函式，沒有 I/O。
// 結束原因選填：到期，或提前終止（再填終止日與原因）。包租案件提前終止另外說明是不是屋主提前終止，是的話填知悉日。
// 終止日在不在租期內由伺服器判斷（400 out_of_term）。伺服器依案件種類決定要不要看屋主欄位，這裡照案件種類顯示。
// 租賃與轉租案件（#1786）：原本的「提前終止」拿掉，改成「雙方同意提前終止」，填雙方同意的日期與終止日，補充說明選填。
// 舊選項分不出是一方通知還是雙方談好，所以不沿用；一方通知終止目前還不能登記，畫面寫明不要用雙方同意代替。
// 包租案件的選項與欄位不動。
// 屋主提前終止包租時，伺服器回 subleaseNotice：包租業者要在知悉的次日起五日內通知轉租承租人（條例第 30 條第 1 項，R12）。

import { END_REASON_TEXT_MAX } from '@/lib/inspection-records/end-reason';
import { isValidEffectiveDate } from '@/lib/ledger/header';

export type EndReasonChoice = '' | 'expiry' | 'mutual_termination' | 'early_termination';

export interface MoveOutForm {
  endReason: EndReasonChoice;
  /** 雙方同意提前終止：雙方同意的日期。 */
  agreedOn: string;
  terminationDate: string;
  /** 雙方同意提前終止：補充說明，選填。 */
  note: string;
  /** 包租案件的提前終止：原因，必填。 */
  reason: string;
  /** 包租案件提前終止：是不是屋主提前終止。 */
  byLessor: '' | 'yes' | 'no';
  /** 屋主提前終止包租時，包租業者知悉的日期。 */
  knownOn: string;
}

export type MoveOutField = 'endReason' | 'agreedOn' | 'terminationDate' | 'note' | 'reason' | 'byLessor' | 'knownOn';
export type MoveOutErrors = Partial<Record<MoveOutField, string>>;

/** 畫面由上到下的欄位順序。 */
export const MOVE_OUT_FIELDS: readonly MoveOutField[] = ['endReason', 'agreedOn', 'terminationDate', 'note', 'reason', 'byLessor', 'knownOn'];

export const MOVE_OUT_FIELD_ERRORS = {
  endReason: '這個結束原因不能用在這件案件，請重新選擇。',
  agreedOnRequired: '請填雙方同意的日期，必須是存在的日期。',
  agreedOnFuture: '雙方同意的日期不能晚於今天。',
  noteTooLong: `補充說明最多 ${END_REASON_TEXT_MAX} 字。`,
  terminationDate: '請填終止日，必須是存在的日期。',
  reasonRequired: '請填提前終止的原因。',
  reasonTooLong: `提前終止的原因最多 ${END_REASON_TEXT_MAX} 字。`,
  byLessor: '請選擇是不是屋主提前終止。',
  knownOnRequired: '屋主提前終止時，請填包租業者知悉的日期。',
  knownOnFuture: '知悉日不能晚於今天。',
} as const;

export const emptyMoveOutForm = (): MoveOutForm => ({ endReason: '', agreedOn: '', terminationDate: '', note: '', reason: '', byLessor: '', knownOn: '' });

/** 這個案件種類提前終止時，要不要問是不是屋主提前終止。只有包租案件。 */
export const asksLessorTermination = (caseKind: string): boolean => caseKind === 'master_lease';

/** 雙方同意提前終止的畫面文字（#1786）。只描述系統記什麼、不記什麼，不寫補償的上限，也不寫法律上的結論。 */
export const MUTUAL_TERMINATION_TEXT = {
  label: '雙方同意提前終止',
  /** 結束原因欄的提示：原本的選項改成什麼，哪一種情況還不能登記。 */
  otherCases: '原本的「提前終止」已改成「雙方同意提前終止」。一方通知要結束、雙方沒有談好的情況，目前還不能在這裡登記，請不要用它代替。',
  /** 選了之後的說明：系統只記什麼。 */
  recordOnly: '這裡只記下雙方談好的同意日與終止日。補償或違約金照雙方談好的內容，系統不計算，也不判斷。',
  /** 記錯時的做法。 */
  correction: '終止日記錯時，在退租點交雙方確認前取消退租，再重新發起。',
} as const;

/** 這個案件種類能不能登記雙方同意提前終止。包租案件還不能（選項與規則不動）。 */
export const offersMutualTermination = (caseKind: string): boolean => !asksLessorTermination(caseKind);

/** 結束原因的選項。租賃與轉租案件：到期、雙方同意提前終止。包租案件照舊：到期、提前終止。 */
export function endReasonOptions(caseKind: string): readonly { value: Exclude<EndReasonChoice, ''>; label: string }[] {
  return offersMutualTermination(caseKind)
    ? [
        { value: 'expiry', label: '到期' },
        { value: 'mutual_termination', label: MUTUAL_TERMINATION_TEXT.label },
      ]
    : [
        { value: 'expiry', label: '到期' },
        { value: 'early_termination', label: '提前終止' },
      ];
}

export function validateMoveOut(form: MoveOutForm, caseKind: string, today: string): MoveOutErrors {
  const errors: MoveOutErrors = {};
  if (form.endReason === '' || form.endReason === 'expiry') return errors;
  if (!endReasonOptions(caseKind).some((o) => o.value === form.endReason)) {
    errors.endReason = MOVE_OUT_FIELD_ERRORS.endReason;
    return errors;
  }
  if (form.endReason === 'mutual_termination') {
    if (!isValidEffectiveDate(form.agreedOn)) errors.agreedOn = MOVE_OUT_FIELD_ERRORS.agreedOnRequired;
    else if (form.agreedOn > today) errors.agreedOn = MOVE_OUT_FIELD_ERRORS.agreedOnFuture;
    if (!isValidEffectiveDate(form.terminationDate)) errors.terminationDate = MOVE_OUT_FIELD_ERRORS.terminationDate;
    if ([...form.note.trim()].length > END_REASON_TEXT_MAX) errors.note = MOVE_OUT_FIELD_ERRORS.noteTooLong;
    return errors;
  }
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
  | { endReason: 'mutual_termination'; agreedOn: string; terminationDate: string; note?: string }
  | { endReason: 'early_termination'; terminationDate: string; reason: string; terminatedByLessor?: boolean; knownOn?: string };

/** POST /api/cases/[id]/move-out 的本文。沒選結束原因時是 undefined，不送本文。呼叫前必須已通過 validateMoveOut。 */
export function toMoveOutBody(form: MoveOutForm, caseKind: string): MoveOutBody | undefined {
  if (form.endReason === '') return undefined;
  if (form.endReason === 'expiry') return { endReason: 'expiry' };
  if (form.endReason === 'mutual_termination') {
    const note = form.note.trim();
    return { endReason: 'mutual_termination', agreedOn: form.agreedOn, terminationDate: form.terminationDate, ...(note === '' ? {} : { note }) };
  }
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
