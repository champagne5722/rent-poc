// 代辦申請確認頁的畫面文字（MIL-258 畫面段乙）。告知、確認文字與同意句的全文由 API 提供，不放在這裡。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力。稱謂用 GLOSSARY.md 的詞：業者、屋主、物件、代辦申請。
// 每句 40 字以內。

export const PAGE_TITLE = '確認代辦申請';

export const SECTION_TITLES = {
  summary: '申請內容',
  notices: '個人資料告知',
  statement: '確認文字',
  consent: '你的同意',
  answer: '你的回答',
} as const;

/** 申請內容的欄位名稱。 */
export const SUMMARY_LABELS = {
  practice: '業者',
  taxId: '統一編號',
  owner: '屋主姓名（業者代填）',
  address: '物件地址',
  building: '建號',
} as const;

/** 代辦告知的標題。謄本告知與申請送出者資料告知的標題用 API 回的。 */
export const NOTICE_TITLE = '代辦申請個資告知';

export const introText = (practiceName: string, kindLabel: string) =>
  `${practiceName}替你提出「${kindLabel}」。請讀完下面的內容，再決定要確認或否認。`;

export const NOTICE_INTRO = '請先讀完下面三份告知，再決定要確認或否認。';
export const CONSENT_INTRO = '確認之前，請先勾選下面的同意句。';

export const CONFIRM_BUTTON_LABEL = '確認';
export const DECLINE_BUTTON_LABEL = '否認';
export const SUBMIT_DECLINE_LABEL = '送出否認';
export const BACK_LABEL = '回上一步';

export const CONFIRM_GATE_HINT = '勾選上面的同意句後，才能按「確認」。';
export const DECLINE_STEP_TITLE = '再確認一次';
export const DECLINE_STEP_BODY = '你要否認這份申請嗎？送出後，這個連結立即失效，不能更改。';

export const DONE_TITLES = { confirmed: '已記錄你的確認', declined: '已記錄你的否認' } as const;

/** 網路中斷時的後備訊息。其他情況用 API 回的固定訊息。 */
export const NETWORK_FAILED_MESSAGE = '網路發生問題，請檢查連線後再按一次。';
export const RETRY_FALLBACK_MESSAGE = '暫時無法完成，請稍後再按一次。';
/** 409 之後，頁面已重新讀取。請對方從頭再讀一次。 */
export const UPDATED_MESSAGE = '告知或確認文字已更新，頁面已重新載入。請從頭再讀一次，再回答。';
