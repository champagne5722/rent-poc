// 審閱期的畫面文字與純函式（MIL-242 畫面段）。畫面、測試共用，沒有 I/O，client 端也能引用。
// 用詞照 GLOSSARY：交付日、可簽日。畫面寫「滿三日（交付日不算）」，不寫「滿 72 小時」。
// 沒有任何略過或縮短審閱期的文字與入口。

import {
  REVIEW_NOT_DELIVERED_CODE,
  REVIEW_PERIOD_OPEN_CODE,
  isCalendarDate,
  reviewGate,
  reviewDeliveryBeforeChangeMessage,
  reviewGateApplies,
  reviewSignableOn,
  type ReviewGateCode,
} from '../review-period';
import type { ContractType } from './index';

export const REVIEW_DELIVERY_TEXT = {
  title: '交付契約全文的日期',
  help: '依內政部的定型化契約應記載事項，契約要給對方至少三日的審閱期。請填你把契約全文交給對方的日期。契約上會印這個日期。',
  gateRule: '交付日之後要滿三日（交付日不算），才能線上送簽。',
  optionalNote: '包租合約不必記錄交付日，能選填。填了之後，契約上會印這個日期。',
  dateLabel: '交付日',
  record: '記錄交付日',
  rerecord: '重新記錄交付日',
  cleared: '內容已改動，請重新記錄交付日',
  /** 契約內容改動過：說明下限與原因（#1312）。日期由呼叫端格式化。 */
  earliest: (changedOn: string) => `契約內容在交付後於 ${changedOn} 改動過，改動前的條款對方沒有看過，交付日最早能填這一天。`,
  unrecorded: '尚未記錄交付日，記錄後才能送簽。',
  unrecordedOptional: '尚未記錄交付日。',
  ready: '審閱期已滿，能送簽。',
  recorded: '已記錄交付日。',
  deliveredOnLabel: '交付日',
  signableOnLabel: '可簽日',
  recordedAtLabel: '記錄時間',
} as const;

/** 欄位或請求的錯誤文字。固定句，不顯示伺服器的原文。 */
export const REVIEW_DELIVERY_ERRORS = {
  empty: '請選擇交付日。',
  future: '交付日不得晚於今天，請選擇今天或更早的日期。',
  invalid: '請選擇有效的日期。',
  notDraft: '合約已送簽，不能再記錄交付日。請先撤回。',
  failed: '記錄失敗，請稍後再試。',
} as const;

/** 「M 月 D 日」。輸入是 YYYY-MM-DD。 */
export function formatMonthDay(isoDate: string): string {
  if (!isCalendarDate(isoDate)) return isoDate;
  const [, month, day] = isoDate.split('-').map(Number);
  return `${month} 月 ${day} 日`;
}

/** 「YYYY 年 M 月 D 日」。輸入是 YYYY-MM-DD。 */
export function formatFullDate(isoDate: string): string {
  if (!isCalendarDate(isoDate)) return isoDate;
  const [year] = isoDate.split('-').map(Number);
  return `${year} 年 ${formatMonthDay(isoDate)}`;
}

const TAIPEI_DATE_TIME = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** 記錄時間，台北時間，「YYYY-MM-DD HH:mm」。讀不出時間回空字串。 */
export function formatRecordedAt(iso: string | null | undefined): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return TAIPEI_DATE_TIME.format(at);
}

/** 「最早 M 月 D 日能送簽」。 */
export function earliestSendText(signableOn: string): string {
  return `最早 ${formatMonthDay(signableOn)}能送簽`;
}

/** 送簽被擋的原因，用在送簽按鈕旁、確認頁的原因清單與送簽預覽。 */
export function reviewBlockText(code: ReviewGateCode, signableOn?: string | null): string {
  if (code === REVIEW_NOT_DELIVERED_CODE) return '請先記錄交付契約全文的日期。';
  return signableOn ? `審閱期還沒滿，${earliestSendText(signableOn)}。` : '審閱期還沒滿，請等到可簽日再送簽。';
}

export function isReviewGateCode(code: unknown): code is ReviewGateCode {
  return code === REVIEW_NOT_DELIVERED_CODE || code === REVIEW_PERIOD_OPEN_CODE;
}

/**
 * 送簽 API 回應的審閱期錯誤文字。認得 `review_not_delivered` 與 `review_period_open`，其他碼回 null。
 * 409 帶 `signable_on` 時顯示日期。400 的原因清單用 reasons 的 code，沒有日期時由呼叫端用目前的交付日補。
 */
export function reviewSendErrorText(code: unknown, signableOn?: string | null): string | null {
  return isReviewGateCode(code) ? reviewBlockText(code, signableOn) : null;
}

/**
 * 送簽 API 失敗回應的審閱期文字。沒有審閱期的原因回 null。
 * - 409（最後防線）：`code` 是審閱期的碼，帶 `signable_on` 時顯示日期。
 * - 400（送簽前檢查）：`reasons` 列出碼，沒有日期時用 `knownSignableOn`（畫面已知的可簽日）。
 */
export function reviewSendFailureText(
  json: { code?: unknown; signable_on?: unknown; error?: unknown; reasons?: ReadonlyArray<{ code?: unknown }> | null },
  knownSignableOn: string | null,
): string | null {
  const signable = typeof json.signable_on === 'string' ? json.signable_on : knownSignableOn;
  const direct = reviewSendErrorText(json.code, signable);
  if (direct) return direct;
  const code = reviewCodeOfReasons(json.reasons);
  return code ? reviewBlockText(code, code === REVIEW_PERIOD_OPEN_CODE ? signable : null) : null;
}

/** 從送簽預覽或送簽 400 回應的原因清單挑出審閱期的碼。沒有時回 null。 */
export function reviewCodeOfReasons(reasons: ReadonlyArray<{ code?: unknown }> | null | undefined): ReviewGateCode | null {
  for (const reason of reasons ?? []) if (isReviewGateCode(reason.code)) return reason.code;
  return null;
}

/** 原因清單去掉審閱期的碼。審閱期的原因由畫面依目前的交付日自己判定，預覽在記錄後會過期。 */
export function withoutReviewReasons<T extends { code?: unknown }>(reasons: readonly T[]): T[] {
  return reasons.filter((reason) => !isReviewGateCode(reason.code));
}

export type ReviewDeliveryStatus = 'unrecorded' | 'waiting' | 'ready';

export interface ReviewDeliveryState {
  /** 這個合約類型受審閱期閘門管（租賃、轉租、委託管理）。包租是 false。 */
  required: boolean;
  status: ReviewDeliveryStatus;
  deliveredOn: string | null;
  /** 可簽日。只有受閘門管而且有交付日時有值。 */
  signableOn: string | null;
  /** 閘門放行。包租永遠 true。 */
  canSend: boolean;
  /** 送簽被擋的原因。放行時是 null。 */
  blockReason: string | null;
}

/**
 * 畫面用的審閱期狀態。判定用 `reviewGate`，與伺服器的閘門是同一個函式。
 * @param now 現在。呼叫端傳入，測試用假時鐘。
 */
export function reviewDeliveryState(input: { contractType: ContractType; deliveredOn: string | null | undefined; now: Date }): ReviewDeliveryState {
  const deliveredOn = input.deliveredOn ?? null;
  const required = reviewGateApplies(input.contractType);
  const gate = reviewGate({ contractType: input.contractType, deliveredOn, now: input.now });
  if (!gate.ok) {
    return {
      required,
      status: gate.code === REVIEW_NOT_DELIVERED_CODE ? 'unrecorded' : 'waiting',
      deliveredOn,
      signableOn: gate.signableOn,
      canSend: false,
      blockReason: reviewBlockText(gate.code, gate.signableOn),
    };
  }
  return {
    required,
    status: deliveredOn ? 'ready' : 'unrecorded',
    deliveredOn,
    signableOn: required && deliveredOn ? reviewSignableOn(deliveredOn) : null,
    canSend: true,
    blockReason: null,
  };
}

/**
 * 交付日欄位的輸入檢查。回傳錯誤文字，沒有問題回 null。
 * @param today 台北日期的今天（YYYY-MM-DD）。
 * @param changedAfterDeliveryOn 記錄過交付日之後，契約內容最後一次改動的台北日期。沒有下限是 null。
 */
export function deliveryDateInputIssue(value: string, today: string, changedAfterDeliveryOn?: string | null): string | null {
  if (!value) return REVIEW_DELIVERY_ERRORS.empty;
  if (!isCalendarDate(value)) return REVIEW_DELIVERY_ERRORS.invalid;
  if (value > today) return REVIEW_DELIVERY_ERRORS.future;
  // 記錄過交付日之後內容又改動：不得早於最後改動日（#1312）。還沒記錄過沒有下限
  if (changedAfterDeliveryOn && value < changedAfterDeliveryOn) return reviewDeliveryBeforeChangeMessage(changedAfterDeliveryOn);
  return null;
}

/** 記錄交付日 API 失敗的固定文字。只認 400 的 `review_delivery_date_invalid` 與 409，其他一律用通用句。 */
export function reviewDeliveryErrorText(status: number, code: string | null): string {
  if (status === 400 && code === 'review_delivery_date_invalid') return REVIEW_DELIVERY_ERRORS.future;
  if (status === 409) return REVIEW_DELIVERY_ERRORS.notDraft;
  return REVIEW_DELIVERY_ERRORS.failed;
}

/** 委託人表單的提示（派工單決定 7）：委託人改聯絡資料會清空交付日。 */
export const MANDATOR_CONTACT_REVIEW_NOTE = '修改後，業者要重新記錄交付日。';
