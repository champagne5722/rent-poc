// 草稿續編頁「交付契約全文的日期」欄的行為（#1164）。純函式，沒有 I/O。
// 送簽阻擋一律用 send-preconditions 的 reviewPeriodSendReasons，和送簽 API 同一個判斷，這裡不另寫條件。
// 法規：消費者保護法第 11-1 條、住宅租賃（轉租、委託管理）定型化契約應記載事項第 1 點，審閱期至少三日。

import { deliveryDateInputIssue, reviewBlockText } from '../labels/review-period-labels';
import { reviewSignableOn } from '../review-period';
import { reviewPeriodSendReasons } from '../send-preconditions';
import type { Contract } from '../types';

export type ReviewCommit = { kind: 'skip' } | { kind: 'error'; message: string } | { kind: 'record'; date: string };

/**
 * 離開欄位或按 Enter 時，決定要不要記錄。輸入途中不呼叫這個函式，所以逐位輸入年份不會記錄中途的日期。
 * @param today 台北日期的今天（YYYY-MM-DD）。
 * @param changedAfterDeliveryOn 記錄過交付日之後，契約內容最後改動的台北日期。交付日不得早於它（#1312）；沒有下限是 null。
 */
export function decideReviewCommit(input: { draft: string; recorded: string | null; today: string; changedAfterDeliveryOn?: string | null }): ReviewCommit {
  if (!input.draft || input.draft === input.recorded) return { kind: 'skip' };
  const issue = deliveryDateInputIssue(input.draft, input.today, input.changedAfterDeliveryOn);
  if (issue) return { kind: 'error', message: issue };
  return { kind: 'record', date: input.draft };
}

export interface ReviewRecord {
  on: string | null;
  at: string | null;
  /** 內容改動使已記錄的交付日被清空。 */
  cleared: boolean;
}

/** 欄位存檔後讀回交付日。讀回沒有日期而原本有，代表內容改動清掉了它。 */
export function afterReviewReadback(prev: ReviewRecord, date: string | null): ReviewRecord {
  if (date === null) return { on: null, at: null, cleared: prev.cleared || prev.on !== null };
  // 日期變了，舊的記錄時間不再屬於它
  return prev.on === date ? prev : { on: date, at: null, cleared: false };
}

export function afterRecorded(on: string, at: string | null): ReviewRecord {
  return { on, at, cleared: false };
}

/** 記錄交付日 API 的結果（draft-api 的 recordReviewDelivery）。 */
export type RecordOutcome = { ok: true; deliveredOn: string; deliveredAt: string | null } | { ok: false; message: string };

/**
 * 記錄交付日之後畫面的狀態（#1312）。成功：換成剛記錄的日期，留下它讓「已記錄」的提示能顯示，預覽要重讀：
 * 預覽的 PDF 在伺服端用目前的交付日印審閱日期，不重讀就停在記錄之前的空白。失敗：畫面維持原狀，預覽不重讀。
 */
export function afterRecordAttempt(prev: ReviewRecord, result: RecordOutcome): { review: ReviewRecord; recordedOn: string | null; error: string | null; refreshPreview: boolean } {
  if (!result.ok) return { review: prev, recordedOn: null, error: result.message, refreshPreview: false };
  return { review: afterRecorded(result.deliveredOn, result.deliveredAt), recordedOn: result.deliveredOn, error: null, refreshPreview: true };
}

/** 下限只會往後：讀回的比畫面上的舊（較舊的回應晚到）時不退回去。 */
export function laterChangedAfterDeliveryOn(current: string | null, readback: string | null | undefined): string | null {
  if (!readback) return current;
  return !current || readback > current ? readback : current;
}

/** 「送簽前還差」要列的審閱期項目。只擋線上簽署：紙本與還沒選簽署方式（null，#1137）、已滿、不受閘門管時回 null。 */
export function reviewMissingItem(
  contract: Pick<Contract, 'contract_type' | 'review_delivered_on'>,
  method: 'online' | 'paper' | null,
  now: Date,
): { text: string } | null {
  if (method !== 'online') return null;
  const reason = reviewPeriodSendReasons(contract, now)[0];
  if (!reason) return null;
  if (reason.code === 'review_not_delivered') return { text: '還沒記錄交付契約全文的日期' };
  const on = contract.review_delivered_on;
  return { text: reviewBlockText('review_period_open', on ? reviewSignableOn(on) : null) };
}

/**
 * 指派存檔後讀回的交付日能不能用（#1282）。讀回期間若使用者記錄了新的交付日（記錄次數變了），讀回的是舊的，不能蓋掉剛記錄的；
 * 和欄位存檔的讀回同一個規則。回 undefined 代表這次讀回的交付日不採用。
 */
export function reviewDateFromReadback(input: { revisionAtStart: unknown; revisionNow: unknown; readback: string | null }): string | null | undefined {
  return input.revisionAtStart === input.revisionNow ? input.readback : undefined;
}

/**
 * 剛記錄交付日之後顯示的提示（#1137）。可簽日只管線上送簽，所以只有目前選線上才寫；
 * 提示每次都由「剛記錄的日期」與「目前的簽署方式」算出，不存算好的字串，改選之後才不會留著過期的話。
 * 交付日之後被清空或改掉（currentOn 和 recordedOn 不同）時沒有提示。
 */
export function reviewRecordedMessage(input: { recordedOn: string | null; currentOn: string | null; method: 'online' | 'paper' | null }): string | null {
  if (input.recordedOn === null || input.currentOn !== input.recordedOn) return null;
  return input.method === 'online' ? `已記錄。${reviewSignableOn(input.recordedOn)} 起可以送簽。` : '已記錄。';
}
