// 紙本簽署確認頁的畫面文字（#1537）。不含任何元件或樣式，所以現行的畫面（ConfirmScreen，Ant Design）與官方元件的畫面（OfficialConfirmScreen）用同一份。
// 文字與格式從 ConfirmScreen.tsx 與 PublicScreens.tsx 原樣搬來，一字不改。改任何一句，兩個畫面同時改。
// 用詞：用「確認」，不用「電子簽署」，不宣稱確認有電子簽章的效力（ADR-0032 決議 3）。

export type ScreenAnswer = 'confirmed' | 'declined';

export const ACKNOWLEDGE_LABEL = '我已閱讀個人資料告知';
export const CONFIRM_BUTTON_LABEL = '這是我簽的契約';
export const DECLINE_BUTTON_LABEL = '我沒有簽這份契約';
export const SCAN_UNAVAILABLE_HINT = '掃描檔打不開時，請向業者索取新的連結。';
export const REASON_MAX_LENGTH = 200;
export const DONE_TITLES: Record<ScreenAnswer, string> = { confirmed: '已記錄你的確認', declined: '已記錄你的否認' };

/** 確認頁上固定的字。順序照畫面由上而下。 */
export const CONFIRM_TEXT = {
  intro: '請讀完下面的內容，再確認這份契約是不是你簽的。',
  practiceLabel: '業者',
  addressLabel: '租賃標的地址',
  signedOnLabel: '簽署日',
  noticeTitle: '個人資料告知',
  scanTitle: '契約掃描檔',
  scanLink: '開啟契約掃描檔（新分頁）',
  choiceTitle: '你的確認',
  sectionLabel: '確認',
  reviewTitle: '再確認一次',
  submitConfirm: '送出確認',
  submitDecline: '送出否認',
  back: '回上一步',
  reload: '重新整理頁面',
} as const;

/** 「你是這份契約的承租人。」 */
export const seatLine = (seatTitle: string) => `你是這份契約的${seatTitle}。`;
/** 沒勾選個資告知時，按鈕旁的說明。 */
export const gateHint = () => `勾選「${ACKNOWLEDGE_LABEL}」後，才能按下按鈕。`;
/** 再確認一次的提問。 */
export const reviewPrompt = (answer: ScreenAnswer) => `你要記錄「${answer === 'confirmed' ? CONFIRM_BUTTON_LABEL : DECLINE_BUTTON_LABEL}」嗎？送出後不能更改。`;
/** 否認原因欄的標籤。 */
export const reasonLabel = () => `原因（選填，${REASON_MAX_LENGTH} 字以內）`;

/** 公開確認頁共用的外殼與固定畫面的字（紙本簽署與代辦申請共用）。 */
export const FRAME_TEXT = {
  invalidTitle: '連結無法使用',
  failedTitle: '暫時無法開啟',
  failedMessage: '頁面載入失敗，請稍後再試。',
  reload: '重新整理頁面',
  loadingLabel: '正在載入頁面',
  doneHint: '你可以關閉這個頁面。',
} as const;

const SIGNED_ON = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 簽署日。YYYY-MM-DD 寫成「2026 年 11 月 1 日」，格式不符時照原文。 */
export function formatSignedOn(value: string): string {
  const match = SIGNED_ON.exec(value);
  if (!match) return value;
  return `${match[1]} 年 ${Number(match[2])} 月 ${Number(match[3])} 日`;
}
