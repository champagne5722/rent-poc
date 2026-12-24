// 委託人自己填的三個欄位的規則（MIL-212 畫面段乙，補丁三）。
// 這是純檔：沒有資料庫、沒有稽核，伺服器（case-store/mandator-contact.ts）與表單共用同一份規則。
// 欄位是戶籍地址、通訊地址、聯絡電話（公告應記載事項第 15 點）。

export const MANDATOR_CONTACT_KEYS = ['registeredAddress', 'mailingAddress', 'phone'] as const;
export type MandatorContactKey = (typeof MANDATOR_CONTACT_KEYS)[number];
export type MandatorContact = Record<MandatorContactKey, string>;

/** GET 與 PUT /api/cases/[id]/mandator-contact 回的 data。 */
export interface MandatorContactView {
  contactFilled: boolean;
  /** 合約是不是草稿。不是草稿時畫面唯讀。 */
  editable: boolean;
  /** 已填的值。沒填的鍵是空字串。 */
  contact: MandatorContact;
  /**
   * 電子通知的同意（#1321）。applicable 是這份合約要不要委託人選（範本 v3 起，代辦帳號不問）。
   * choice 是委託人本人選過的紀錄；業者代勾的舊勾選不算，是 null。
   */
  notice: { applicable: boolean; choice: { email: boolean; platform: boolean; chosenAt: string } | null };
}

export const ADDRESS_MAX = 200;
export const PHONE_PATTERN = /^[0-9+\-()#\s]{5,30}$/;

export const MANDATOR_CONTACT_MESSAGES = {
  badBody: '請求內容格式有誤',
  required: '戶籍地址、通訊地址與聯絡電話都必須填寫',
  addressTooLong: `地址不得超過 ${ADDRESS_MAX} 個字`,
  phoneInvalid: '聯絡電話格式有誤',
} as const;

export type MandatorContactInput = { ok: true; value: MandatorContact } | { ok: false; message: string };

/** 檢查請求本文。三個欄位都必填，必須是字串，前後空白去掉。多的鍵一律丟掉，不寫進合約。 */
export function parseMandatorContact(body: unknown): MandatorContactInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, message: MANDATOR_CONTACT_MESSAGES.badBody };
  const record = body as Record<string, unknown>;
  const value = {} as MandatorContact;
  for (const key of MANDATOR_CONTACT_KEYS) {
    const raw = record[key];
    if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, message: MANDATOR_CONTACT_MESSAGES.required };
    value[key] = raw.trim();
  }
  if (value.registeredAddress.length > ADDRESS_MAX || value.mailingAddress.length > ADDRESS_MAX) {
    return { ok: false, message: MANDATOR_CONTACT_MESSAGES.addressTooLong };
  }
  if (!PHONE_PATTERN.test(value.phone)) return { ok: false, message: MANDATOR_CONTACT_MESSAGES.phoneInvalid };
  return { ok: true, value };
}

/** 單一欄位的檢查，給表單在離開欄位時顯示錯誤。通過回 null。規則與 parseMandatorContact 相同。 */
export function mandatorContactFieldIssue(key: MandatorContactKey, raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return MANDATOR_CONTACT_MESSAGES.required;
  const value = raw.trim();
  if (key === 'phone') return PHONE_PATTERN.test(value) ? null : MANDATOR_CONTACT_MESSAGES.phoneInvalid;
  return value.length > ADDRESS_MAX ? MANDATOR_CONTACT_MESSAGES.addressTooLong : null;
}
