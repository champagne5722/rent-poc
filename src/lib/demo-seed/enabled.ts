// 示範資料與示範帳號切換（網址的 account 參數、示範代號的案件、合約與物件）只給示範與測試環境（#955）。
// 判斷：
//   NODE_ENV 不是 production：本機開發、vitest、Playwright 的 next dev。
//   K_SERVICE 是示範站的服務名稱：Cloud Run 一定會注入它（docs/deployment.md，服務 rent-poc-demo）。
//   E2E_DEMO_DATA 是 1 而且不在 Cloud Run（沒有 K_SERVICE）：E2E 在正式建置上跑（#940、#1131），NODE_ENV 一定是 production，
//     由外殼 scripts/e2e/run-e2e.sh 宣告自己是測試環境。部署的環境一定有 K_SERVICE，所以這個變數在正式站設錯也無效。
// 其他的 production 一律關閉，正式畫面只讀資料庫。以後新增正式站時，服務名稱不同，自然關閉。
export const DEMO_SERVICE_NAME = 'rent-poc-demo';

export function demoDataEnabled(env: { NODE_ENV?: string; K_SERVICE?: string; E2E_DEMO_DATA?: string } = process.env): boolean {
  if (env.NODE_ENV !== 'production') return true;
  if (env.K_SERVICE) return env.K_SERVICE === DEMO_SERVICE_NAME;
  return env.E2E_DEMO_DATA === '1';
}
