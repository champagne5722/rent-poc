// 「整戶上的案件」的可見範圍（#1258）：資產列表與資產詳情用同一個條件。
// 自己的物件列出讀得到的全部案件；受託的物件只列自己主辦的案件（業者因為是別家案件的當事人而讀得到的，不列）。
// 沒給 viewer 時（單元測試的資料）不過濾。

export function isWholeCaseVisible(c: { hostOrgId?: string }, viewer?: { orgId: string; owned: boolean }): boolean {
  return viewer === undefined || viewer.owned || c.hostOrgId === viewer.orgId;
}
