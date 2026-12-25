// 公開確認頁共用的外殼與固定畫面的字（#1537）。不含任何元件或樣式。
// 三個公開連結頁共用同一組畫面：紙本簽署的確認頁（/confirm/[code]）、代辦確認頁（/proxy-confirm/[code]）、轉租同意頁（/sublease-consent/[code]）。
// Ant Design 版（src/components/public-confirm/PublicScreens.tsx）與官方元件版（OfficialScreens.tsx）用同一份，一字不改。

export const FRAME_TEXT = {
  invalidTitle: '連結無法使用',
  failedTitle: '暫時無法開啟',
  failedMessage: '頁面載入失敗，請稍後再試。',
  reload: '重新整理頁面',
  loadingLabel: '正在載入頁面',
  doneHint: '你可以關閉這個頁面。',
} as const;
