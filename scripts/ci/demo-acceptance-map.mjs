// 部署後驗收：找租屋頁的公開租屋都標在地圖上，並留下電腦與手機各一張截圖（#1303，依據 #818、規格 #819）。
// 只讀前台公開頁與公開的 /api/rent/listings，不登入、不寫入。截圖只拍 /rent/search，不含登入後的畫面。
// 畫面與 API 的操作由呼叫端以 page、api 傳進來，這個檔不連線，所以判定規則與流程都能用假頁面測試。
import { join } from 'node:path';

/**
 * 示範種子的刊登說明都以這句開頭（src/lib/demo-seed/mock-data/seed/listings.ts 的 description）。
 * 驗收用它分辨示範組織的刊登與使用者自己建立的刊登；測試對照種子的原始檔，種子改字時先失敗。
 */
export const DEMO_DESCRIPTION = '示範資料，不是真實租屋。';

const LIST = 'section[aria-label="租屋列表"]';
const CARD_LINKS = `${LIST} a[href^="/rent/listings/"]`;
const PINS = '.maplibregl-canvas-container > button';
const NO_MAP = '頁面沒有地圖：可能沒有標了位置的已發布租屋';

/** 租屋卡片連結 /rent/listings/<id> 的編號；不是租屋連結回 null。 */
export function listingIdOf(href) {
  const match = /^\/rent\/listings\/([^/?#]+)/.exec(href ?? '');
  return match ? match[1] : null;
}

/** 頁面的「另有 N 間沒有標在地圖上」。沒有這句是 0。 */
export function parseMissingNote(text) {
  const match = /另有\s*(\d+)\s*間沒有標在地圖上/.exec(text ?? '');
  return match ? Number(match[1]) : 0;
}

/** 地圖上標示的間數：分開的標籤算 1 間，群組標籤的 aria-label 是「這裡有 N 間租屋」。 */
export function pinTotalOf(labels) {
  return labels.reduce((sum, label) => {
    const match = /這裡有\s*(\d+)\s*間租屋/.exec(label ?? '');
    return sum + (match ? Number(match[1]) : 1);
  }, 0);
}

/**
 * 判定。listIds：頁面列表的刊登編號。listings：/api/rent/listings 的資料（有 id、description、approx_lat、approx_lng）。
 * missingNote：頁面寫的漏標間數。pinTotal：地圖標示的間數。
 * 回傳 { problems, detail }：problems 非空就判失敗；detail 寫進摘要。
 */
export function judgeMapCoverage({ listIds, listings, missingNote, pinTotal }) {
  const problems = [];
  const byId = new Map(listings.map((l) => [l.id, l]));
  const unmatched = listIds.filter((id) => !byId.has(id));
  const missingRows = listIds.flatMap((id) => {
    const row = byId.get(id);
    return row && (row.approx_lat === null || row.approx_lng === null) ? [row] : [];
  });
  const demoMissing = missingRows.filter((r) => String(r.description ?? '').startsWith(DEMO_DESCRIPTION));
  const userMissing = missingRows.length - demoMissing.length;

  if (listIds.length === 0) problems.push('頁面沒有任何公開租屋');
  if (demoMissing.length > 0) problems.push(`示範組織的公開刊登有 ${demoMissing.length} 間沒標在地圖上`);
  if (missingNote !== missingRows.length) problems.push(`頁面寫 ${missingNote} 間沒有標在地圖上，資料有 ${missingRows.length} 間沒有位置`);
  const expected = listIds.length - missingNote;
  if (pinTotal !== expected) problems.push(`地圖標了 ${pinTotal} 間，應該是 ${expected} 間（列表 ${listIds.length} 間扣掉沒標位置的 ${missingNote} 間）`);

  const notes = [`列表 ${listIds.length} 間，地圖標 ${pinTotal} 間`];
  if (userMissing > 0) notes.push(`使用者自己建立的刊登有 ${userMissing} 間沒標位置（不判失敗）`);
  if (unmatched.length > 0) notes.push(`${unmatched.length} 間在資料裡對不上，當成使用者自己建立的`);
  return { problems, detail: notes.join('；') };
}

/**
 * 一項驗收：列表、漏標說明與地圖標示的間數互相對得上，而且示範組織的公開刊登沒有漏標。
 * page 已經是沒登入的 context，api.listings() 回 /api/rent/listings 的 data。
 */
export async function mapCoverageFlow({ page, api }) {
  const response = await page.goto('/rent/search');
  if (!response || !response.ok()) throw new Error(`/rent/search 回應 ${response?.status() ?? '無'}`);
  const zoom = page.getByRole('button', { name: '放大地圖' });
  if ((await zoom.count()) === 0) await zoom.waitFor({ timeout: 20_000 }).catch(() => { throw new Error(NO_MAP); });
  await page.getByText('地圖載入中').waitFor({ state: 'detached', timeout: 30_000 });
  // 標籤在地圖建好後才畫出來
  await page.waitForTimeout(500);

  const hrefs = await Promise.all((await page.locator(CARD_LINKS).all()).map((a) => a.getAttribute('href')));
  const listIds = hrefs.map(listingIdOf).filter((id) => id !== null);
  const missingNote = parseMissingNote(await page.locator(LIST).innerText());
  const pinTotal = pinTotalOf(await page.locator(PINS).evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))));
  const result = judgeMapCoverage({ listIds, listings: await api.listings(), missingNote, pinTotal });
  if (result.problems.length > 0) throw new Error(`${result.problems.join('；')}。${result.detail}`);
  return { detail: result.detail };
}

/** 電腦 1440 寬、手機是 iPhone 13 的尺寸。 */
export const MOBILE_CONTEXT = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
};
export const SHOTS = [
  { label: '電腦', file: 'rent-search-desktop.png', viewport: { width: 1440, height: 900 } },
  { label: '手機', file: 'rent-search-mobile.png', viewport: MOBILE_CONTEXT.viewport, context: MOBILE_CONTEXT },
];

/**
 * 電腦與手機各截一張找租屋頁，等地圖與圖磚載入完再截。地圖沒載入完成時照樣截（留下現場），全部截完才丟例外。
 * openPage(shot) 回 { page, close }：沒登入的新 context。
 */
export async function shootSearchPages({ dir, openPage }) {
  const notReady = [];
  for (const shot of SHOTS) {
    const { page, close } = await openPage(shot);
    try {
      await page.goto('/rent/search');
      let ready = true;
      try {
        if ((await page.getByRole('button', { name: '放大地圖' }).count()) === 0) throw new Error(NO_MAP);
        await page.getByText('地圖載入中').waitFor({ state: 'detached', timeout: 30_000 });
      } catch {
        ready = false;
      }
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(1_000);
      await page.screenshot({ path: join(dir, shot.file) });
      if (!ready) notReady.push(shot.label);
    } finally {
      await close();
    }
  }
  if (notReady.length > 0) throw new Error(`地圖沒有載入完成：${notReady.join('、')}（截圖仍已留下）`);
  return SHOTS.map((s) => s.file);
}
