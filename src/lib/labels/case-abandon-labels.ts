// 放棄案件的畫面文字（MIL-253）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 為準：「放棄案件」是固定名稱，案件放棄後的狀態顯示為「已放棄」。「撤回送簽」是合約詳情頁的撤回動作。
// 文字不含任何個人資料。每句 40 字以內。

/** 「放棄案件」的名稱只在這裡寫一次。 */
export const ABANDON_ACTION_LABEL = '放棄案件';

export const CASE_ABANDON_TEXT = {
  title: ABANDON_ACTION_LABEL,
  /** 草稿的說明。 */
  draftLead: '這個案件還在草稿。放棄後，案件不再進行。',
  /** 放棄案件對合約的影響：頁面與確認視窗都寫，不只放在確認視窗（#1049）。 */
  notTerminate: '放棄案件不終止合約，也不刪除案件底下的合約。',
  submit: ABANDON_ACTION_LABEL,
  confirmTitle: ABANDON_ACTION_LABEL,
  /** 確認視窗寫明後果：唯讀、不能復原、要重來從物件建立新案件。合約的影響用 notTerminate。 */
  confirmBody: '放棄後案件變成唯讀，不能復原。要重新開始時，從物件建立新的案件。',
  confirmOk: '確認放棄',
  confirmBusy: '放棄中…',
  confirmCancel: '再想一下',
  abandoned: '案件已放棄。',
  /** 還有文件在簽的說明：先撤回送簽，才能放棄。 */
  signingLead: '還有文件在簽署中，不能放棄案件。',
  signingOrder: '請先撤回送簽，撤回後才能放棄案件。',
  /** 簽署中，沒有文件在簽。 */
  signingIdleLead: '目前沒有文件在簽署中。放棄後，案件不再進行。',
  /** 契約已簽完、另一份必要文件沒有完成（#855）。契約在雙方之間仍然有效（民法第 153 條），平台不能讓它失效。 */
  completedLead: '契約已由雙方簽署完成，在雙方之間仍然有效。',
  completedOrder: '請先和對方談妥終止這份契約，並留下書面。已完成的文件會保留。',
  agreed: '雙方已同意終止這份契約',
  reasonLabel: '放棄的原因（必填）',
  reasonHint: '最多 200 字',
} as const;

const ABANDON_FALLBACK = '放棄失敗，請稍後再試。';

/** 放棄失敗的固定文字。409 的說明由伺服器的訊息決定。 */
export function abandonErrorText(status: number, code: string | null, serverMessage?: string): string {
  if (status === 0) return '網路連線失敗，請檢查連線後再試。';
  if (status === 409 && code === 'wrong_state') return serverMessage ? `${serverMessage}。請重新整理頁面確認案件狀態。` : '案件已生效或已結束。請重新整理頁面確認案件狀態。';
  if (status === 409 && serverMessage) return `${serverMessage}。`;
  if (status === 404 || status === 403) return '找不到這個案件，或你沒有放棄案件的權限。';
  return ABANDON_FALLBACK;
}
