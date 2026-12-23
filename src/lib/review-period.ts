// 契約審閱期（MIL-242、MIL-207）。純函式，沒有 I/O，沒有 fs，client 端也能引用。
//
// 租賃、轉租、委託管理三種契約的公告都要求至少三日的審閱期（消費者保護法第 11 條之 1），
// 房屋委託租賃契約書的範本封面寫明審閱期至少為三日。
// 點點簽沒有「最早簽署時間」的參數，所以閘門放在平台的送簽：業者先記錄交付契約全文的日期，滿三個曆日才能線上送簽。
//
// 起算：民法第 120 條第 2 項，始日不算入。交付日是 D，審閱期是 D+1、D+2、D+3，最早可簽的時點是 D+4 的 0 點（台北）。
// 曆日，不用工作日，休息日不順延。依據：docs/research/paper-signing-settlement-expiry-law.md 第四題。
//
// 沒有任何參數、旗標或環境變數能跳過或縮短這個閘門。紙本的警示（MIL-249）用同一個 `reviewSignableOn`。
// 「現在」一律由呼叫端傳入，這裡不讀系統時鐘。

import type { ContractType } from './labels';

/** 審閱期的日數（公告：至少三日）。委託管理的 `reviewDays` 是業者自己加碼的日數，閘門不用它。 */
export const REVIEW_PERIOD_DAYS = 3;

/** 沒有交付日。送簽前必須先記錄交付契約全文的日期。 */
export const REVIEW_NOT_DELIVERED_CODE = 'review_not_delivered' as const;
/** 審閱期還沒滿。 */
export const REVIEW_PERIOD_OPEN_CODE = 'review_period_open' as const;

export type ReviewGateCode = typeof REVIEW_NOT_DELIVERED_CODE | typeof REVIEW_PERIOD_OPEN_CODE;

/** 受閘門管的合約類型。包租與點交證明不適用（包租能記錄交付日，但不擋）。 */
const GATED_TYPES: ReadonlySet<ContractType> = new Set<ContractType>(['lease', 'sublease', 'management', 'letting_mandate']);

export function reviewGateApplies(contractType: ContractType): boolean {
  return GATED_TYPES.has(contractType);
}

/**
 * 草稿的 `fields` 不得出現的鍵。交付日在合約欄位 review_delivered_on，只由 POST /api/contracts/[id]/review-delivery 寫入。
 * 草稿存檔時請求帶這些鍵一律丟掉（MIL-242）。
 */
export const REVIEW_DELIVERY_FIELD_KEYS: readonly string[] = ['reviewDeliveredOn', 'reviewDeliveredAt', 'review_delivered_on', 'review_delivered_at'];

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 是不是存在的日曆日（YYYY-MM-DD）。 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE_PATTERN.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

const TAIPEI_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** 台北日期的今天（YYYY-MM-DD）。 */
export function taipeiDateOf(now: Date): string {
  return TAIPEI_DATE.format(now);
}

/**
 * 可簽日：交付日加 4 日，台北日期（YYYY-MM-DD）。始日不算入。
 * 台北沒有日光節約時間，所以直接用日曆日相加。
 */
export function reviewSignableOn(deliveredOn: string): string {
  if (!isCalendarDate(deliveredOn)) throw new Error('交付日必須是 YYYY-MM-DD 的日曆日');
  const [y, mo, d] = deliveredOn.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, d + REVIEW_PERIOD_DAYS + 1)).toISOString().slice(0, 10);
}

/** 可簽的時點：可簽日的 0 點（台北）。到了這個時點（含）才能線上送簽。 */
export function reviewSignableFrom(deliveredOn: string): Date {
  return new Date(`${reviewSignableOn(deliveredOn)}T00:00:00+08:00`);
}

/** 交付日早於交付之後的內容最後改動日。API 的 400 回應帶這個 code。 */
export const REVIEW_DELIVERY_BEFORE_CHANGE_CODE = 'review_delivery_before_change' as const;

/**
 * 交付日早於下限的說明：寫原因與最早能填的日期。API 與畫面用同一句。
 * @param changedOn 契約內容最後一次改動的台北日期（YYYY-MM-DD）。
 */
export function reviewDeliveryBeforeChangeMessage(changedOn: string): string {
  return `契約內容在交付後於 ${changedOn} 改動過，改動前的條款對方沒有看過，交付日不得早於這一天，最早能填 ${changedOn}`;
}

/**
 * 交付日的輸入檢查。回傳問題的說明，沒有問題回 null。
 * 交付日必須是日曆日，而且不得晚於台北日期的今天：契約全文不能在未來交付。
 * 記錄過交付日之後內容又改動時（changedAfterDeliveryOn 有值），交付日不得早於最後改動日：對方看的必須是改動後的條款（消費者保護法第 11 條之 1）。
 * 還沒記錄過交付日（null 或沒給）時沒有下限，得填建立日之前在平台外交付的日期（#1164）。資料庫的觸發器用同一條規則。
 */
export function reviewDeliveryDateIssue(deliveredOn: unknown, now: Date, changedAfterDeliveryOn?: string | null): string | null {
  if (!isCalendarDate(deliveredOn)) return '交付日必須是 YYYY-MM-DD 的日期';
  if (deliveredOn > taipeiDateOf(now)) return '交付日不得晚於今天';
  if (changedAfterDeliveryOn && deliveredOn < changedAfterDeliveryOn) return reviewDeliveryBeforeChangeMessage(changedAfterDeliveryOn);
  return null;
}

export type ReviewGateResult =
  | { ok: true }
  | { ok: false; code: ReviewGateCode; message: string; signableOn: string | null };

export const REVIEW_NOT_DELIVERED_MESSAGE = '請先記錄交付契約全文的日期，交付滿三個曆日後才能線上送簽';

export function reviewPeriodOpenMessage(signableOn: string): string {
  return `契約全文交付後要滿三個曆日才能線上送簽，最早可簽日是 ${signableOn}（台北時間 0 點）`;
}

/**
 * 線上送簽的審閱期閘門。
 * @param deliveredOn 交付日（YYYY-MM-DD）。沒有記錄是 null。
 * @param now 現在。呼叫端傳入，測試用假時鐘。
 */
export function reviewGate(input: { contractType: ContractType; deliveredOn: string | null | undefined; now: Date }): ReviewGateResult {
  return reviewGateApplies(input.contractType) ? reviewPeriodGate(input) : { ok: true };
}

/** 審閱期的判定，不看合約類型。 */
export function reviewPeriodGate(input: { deliveredOn: string | null | undefined; now: Date }): ReviewGateResult {
  if (!input.deliveredOn) {
    return { ok: false, code: REVIEW_NOT_DELIVERED_CODE, message: REVIEW_NOT_DELIVERED_MESSAGE, signableOn: null };
  }
  const signableOn = reviewSignableOn(input.deliveredOn);
  if (input.now.getTime() < reviewSignableFrom(input.deliveredOn).getTime()) {
    return { ok: false, code: REVIEW_PERIOD_OPEN_CODE, message: reviewPeriodOpenMessage(signableOn), signableOn };
  }
  return { ok: true };
}
