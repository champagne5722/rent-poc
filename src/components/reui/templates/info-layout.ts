// 資訊頁版型的內容欄（#1131）：置中，最寬 --guided-content-max-width（#1128 的 760px），間距都用主題檔的代號。
// InfoTemplate 與 InfoSkeleton 共用，載入完成時版面不跳動。放在獨立的檔案，伺服器元件（骨架）才能直接讀這個字串。
export const INFO_CONTENT_COLUMN =
  'mx-auto flex w-full max-w-(--guided-content-max-width) flex-col gap-(--section-gap) px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)';
