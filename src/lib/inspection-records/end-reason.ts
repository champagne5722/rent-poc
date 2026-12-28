// 案件的結束原因（#1038，規格 #1028 User Story 6，data-model 4.1「期滿或提前終止的原因記在案件事件」）。
// 這是純檔：沒有資料庫。發起退租的 route 與畫面共用同一份規則。
//
// 結束原因寫進發起退租的案件事件（move_out_started 的 payload），事件寫入後刪不掉，所以原因文字不要填個人資料。
// 平台只記錄結束原因，不判斷提前終止的事由合不合法。
//
// 三種結束（#1603）：租期到期、雙方同意提前終止，與一方通知終止。前兩種由發起退租的 route 送進來；
// 一方通知終止只能經終止通知（依據、送達日與證明），沒有通知就不能用「提前終止」進退租中。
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

/**
 * 發起退租的結束原因（#1603 之後）。舊的「發起退租」只留兩種：租期到期，與雙方同意提前終止。
 * 一方通知終止（依約或依法）不從這裡走：要登記終止通知（依據、送達日與證明，src/lib/termination-notices），
 * 送達後由通知帶案件進退租中，那時的結束原因是 `early_termination`，由 startMoveOut 依通知組出來，呼叫端傳不進來。
 */
export type MoveOutEndReason =
  | { kind: 'expiry' }
  | {
      kind: 'mutual_termination';
      /** 雙方同意的終止日，YYYY-MM-DD。必須在租期內。 */
      terminationDate: string;
      reason: string;
      /** 雙方同意的日期，不得晚於今天。 */
      agreedOn: string;
    }
  | {
      /** 只由終止通知產生。 */
      kind: 'early_termination';
      terminationDate: string;
      reason: string;
      /** 包租案件：是不是屋主（出租人）通知終止。其他案件種類是 null。 */
      terminatedByLessor: boolean | null;
      /** 屋主終止包租時：包租業者知悉的日期，也就是通知的送達日。 */
      knownOn: string | null;
    }
  /** 現有畫面送的舊值 `early_termination`：分不出單方還是雙方同意，startMoveOut 會擋下並說明該怎麼做。 */
  | { kind: 'unspecified_early_termination' };

/** 到期前幾天起能發起退租（原因選到期）。和包租到期前 30 日的提醒、示範資料的退租日前 30 天同一個區間。 */
export const EXPIRY_MOVE_OUT_LEAD_DAYS = 30;

export type ParsedEndReason =
  | {
      ok: true;
      value: MoveOutEndReason | null;
      /** 經手方聲明：承租人已經入住，只是系統裡沒有入住點交紀錄。 */
      movedInWithoutRecord: boolean;
    }
  | { ok: false; message: string };

const fail = (message: string): ParsedEndReason => ({ ok: false, message });

/**
 * 檢查發起退租的本文。只檢查格式。
 * 終止日在不在租期內、離到期還有多久、有沒有入住、有沒有終止通知，由 startMoveOut 依案件判斷。
 * 沒有本文或沒有 endReason 時 value 是 null：有終止通知的案件照通知發起，沒有通知的案件會被 startMoveOut 擋下。
 */
export function parseMoveOutEndReason(body: unknown): ParsedEndReason {
  if (body === undefined || body === null) return { ok: true, value: null, movedInWithoutRecord: false };
  if (typeof body !== 'object' || Array.isArray(body)) return fail('請求內容不合法');
  const raw = body as Record<string, unknown>;
  if (raw.movedInWithoutRecord !== undefined && raw.movedInWithoutRecord !== null && typeof raw.movedInWithoutRecord !== 'boolean') return fail('承租人是否已經入住必須是是或否');
  const done = (value: MoveOutEndReason | null): ParsedEndReason => ({ ok: true, value, movedInWithoutRecord: raw.movedInWithoutRecord === true });
  if (raw.endReason === undefined || raw.endReason === null) return done(null);
  if (raw.endReason === 'expiry') return done({ kind: 'expiry' });
  // 舊值不檢查其他欄位：怎麼填都不會放行，要讓對方先看到該怎麼做
  if (raw.endReason === 'early_termination') return done({ kind: 'unspecified_early_termination' });
  if (raw.endReason !== 'mutual_termination') return fail('結束原因必須是租期到期（expiry）或雙方同意提前終止（mutual_termination）');

  if (typeof raw.terminationDate !== 'string' || !isValidEffectiveDate(raw.terminationDate)) return fail('請填雙方同意的終止日（YYYY-MM-DD）');
  if (typeof raw.reason !== 'string' || raw.reason.trim() === '') return fail('請填提前終止的原因');
  const reason = raw.reason.trim();
  if ([...reason].length > END_REASON_TEXT_MAX) return fail(`提前終止的原因不能超過 ${END_REASON_TEXT_MAX} 個字`);
  if (typeof raw.agreedOn !== 'string' || !isValidEffectiveDate(raw.agreedOn)) return fail('請填雙方同意的日期（YYYY-MM-DD）');
  return done({ kind: 'mutual_termination', terminationDate: raw.terminationDate, reason, agreedOn: raw.agreedOn });
}

/** 知悉的次日起五日內的最後一天：知悉日加 5 天（YYYY-MM-DD）。 */
export function subleaseNoticeDeadline(knownOn: string): string {
  const [y, m, d] = knownOn.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + SUBLEASE_NOTICE_DAYS));
  return date.toISOString().slice(0, 10);
}

/**
 * 寫進 move_out_started 事件的內容。只放字串、布林與 null（案件事件 payload 的型別）。
 * 提前終止一律記 `endReason: 'early_termination'`，下游（結束的來源、履歷、期間的終點、取消應收期別）讀同一個欄位；
 * 是哪一種由 `terminationKind` 分：`notice` 是一方通知終止（另記通知的編號與依據），`mutual_agreement` 是雙方同意。
 * #1603 之前寫入的事件沒有 `terminationKind`，分不出來，維持原樣。
 */
export function endReasonPayload(value: Exclude<MoveOutEndReason, { kind: 'unspecified_early_termination' }>, noticeDeadline: string | null): Record<string, string | boolean | null> {
  if (value.kind === 'expiry') return { endReason: 'expiry' };
  if (value.kind === 'mutual_termination') {
    return {
      endReason: 'early_termination',
      terminationKind: 'mutual_agreement',
      terminationDate: value.terminationDate,
      endReasonText: value.reason,
      agreedOn: value.agreedOn,
      terminatedByLessor: null,
      knownOn: noticeDeadline === null ? null : value.agreedOn,
      subleaseNoticeDeadline: noticeDeadline,
    };
  }
  return {
    endReason: 'early_termination',
    terminationKind: 'notice',
    terminationDate: value.terminationDate,
    endReasonText: value.reason,
    terminatedByLessor: value.terminatedByLessor,
    knownOn: value.knownOn,
    subleaseNoticeDeadline: noticeDeadline,
  };
}
