// 部署後驗收：找租屋頁的公開租屋都標在地圖上（#1303，依據 #818、規格 #819）。
// 只讀前台公開頁與公開的 /api/rent/listings，不登入、不寫入。不存截圖、不上傳成品（#1020、#1147）。
// 畫面與 API 的操作由呼叫端以 page、api 傳進來，這個檔不連線，所以判定規則與流程都能用假頁面測試。

/**
 * 示範種子的刊登說明都以這句開頭（src/lib/demo-seed/mock-data/seed/listings.ts 的 description）。
 * 驗收用它分辨示範組織的刊登與使用者自己建立的刊登；測試對照種子的原始檔，種子改字時先失敗。
 */
export const DEMO_DESCRIPTION = '示範資料，不是真實租屋。';

const LIST = 'section[aria-label="租屋列表"]';
const CARD_LINKS = `${LIST} a[href^="/rent/listings/"]`;
const PINS = '.maplibregl-canvas-container > button';
/** 標籤要畫出來才數得到：每 250 毫秒數一次，最多 40 次（10 秒）。 */
const PIN_WAIT_MS = 250;
const PIN_WAIT_TRIES = 40;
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
  const hrefs = await Promise.all((await page.locator(CARD_LINKS).all()).map((a) => a.getAttribute('href')));
  const listIds = hrefs.map(listingIdOf).filter((id) => id !== null);
  const missingNote = parseMissingNote(await page.locator(LIST).innerText());
  // 標籤在地圖建好後才畫出來，畫得慢時不能誤判：等到數量符合，最多等 PIN_WAIT_TRIES 次
  const expected = listIds.length - missingNote;
  let pinTotal = 0;
  for (let i = 0; i < PIN_WAIT_TRIES; i++) {
    pinTotal = pinTotalOf(await page.locator(PINS).evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))));
    if (pinTotal === expected) break;
    await page.waitForTimeout(PIN_WAIT_MS);
  }
  const result = judgeMapCoverage({ listIds, listings: await api.listings(), missingNote, pinTotal });
  if (result.problems.length > 0) throw new Error(`${result.problems.join('；')}。${result.detail}（標籤等了 ${(PIN_WAIT_MS * PIN_WAIT_TRIES) / 1000} 秒，最後數到 ${pinTotal} 間）`);
  return { detail: result.detail };
}
