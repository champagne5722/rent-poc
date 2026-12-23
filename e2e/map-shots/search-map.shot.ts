import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { devices, expect, test, type Browser, type BrowserContextOptions } from '@playwright/test';
import { LISTINGS } from '../../src/lib/demo-seed/mock-data/listings';
import { CAPTION, isTileUrl, pendingProblem, pinProblem, pinTotal, tileProblem } from '../../scripts/ci/map-shots-core.mjs';

// 前台「用地圖找租屋」的電腦版與手機版截圖（#1324，規格 #819、決定 #818）。
// 只開沒有登入的公開頁 /rent/search，不填信箱、不讀驗證碼、不用任何密碼。資料是 run-e2e.sh map-shots 灌進資料庫的示範種子。
// 不在 npm run e2e 裡（playwright.config.ts 的 map-shots 專案）。啟動方式見 .github/workflows/map-shots.yml。
//
// 截圖前三道檢查，任何一道不過就讓測試失敗，而且不寫截圖檔（上傳步驟因此失敗），不留下沒有底圖或漏標的圖當成果：
// 1. 地圖自己的狀態：「地圖載入中」消失，也沒有「地圖暫時無法顯示」（src/components/front/map/ListingMap.tsx 自己會判斷底圖是不是空的）。
// 2. 圖磚：瀏覽器至少收到一張底圖圖磚，而且沒有任何圖磚失敗（scripts/ci/map-shots-core.mjs 的 tileProblem）。
// 3. 標記：公開刊登的間數都標在地圖上，漏標就失敗（pinProblem）。
// 註明「測試環境，示範資料」加在截圖上方的色帶，不改產品畫面。

const OUT = process.env.MAP_SHOTS_OUT ?? 'map-shots-out';
const BAND = 56;
/** 示範種子的公開刊登，而且有大概位置的間數（沒有位置的不上地圖，ADR-0109）。 */
const EXPECTED = LISTINGS.filter((l) => l.status === 'public' && l.approxLocation !== null).length;
const FAILED_TEXT = '地圖暫時無法顯示。列表的租屋都能照常詢問。';

// defaultBrowserType 只給專案設定用（webkit），建立 context 時不能帶
const iphone = Object.fromEntries(Object.entries(devices['iPhone 14']).filter(([key]) => key !== 'defaultBrowserType')) as BrowserContextOptions;

// 兩個 context 都是不登入的公開頁，明寫空的 storageState（#1132 的守門測試要求）。map-shots 專案本來就沒有登入狀態，截圖內容不變
const EMPTY_STORAGE = { cookies: [], origins: [] };
const common: BrowserContextOptions = { locale: 'zh-TW', timezoneId: 'Asia/Taipei', colorScheme: 'light' };
const VARIANTS = [
  { name: '電腦版 1440 寬', file: 'search-map-desktop-1440.png', options: { ...common, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } satisfies BrowserContextOptions },
  // iPhone 14 的螢幕是 390x844。devices 給的 664 是瀏覽器內容區，這裡取整個螢幕，頁面才是手機版的完整版面
  { name: '手機版 iPhone 14', file: 'search-map-mobile-iphone14.png', options: { ...common, ...iphone, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } satisfies BrowserContextOptions },
];

/** 在截圖上方加一條註明的色帶。用另一個頁面合成，產品的頁面一個字都沒改。 */
async function addCaption(browser: Browser, png: Buffer, width: number, height: number, scale: number): Promise<Buffer> {
  const context = await browser.newContext({ ...common, storageState: EMPTY_STORAGE, viewport: { width, height: height + BAND }, deviceScaleFactor: scale });
  try {
    const page = await context.newPage();
    const size = width < 600 ? 18 : 24;
    await page.setContent(
      `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff">` +
        `<div style="box-sizing:border-box;height:${BAND}px;display:flex;align-items:center;justify-content:center;background:#92400e;color:#fff;font:600 ${size}px/1 sans-serif">${CAPTION}</div>` +
        `<img alt="" style="display:block;width:${width}px;height:${height}px" src="data:image/png;base64,${png.toString('base64')}"></body>`,
    );
    await page.evaluate(() => document.images[0].decode());
    return await page.screenshot();
  } finally {
    await context.close();
  }
}

test.describe.configure({ mode: 'serial' });

for (const variant of VARIANTS) {
  test(`找租屋頁的地圖截圖：${variant.name}`, async ({ browser }) => {
    test.setTimeout(300_000);
    // 票 #1324 寫明公開刊登 5 筆。種子改了筆數或拿掉座標時在這裡失敗，不讓預期值悄悄變小
    expect(EXPECTED, '示範種子的公開刊登（有大概位置）必須是 5 筆').toBe(5);
    mkdirSync(OUT, { recursive: true });
    const target = path.join(OUT, variant.file);
    rmSync(target, { force: true });

    const context = await browser.newContext({ ...variant.options, storageState: EMPTY_STORAGE, baseURL: process.env.BASE_URL ?? 'http://localhost:3410' });
    try {
      const page = await context.newPage();
      // status：HTTP 狀態；連線失敗是 null；發出後還沒有結果是 undefined（scripts/ci/map-shots-core.mjs）
      const requests: Array<{ url: string; status: number | null | undefined }> = [];
      const byRequest = new Map<unknown, (typeof requests)[number]>();
      page.on('request', (r) => {
        const entry = { url: r.url(), status: undefined as number | null | undefined };
        byRequest.set(r, entry);
        requests.push(entry);
      });
      page.on('response', (r) => {
        const entry = byRequest.get(r.request());
        if (entry) entry.status = r.status();
      });
      page.on('requestfailed', (r) => {
        const entry = byRequest.get(r);
        if (entry) entry.status = null;
      });

      await page.goto('/rent/search', { waitUntil: 'load' });
      await expect(page.getByRole('region', { name: '租屋地圖' })).toBeVisible();

      // 1. 地圖自己的狀態。載入逾時（15 秒）時它會換成失敗的畫面
      await expect(page.getByText('地圖載入中')).toBeHidden({ timeout: 60_000 });
      const failed = await page.getByText(FAILED_TEXT).isVisible();
      const tileNote = tileProblem(requests);
      if (failed) throw new Error(`地圖顯示「${FAILED_TEXT}」，不拍底圖是空的截圖。圖磚：${tileNote ?? '都載到了'}`);

      // 3. 標記。標籤要等地圖建立後才出現，所以輪詢到齊為止
      const pins = page.locator('.maplibregl-canvas-container button');
      const labels = async () => {
        const found: Array<string | null> = [];
        for (const pin of await pins.all()) if (await pin.isVisible()) found.push(await pin.getAttribute('aria-label'));
        return found;
      };
      await expect.poll(async () => pinProblem(EXPECTED, await labels()) ?? 'ok', { timeout: 30_000, message: `公開刊登 ${EXPECTED} 間必須都標在地圖上` }).toBe('ok');

      // 截圖前還有圖磚沒回應就等到有結果；等 30 秒仍沒有就失敗，寫出幾張沒回應
      await expect.poll(() => pendingProblem(requests) ?? 'ok', { timeout: 30_000, message: '截圖前圖磚必須都有結果' }).toBe('ok');
      // 等字型與最後幾張圖磚畫完。networkidle 等不到時不算失敗，由圖磚檢查把關
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(2_000);

      // 2. 圖磚。收尾時才判斷，這樣畫完之前才失敗的圖磚也算進去
      const problem = tileProblem(requests);
      if (problem) throw new Error(`底圖沒有載好：${problem}`);
      const pinned = pinTotal(await labels());
      expect(pinned, `標在地圖上的租屋 ${pinned} 間`).toBeGreaterThanOrEqual(EXPECTED);

      const view = page.viewportSize();
      if (!view) throw new Error('讀不到視窗大小');
      const shot = await page.screenshot();
      writeFileSync(target, await addCaption(browser, shot, view.width, view.height, variant.options.deviceScaleFactor ?? 1));

      const tiles = requests.filter((r) => r.status != null && r.status < 400 && isTileUrl(r.url)).length;
      writeFileSync(path.join(OUT, `${variant.file}.txt`), `${variant.name}\n標在地圖上：${pinned} 間（預期至少 ${EXPECTED}）\n載到的圖磚：${tiles} 張\n註明：${CAPTION}\n`);
    } finally {
      await context.close();
    }
  });
}
