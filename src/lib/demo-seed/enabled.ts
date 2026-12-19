// 示範資料與示範帳號切換（網址的 account 參數、示範代號的案件、合約與物件）只給示範與測試環境（#955）。
// 判斷用既有的環境變數，沒有新增設定：
//   NODE_ENV 不是 production：本機開發、vitest、Playwright 的 next dev。
//   K_SERVICE 是示範站的服務名稱：Cloud Run 一定會注入它（docs/deployment.md，服務 rent-poc-demo）。
// 其他的 production 一律關閉，正式畫面只讀資料庫。以後新增正式站時，服務名稱不同，自然關閉。
export const DEMO_SERVICE_NAME = 'rent-poc-demo';

export function demoDataEnabled(env: { NODE_ENV?: string; K_SERVICE?: string } = process.env): boolean {
  return env.NODE_ENV !== 'production' || env.K_SERVICE === DEMO_SERVICE_NAME;
}
