// 包租與轉租畫面的文字（MIL-211 畫面段甲）：屋主下載已簽包租合約、轉租簽完後通知屋主的區塊、建約精靈的租賃範圍與次承租人通訊地址。
// 純常數與純函式，畫面、必填檢查與測試共用。稱謂用法定稱謂：出租人、包租業、次承租人，畫面不印「甲方」「乙方」。
// 用詞：寫「已寄出通知」與日期，不寫「已完成法定通知」。寄出不等於屋主已收到，法律效果由法務判定。

/** 轉租合約的次承租人通訊地址。必填檢查的缺漏清單與精靈欄位標籤用同一個詞。 */
export const SUBLEASE_MAILING_ADDRESS_LABEL = '次承租人通訊地址';

/** 通訊地址與房間位置的字數上限。伺服器沒有另外限制，畫面擋住過長的輸入。 */
export const MAILING_ADDRESS_MAX_LENGTH = 200;
export const LEASE_SCOPE_NOTE_MAX_LENGTH = 200;

export const SUBLEASE_MAILING_ADDRESS_TEXT = {
  label: SUBLEASE_MAILING_ADDRESS_LABEL,
  /** 欄位下的說明。依條例第 29 條第 3 項，簽約後要以書面通知屋主次承租人的資訊。 */
  hint: '簽約後通知屋主時會寫入這個地址，送簽前必須填寫。',
  requiredMessage: `請輸入${SUBLEASE_MAILING_ADDRESS_LABEL}`,
  tooLongMessage: `${SUBLEASE_MAILING_ADDRESS_LABEL}最多 ${MAILING_ADDRESS_MAX_LENGTH} 字`,
} as const;

export const LEASE_SCOPE_TEXT = {
  card: '租賃範圍',
  scopeLabel: '租賃範圍',
  whole: '租賃住宅全部',
  part: '租賃住宅一部',
  noteLabel: '一部的房間與位置',
  noteHint: '寫明房間、樓層或位置。通知屋主時會照原文帶入。',
  noteTooLongMessage: `房間與位置最多 ${LEASE_SCOPE_NOTE_MAX_LENGTH} 字`,
  /** 確認頁摘要的標題。 */
  summaryLabel: '租賃範圍',
  summaryWhole: '租賃住宅全部',
  summaryPart: (note: string) => (note ? `租賃住宅一部（${note}）` : '租賃住宅一部（未寫明房間與位置）'),
} as const;

export const MASTER_LEASE_DOWNLOAD_TEXT = {
  /** 合約卡的欄位標題與連結文字。 */
  column: '已簽合約',
  link: '下載已簽合約',
} as const;

export const OWNER_NOTICE_TEXT = {
  title: '通知屋主',
  /** 區塊說明。只寫依據與平台做的事，不寫法律效果。 */
  intro: '轉租合約簽完後，包租業要在 30 日內以書面通知屋主。通知內容是轉租的範圍、期間與次承租人的資訊。平台會自動寄出，並留存寄出的原文。',
  loading: '正在讀取通知狀態。',
  loadFailed: '讀取通知狀態失敗，請重新整理頁面。',
  completedOn: '轉租合約簽完日',
  dueOn: '通知期限',
  /** 已寄出通知，寫最近一次寄出的時間。不寫「已完成法定通知」。 */
  notified: (sentAt: string) => `已寄出通知，最近一次寄出時間 ${sentAt}。`,
  queuedOnly: '已排入寄送，尚未寄出。寄出後這裡會顯示寄出時間。',
  notYet: (dueOn: string) => `尚未寄出通知。通知期限是 ${dueOn}。`,
  overdue: (dueOn: string) => `尚未寄出通知，已超過通知期限 ${dueOn}。請盡快補寄，或另以書面通知屋主。`,
  noOwner: '案件沒有能收到通知的屋主，請另以書面通知屋主。',
  historyTitle: '寄送紀錄',
  originLabel: { contract_completed: '簽完後自動寄出', resend: '補寄' } as const,
  sentLabel: (sentAt: string) => `寄出時間 ${sentAt}`,
  queuedLabel: (queuedAt: string) => `排入時間 ${queuedAt}，尚未寄出`,
  recipient: (email: string) => `收件人 ${email}`,
  bodyToggle: '信件原文',
  resendButton: '補寄通知',
  resendConfirmTitle: '補寄通知給屋主',
  resendConfirmBody: '平台會再寄一封通知給屋主，信中含次承租人的姓名與通訊地址。同一個案件 24 小時內最多補寄 3 次。',
  resendConfirmOk: '確認補寄',
  resendConfirmCancel: '再想一下',
  resendDone: '已排入補寄。寄出後這裡會顯示寄出時間。',
} as const;

const RESEND_FALLBACK = '補寄失敗，請稍後再試。';

/** 補寄失敗的固定文字，依狀態碼與錯誤碼對照。畫面不顯示伺服器的原始訊息。 */
export function ownerNoticeResendErrorText(status: number, code: string | null): string {
  if (status === 0) return '網路連線失敗，請檢查連線後再試。';
  if (status === 429 && code === 'sublease_owner_notice_rate_limited') return '24 小時內最多補寄 3 次，已達上限，請稍後再試。';
  if (status === 409 && code === 'sublease_owner_notice_no_recipient') return OWNER_NOTICE_TEXT.noOwner;
  if (status === 409 && code === 'sublease_owner_notice_not_applicable') return '轉租合約還沒有簽完，沒有需要通知屋主的事項。';
  if (status === 404 || status === 403) return '找不到這個案件，或你沒有補寄通知的權限。';
  return RESEND_FALLBACK;
}
