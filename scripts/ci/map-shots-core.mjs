// 找租屋地圖截圖（#1324）的判斷邏輯。Playwright 的步驟（e2e/map-shots/）只負責蒐集事實，判斷寫在這裡，才能單獨測試。

/** 加在截圖上的註明。不改產品畫面，截圖時另外加在圖的上方。 */
export const CAPTION = '測試環境，示範資料';

const GROUP = /這裡有 (\d+) 間租屋/;

/** 地圖上標籤的間數。單間的標籤沒有 aria-label，算 1；合成一組的標籤寫「這裡有 N 間租屋」。 */
export function pinTotal(labels) {
  return labels.reduce((sum, label) => sum + Number(label?.match(GROUP)?.[1] ?? 1), 0);
}

/** 標的間數少於預期就是漏標，回傳說明；否則回傳 null。 */
export function pinProblem(expected, labels) {
  const actual = pinTotal(labels);
  return actual < expected ? `地圖有漏標：預期 ${expected} 間，只有 ${actual} 間標在地圖上` : null;
}

const TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/.+\.pbf(\?|$)/;

/** 底圖的向量圖磚。字型檔（/fonts/）與圖資目錄不算。 */
export const isTileUrl = (url) => TILE.test(url);

/**
 * 圖磚載入的判斷。events 是瀏覽器發出的請求，status 是 HTTP 狀態，連線失敗是 null，還沒有結果是 undefined（不算成功也不算失敗）。
 * 沒有任何圖磚成功，或有圖磚失敗，都回傳說明；否則回傳 null。
 */
export function tileProblem(events) {
  const tiles = events.filter((e) => isTileUrl(e.url));
  const failed = tiles.filter((e) => e.status === null || (e.status !== undefined && e.status >= 400));
  if (failed.length > 0) return `${failed.length} 張圖磚載入失敗（第一張狀態：${failed[0].status ?? '連線失敗'}）`;
  if (!tiles.some((e) => e.status !== undefined && e.status !== null && e.status < 400)) return '沒有載到任何圖磚，底圖是空的';
  return null;
}

/** 已發出請求、還沒有結果的圖磚張數。 */
export const pendingTileCount = (events) => events.filter((e) => isTileUrl(e.url) && e.status === undefined).length;

/** 還有圖磚沒回應就回傳說明（截圖前等不到時用），否則回傳 null。 */
export function pendingProblem(events) {
  const n = pendingTileCount(events);
  return n > 0 ? `${n} 張圖磚沒有回應` : null;
}
