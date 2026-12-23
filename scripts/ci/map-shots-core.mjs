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

/**
 * 頁面上照片的判斷（#1327）。images 是頁面上每張 img 的事實：網址、看不看得見、是否載完、寬度、decode() 是否成功。
 * 看不見的（例如桌機收起來的、關著的放大視窗裡的）不檢查。看得見的張數少於 minimum，或有任何一張沒載到內容，都回傳說明；否則回傳 null。
 */
export function imageProblem(images, minimum) {
  const shown = images.filter((i) => i.visible);
  if (shown.length < minimum) return `頁面上看得見的照片預期至少 ${minimum} 張，只有 ${shown.length} 張`;
  const bad = shown.filter((i) => !i.complete || !(i.naturalWidth > 0) || i.decoded !== true);
  return bad.length > 0 ? `${bad.length} 張照片沒有載到內容（第一張：${bad[0].src}）` : null;
}

/**
 * 後台照片區的三個動作各自要有的結果（#1327）。before、after 是動作前後的照片編號，依畫面順序，第一張是封面。
 * upload：多一張，原本的照片順序不變。cover：張數不變、picked 排第一。remove：少一張，picked 不在了。
 */
export function adminStepProblem(step, before, after, picked) {
  if (step === 'upload') {
    if (after.length !== before.length + 1) return `上傳後張數必須多 1 張，卻是 ${before.length} 張變成 ${after.length} 張`;
    if (before.some((id, i) => after[i] !== id)) return '上傳後原本的照片不得變動順序';
    return null;
  }
  if (step === 'cover') {
    if (after.length !== before.length) return `換封面不得改變張數，卻是 ${before.length} 張變成 ${after.length} 張`;
    if (after[0] !== picked || before[0] === picked) return `封面必須換成 ${picked}，換完的第一張是 ${after[0]}`;
    return null;
  }
  if (step === 'remove') {
    if (after.length !== before.length - 1) return `移除後張數必須少 1 張，卻是 ${before.length} 張變成 ${after.length} 張`;
    if (after.includes(picked)) return `移除後 ${picked} 還在`;
    return null;
  }
  return `不認得的步驟：${step}`;
}
