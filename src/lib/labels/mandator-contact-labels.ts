// 委託人填資料表單的文字（MIL-212 畫面段乙）。純常數與純函式，畫面與測試共用。
// 稱謂用「委託人」，不印「甲方」。文字不含任何地址或電話的值。
import { CONTRACT_SENDING_CODE } from '../contract-sending';
import { MANDATOR_CONTACT_MESSAGES, type MandatorContactKey } from '../mandator-contact-rules';
import { MANDATOR_NOTICE_MESSAGES } from '../mandator-notice-choice';

export const MANDATOR_CONTACT_TEXT = {
  title: '委託人資料',
  intro: '委託管理合約必須記載委託人的戶籍地址、通訊地址與聯絡電話。業者要等你填完這三項，才能送出合約簽署。',
  /** 要選電子通知時多這一句（#1321）。 */
  noticeIntro: '是否同意以電子方式收受通知也要由你本人選，選完業者才能送出合約簽署。',
  editableNote: '這一頁的其他區塊是唯讀，只有這張卡能填寫。合約送出簽署之後，這三項資料不能再修改。',
  readOnlyNote: '合約已送出簽署，這三項資料不能再修改。',
  /** 要選電子通知時的唯讀說明（#1321）。 */
  readOnlyNoteWithNotice: '合約已送出簽署，這些資料與選擇不能再修改。',
  filledTag: '已填寫',
  unfilledTag: '尚未填寫',
  empty: '尚未填寫',
  save: '儲存',
  saved: '已儲存',
  loadFailed: '目前無法讀取委託人資料，請稍後重新整理頁面。',
  saveFailed: '儲存失敗，輸入的資料還在，請稍後再試。',
  notDraft: '合約已送出簽署，這三項資料不能再修改。',
  /** 送簽處理中（#1639）。委託人不能刪除合約，所以不用後端給業者的那一句。 */
  sending: '這份合約正在送簽，暫時不能修改，請稍後重新整理再試',
} as const;

export const MANDATOR_CONTACT_FIELD_LABELS: Record<MandatorContactKey, string> = {
  registeredAddress: '戶籍地址',
  mailingAddress: '通訊地址',
  phone: '聯絡電話',
};

/** 欄位下方的提示。不用 placeholder 當標籤。 */
export const MANDATOR_CONTACT_FIELD_HINTS: Record<MandatorContactKey, string> = {
  registeredAddress: '照戶籍謄本或身分證背面填寫。',
  mailingAddress: '收信的地址。與戶籍地址相同時，再填一次。',
  phone: '例如 0912-345-678 或 (02) 2345-6789。',
};

const KNOWN_VALIDATION_MESSAGES: ReadonlySet<string> = new Set(Object.values(MANDATOR_CONTACT_MESSAGES));

/** 存檔失敗的固定文字。400 只採用規則檔的四句訊息，其他伺服器訊息一律不顯示。 */
export function mandatorContactSaveErrorText(status: number, code: string | null, serverMessage?: string | null): string {
  if (status === 409 && code === 'not_draft') return MANDATOR_CONTACT_TEXT.notDraft;
  if (status === 409 && code === CONTRACT_SENDING_CODE) return MANDATOR_CONTACT_TEXT.sending;
  // 電子通知的選擇（#1321）
  if (status === 409 && code === 'notice_stale') return MANDATOR_NOTICE_MESSAGES.stale;
  if (status === 400 && code === 'notice_choice_required') return MANDATOR_NOTICE_MESSAGES.required;
  if (status === 400 && serverMessage && KNOWN_VALIDATION_MESSAGES.has(serverMessage)) return serverMessage;
  return MANDATOR_CONTACT_TEXT.saveFailed;
}
