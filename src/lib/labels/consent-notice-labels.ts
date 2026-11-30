// 個資告知同意畫面共用的文字與判斷（MIL-262 畫面段）。六個同意畫面都從這裡取。
// 純函式與常數，不依賴伺服端模組：畫面程式碼可以直接匯入。

/**
 * 版本過期的 code。與伺服端 `src/lib/consent/version-check.ts` 的 `NOTICE_STALE_CODE` 相同。
 * 伺服端模組依賴 route 工具，畫面不能匯入，所以這裡留一份，由 `consent-notice-labels.test.ts` 比對。
 */
export const NOTICE_STALE_CODE = 'notice_stale';

/** 版本過期後，畫面顯示的固定文字。API 回的 `error` 文字不直接顯示。 */
export const NOTICE_STALE_TEXT = '個資告知的內容已更新。請閱讀新的內容後再回答。';

/** 同意請求回的是不是「告知版本過期」：狀態碼 409 並且 code 是 notice_stale。其他 409 不算。 */
export function isNoticeStale(status: number, json: unknown): boolean {
  if (status !== 409) return false;
  if (typeof json !== 'object' || json === null) return false;
  return (json as { code?: unknown }).code === NOTICE_STALE_CODE;
}

/** 畫面顯示的告知有沒有版本。沒有時，同意與反對的按鈕不能按。 */
export function hasNoticeVersion(version: unknown): version is number {
  return typeof version === 'number' && Number.isInteger(version);
}
