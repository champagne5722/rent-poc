// 前台詢問表單的檢查（#761）。資料庫另有 CHECK，這裡先擋並給看得懂的訊息。
import { INQUIRY_NOTICE_VERSION } from './notice';

export interface InquiryInput {
  name: string;
  phone: string;
  email: string;
  viewing_note: string;
  message: string;
}

export type InquiryInputResult = { ok: true; value: InquiryInput } | { ok: false; error: string };

export const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const PHONE = /^[0-9+()\- ]{8,20}$/;

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export function parseInquiryInput(body: unknown): InquiryInputResult {
  if (typeof body !== 'object' || body === null) return { ok: false, error: '詢問的內容格式不對' };
  const b = body as Record<string, unknown>;
  if (b.notice_version !== INQUIRY_NOTICE_VERSION) return { ok: false, error: '個資告知已更新，請重新整理頁面後再送出' };
  if (b.consent !== true) return { ok: false, error: '請先閱讀並同意個資告知' };
  const name = text(b.name);
  if (!name || name.length > 40) return { ok: false, error: '姓名必填，40 字以內' };
  const phone = text(b.phone);
  if (!PHONE.test(phone)) return { ok: false, error: '請填手機號碼' };
  const email = text(b.email).toLowerCase();
  if (email.length > 254 || !EMAIL.test(email)) return { ok: false, error: '請填正確的 Email，簽約時會用到' };
  const viewingNote = text(b.viewing_note);
  if (viewingNote.length > 200) return { ok: false, error: '方便看屋的時間 200 字以內' };
  const message = text(b.message);
  if (message.length > 1000) return { ok: false, error: '留言 1000 字以內' };
  return { ok: true, value: { name, phone, email, viewing_note: viewingNote, message } };
}
