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

/** 該寫「合約已重新讀取」並把焦點移過去：焦點原本在重新讀取上（announce），而且這次讀成功了。 */
export function reloadResultShown({ announce, error, reloading, current }: { announce: boolean; error: string | null; reloading: boolean; current: boolean }): boolean {
  return announce && error === null && !reloading && current;
}
