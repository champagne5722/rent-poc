// 案件的結束原因（#1038，規格 #1028 User Story 6，data-model 4.1「期滿或提前終止的原因記在案件事件」）。
// 這是純檔：沒有資料庫。發起退租的 route 與畫面共用同一份規則。
//
// 結束原因寫進發起退租的案件事件（move_out_started 的 payload），事件寫入後刪不掉，所以原因文字不要填個人資料。
// 平台只記錄結束原因，不判斷提前終止的事由合不合法。
//
// 雙方同意提前終止（#1786，從 #1603 拆出）：出租人與承租人談好提早結束租約，經手方記下同意日與終止日。
// 租賃與轉租案件原本的「提前終止」分不出是一方通知還是雙方談好，startMoveOut 會擋下，不把它當成雙方同意。
// 一方通知終止（依約或依法）由 #1603 處理，這裡還不能登記。包租案件的選項與規則不動（下面的 R12）。
//
// 包租提前終止（R12，ADR-0104 決議 4）：屋主提前終止包租時，轉租不自動消滅。
// 租賃住宅市場發展及管理條例第 30 條第 1 項：包租業應於知悉的次日起五日內，通知次承租人終止轉租契約。
// 期限依民法第 120 條第 2 項（始日不算入）與第 121 條第 1 項（期間末日終止）算成「知悉日加 5 天」。
// 期間末日是休息日時，依民法第 122 條以次日代之；平台沒有休息日的日曆，所以提醒用較早的「知悉日加 5 天」，不會晚於法定期限。

import { isValidEffectiveDate } from '../ledger/header';

/** 原因文字的字數上限（字元）。 */
export const END_REASON_TEXT_MAX = 200;

/** 畫面在原因欄旁邊必須顯示的提示。 */
export const END_REASON_PRIVACY_HINT = '原因會寫進案件紀錄，寫入後無法刪除。請不要填姓名、電話、地址或證號等個人資料。';

/** 包租業者通知轉租承租人的期限：知悉日之後第幾天。 */
export const SUBLEASE_NOTICE_DAYS = 5;

export type MoveOutEndReason =
  | { kind: 'expiry' }
  | {
      /** 雙方同意提前終止（#1786）。租賃與轉租案件用；包租案件還不能用。 */
      kind: 'mutual_termination';
      /** 雙方同意的終止日，YYYY-MM-DD。必須在租期內。 */
      terminationDate: string;
      /** 雙方同意的日期，YYYY-MM-DD。不得晚於今天。 */
      agreedOn: string;
      /** 補充說明，選填。沒有填是 null。 */
      note: string | null;
    }
  | {
      /** 舊的「提前終止」。只剩包租案件能用（R12）；租賃與轉租案件送這個值會被 startMoveOut 擋下。 */
      kind: 'early_termination';
      /** 終止日，YYYY-MM-DD。必須在租期內。 */
      terminationDate: string;
      reason: string;
      /** 包租案件必填：是不是屋主（出租人）提前終止。其他案件種類是 null。 */
      terminatedByLessor: boolean | null;
      /** 屋主提前終止包租時必填：包租業者知悉的日期，不得晚於今天。 */
      knownOn: string | null;
    };

export type ParsedEndReason = { ok: true; value: MoveOutEndReason | null } | { ok: false; message: string };

const fail = (message: string): ParsedEndReason => ({ ok: false, message });

/**
 * 檢查發起退租的本文。沒有本文或沒有 endReason 時回 null：結束原因由畫面補上之前，舊的呼叫端照常發起退租。
 * 只檢查格式。終止日在不在租期內、包租案件的必填欄位、知悉日不得晚於今天，由 startMoveOut 依案件判斷。
 */
export function parseMoveOutEndReason(body: unknown): ParsedEndReason {
  if (body === undefined || body === null) return { ok: true, value: null };
  if (typeof body !== 'object' || Array.isArray(body)) return fail('請求內容不合法');
  const raw = body as Record<string, unknown>;
  if (raw.endReason === undefined || raw.endReason === null) return { ok: true, value: null };
  if (raw.endReason === 'expiry') return { ok: true, value: { kind: 'expiry' } };
  if (raw.endReason === 'mutual_termination') return parseMutualTermination(raw);
  if (raw.endReason !== 'early_termination') return fail('結束原因必須是到期（expiry）或雙方同意提前終止（mutual_termination）');

  if (typeof raw.terminationDate !== 'string' || !isValidEffectiveDate(raw.terminationDate)) return fail('請填終止日（YYYY-MM-DD）');
  if (typeof raw.reason !== 'string' || raw.reason.trim() === '') return fail('請填提前終止的原因');
  const reason = raw.reason.trim();
  if ([...reason].length > END_REASON_TEXT_MAX) return fail(`提前終止的原因不能超過 ${END_REASON_TEXT_MAX} 個字`);

  let terminatedByLessor: boolean | null = null;
  if (raw.terminatedByLessor !== undefined && raw.terminatedByLessor !== null) {
    if (typeof raw.terminatedByLessor !== 'boolean') return fail('是否由屋主提前終止必須是是或否');
    terminatedByLessor = raw.terminatedByLessor;
  }
  let knownOn: string | null = null;
  if (raw.knownOn !== undefined && raw.knownOn !== null) {
    if (typeof raw.knownOn !== 'string' || !isValidEffectiveDate(raw.knownOn)) return fail('知悉日必須是存在的日期（YYYY-MM-DD）');
    knownOn = raw.knownOn;
  }
  return { ok: true, value: { kind: 'early_termination', terminationDate: raw.terminationDate, reason, terminatedByLessor, knownOn } };
}

/** 雙方同意提前終止：同意日與終止日必填，補充說明選填。同意日不得晚於今天、終止日在不在租期內，由 startMoveOut 依案件判斷。 */
function parseMutualTermination(raw: Record<string, unknown>): ParsedEndReason {
  if (typeof raw.agreedOn !== 'string' || !isValidEffectiveDate(raw.agreedOn)) return fail('請填雙方同意的日期（YYYY-MM-DD）');
  if (typeof raw.terminationDate !== 'string' || !isValidEffectiveDate(raw.terminationDate)) return fail('請填雙方同意的終止日（YYYY-MM-DD）');
  let note: string | null = null;
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== 'string') return fail('補充說明必須是文字');
    const trimmed = raw.note.trim();
    if ([...trimmed].length > END_REASON_TEXT_MAX) return fail(`補充說明不能超過 ${END_REASON_TEXT_MAX} 個字`);
    note = trimmed === '' ? null : trimmed;
  }
  return { ok: true, value: { kind: 'mutual_termination', terminationDate: raw.terminationDate, agreedOn: raw.agreedOn, note } };
}

/** 知悉的次日起五日內的最後一天：知悉日加 5 天（YYYY-MM-DD）。 */
export function subleaseNoticeDeadline(knownOn: string): string {
  const [y, m, d] = knownOn.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + SUBLEASE_NOTICE_DAYS));
  return date.toISOString().slice(0, 10);
}

/**
 * 寫進 move_out_started 事件的內容。只放字串、布林與 null（案件事件 payload 的型別）。
 * 雙方同意提前終止也記 `endReason: 'early_termination'` 與 `terminationDate`：結束的來源、履歷、期間的終點與取消應收期別
 * 都讀這兩個欄位（migration 0481、0514），所以不必改資料庫。是不是雙方同意由 `terminationKind: 'mutual_agreement'` 分；
 * 舊的事件沒有這個欄位，維持原樣，不猜它是哪一種。
 */
export function endReasonPayload(value: MoveOutEndReason | null, noticeDeadline: string | null): Record<string, string | boolean | null> {
  if (value === null) return { endReason: null };
  if (value.kind === 'expiry') return { endReason: 'expiry' };
  if (value.kind === 'mutual_termination') {
    return { endReason: 'early_termination', terminationKind: 'mutual_agreement', terminationDate: value.terminationDate, agreedOn: value.agreedOn, endReasonText: value.note };
  }
  return {
    endReason: 'early_termination',
    terminationDate: value.terminationDate,
    endReasonText: value.reason,
    terminatedByLessor: value.terminatedByLessor,
    knownOn: value.knownOn,
    subleaseNoticeDeadline: noticeDeadline,
  };
}
