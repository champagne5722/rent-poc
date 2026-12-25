// 重新讀取合約的狀態推導（#1566）。不另外記「讀取中」的旗標：旗標會在來源換掉時過期。

/** 使用者按重新讀取的那一次：哪個來源、第幾次。 */
export interface ReloadRequest {
  source: string;
  n: number;
}
/** 一次讀取的結果（成功或失敗）：哪個來源、是第幾次要求觸發的。 */
export interface ReadResult {
  source: string;
  n: number;
}

/** 這個來源的這次重讀還沒有結果。來源換掉、變成 null、沒按過，都不是讀取中。 */
export function isReloading(request: ReloadRequest | null, source: string | null, results: readonly ReadResult[]): boolean {
  if (request === null || source === null || request.source !== source) return false;
  return !results.some((result) => result.source === source && result.n >= request.n);
}

/**
 * 該寫「合約已重新讀取」：這次要求是在 pending 這個來源上按的（按的當下焦點在重新讀取上），而且現在的來源還是它、讀成功了。
 * 來源換掉就不成立，所以結果文字會跟著消失，之後讀完不會再動焦點；按下一次重新讀取會重新判斷。
 */
export function reloadResultShown({ pending, source, error, reloading, current }: { pending: string | null; source: string | null; error: string | null; reloading: boolean; current: boolean }): boolean {
  return pending !== null && pending === source && error === null && !reloading && current;
}

/** 讀完的當下，焦點是不是沒人要：沒有焦點，或按鈕消失後落回頁面本身。在別的元件上就不搶。 */
export function focusIsFree(active: { tagName: string } | null): boolean {
  return active === null || active.tagName === 'BODY';
}
