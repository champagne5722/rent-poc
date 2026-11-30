// 確認視窗按下確認後的判斷（MIL-263 段三）。不碰畫面，方便單元測試。
// onConfirm 回 false 代表失敗，視窗維持開啟。回 true、void 或不回值，視窗照舊關閉。

/** 確認動作的回傳值：false 是失敗，其餘是完成。 */
export type ConfirmResult = boolean | void;

/** 確認後視窗要不要關。只有明確回 false 才維持開啟。 */
export function shouldCloseAfterConfirm(result: ConfirmResult): boolean {
  return result !== false;
}

/**
 * 視窗內要顯示的錯誤。只顯示「這個視窗這一次開啟期間」確認失敗的那一則。
 * 同一個失敗訊息可能傳給同一區的多顆確認鈕，沒有嘗試過的視窗不能顯示它。
 */
export function dialogError(failedInThisOpening: boolean, error: string | null | undefined): string | null {
  return failedInThisOpening && error ? error : null;
}
