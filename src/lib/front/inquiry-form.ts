// 詢問表單的欄位檢查（#763）。規則與 src/lib/inquiries/input.ts 相同，錯誤訊息對到欄位。
import { EMAIL, PHONE } from '@/lib/inquiries/input';

export interface InquiryValues {
  name: string;
  phone: string;
  email: string;
  viewing_note: string;
  message: string;
  consent: boolean;
}

export type InquiryField = 'name' | 'phone' | 'email' | 'viewing_note' | 'message' | 'consent';
export type InquiryErrors = Partial<Record<InquiryField, string>>;

/** 欄位在畫面上的順序。有錯誤時焦點移到第一個。 */
export const INQUIRY_FIELD_ORDER: readonly InquiryField[] = ['name', 'phone', 'email', 'viewing_note', 'message', 'consent'];

export function validateInquiry(v: InquiryValues): InquiryErrors {
  const errors: InquiryErrors = {};
  const name = v.name.trim();
  if (!name) errors.name = '請填姓名';
  else if (name.length > 40) errors.name = '姓名 40 字以內';
  if (!PHONE.test(v.phone.trim())) errors.phone = '請填手機號碼';
  const email = v.email.trim();
  if (email.length > 254 || !EMAIL.test(email)) errors.email = '請填正確的 Email，簽約時會用到';
  if (v.viewing_note.trim().length > 200) errors.viewing_note = '方便看屋的時間 200 字以內';
  if (v.message.trim().length > 1000) errors.message = '留言 1000 字以內';
  if (!v.consent) errors.consent = '請先閱讀並同意個資告知';
  return errors;
}

export function firstErrorField(errors: InquiryErrors): InquiryField | null {
  return INQUIRY_FIELD_ORDER.find((f) => errors[f]) ?? null;
}
