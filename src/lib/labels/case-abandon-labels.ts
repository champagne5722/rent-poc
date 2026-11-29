// 放棄草稿案件的畫面文字（MIL-253）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 為準：「放棄案件」是固定名稱，案件放棄後的狀態顯示為「已放棄」。「撤回送簽」是合約詳情頁的撤回動作。
// 文字不含任何個人資料。每句 40 字以內。

/** 「放棄案件」的名稱只在這裡寫一次。 */
export const ABANDON_ACTION_LABEL = '放棄案件';

export const CASE_ABANDON_TEXT = {
  title: ABANDON_ACTION_LABEL,
  /** 草稿的說明，兩句。 */
  draftLead: '這個案件還在草稿。放棄後，案件不再進行。',
  draftContracts: '案件下的合約不會刪除，仍然能查看。',
  submit: ABANDON_ACTION_LABEL,
  confirmTitle: ABANDON_ACTION_LABEL,
  /** 確認視窗寫明後果：唯讀、不能復原、合約保留、要重來從物件建立新案件。 */
  confirmBody: '放棄後案件變成唯讀，不能復原。案件下的合約不會刪除。要重新開始時，從物件建立新的案件。',
  confirmOk: '確認放棄',
  confirmCancel: '再想一下',
  abandoned: '案件已放棄。',
  /** 簽署中的說明：先撤回送簽，回到草稿後才能放棄。 */
  signingLead: '簽署中的案件不能直接放棄。',
  signingOrder: '先到目前合約撤回送簽。案件回到草稿後，才能放棄。',
} as const;

const ABANDON_FALLBACK = '放棄失敗，請稍後再試。';

/** 放棄失敗的固定文字。`wrong_state` 的兩種說明由伺服器的訊息決定：簽署中要先撤回，其他狀態只有草稿能放棄。 */
export function abandonErrorText(status: number, code: string | null, serverMessage?: string): string {
  if (status === 0) return '網路連線失敗，請檢查連線後再試。';
  if (status === 409 && code === 'wrong_state') return serverMessage ? `${serverMessage}。請重新整理頁面確認案件狀態。` : '案件已不在草稿。請重新整理頁面確認案件狀態。';
  if (status === 404 || status === 403) return '找不到這個案件，或你沒有放棄案件的權限。';
  return ABANDON_FALLBACK;
}
