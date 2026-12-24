import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { devices, expect, type Browser, type BrowserContextOptions, type Locator, type Page } from '@playwright/test';
import { CAPTION, imageProblem, pendingProblem, tileProblem } from '../../scripts/ci/map-shots-core.mjs';

// 截圖流程共用的小工具（#1327）。search-map.shot.ts 是 #1324 的原檔，維持原樣；照片的截圖（listing-photos.shot.ts）用這裡的。
// 註明「測試環境，示範資料」加在截圖上方的色帶，不改產品畫面。

export const OUT = process.env.MAP_SHOTS_OUT ?? 'map-shots-out';
export const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3410';
const BAND = 56;

// defaultBrowserType 只給專案設定用（webkit），建立 context 時不能帶
const iphone = Object.fromEntries(Object.entries(devices['iPhone 14']).filter(([key]) => key !== 'defaultBrowserType')) as BrowserContextOptions;

/** 不登入的公開頁明寫空的登入狀態（#1132 的守門測試要求）。 */
export const EMPTY_STORAGE = { cookies: [], origins: [] };
export const common: BrowserContextOptions = { locale: 'zh-TW', timezoneId: 'Asia/Taipei', colorScheme: 'light' };

export interface Variant {
  name: string;
  key: 'desktop-1440' | 'mobile-iphone14';
  mobile: boolean;
  options: BrowserContextOptions;
}
export const DESKTOP: Variant = { name: '電腦版 1440 寬', key: 'desktop-1440', mobile: false, options: { ...common, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } };
// iPhone 14 的螢幕是 390x844。devices 給的 664 是瀏覽器內容區，這裡取整個螢幕，頁面才是手機版的完整版面
export const MOBILE: Variant = { name: '手機版 iPhone 14', key: 'mobile-iphone14', mobile: true, options: { ...common, ...iphone, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 } };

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

/** 截目前的視窗，加上色帶後存成 OUT/<file>。同名的舊檔先刪，檢查沒過就不會有圖。 */
export async function saveShot(browser: Browser, page: Page, file: string, scale: number): Promise<string> {
  mkdirSync(OUT, { recursive: true });
  const target = path.join(OUT, file);
  rmSync(target, { force: true });
  const view = page.viewportSize();
  if (!view) throw new Error('讀不到視窗大小');
  // fonts.ready 自己沒有逾時；字型載不到會卡到整個測試逾時，所以限時 10 秒並寫出原因。
  // 依據：CSS Font Loading 規格的 FontFaceSet.status 在沒有字型載入中時是 'loaded'，頁面沒有網路字型也一樣
  await expect
    .poll(() => page.evaluate(() => document.fonts.status), { timeout: 10_000, message: '字型沒載入：10 秒內 document.fonts.status 沒有變成 loaded，不拍字型缺漏的截圖' })
    .toBe('loaded');
  writeFileSync(target, await addCaption(browser, await page.screenshot(), view.width, view.height, scale));
  return target;
}

export function writeNote(file: string, lines: string[]): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, file), `${lines.join('\n')}\n註明：${CAPTION}\n`);
}

// ---- 請求與圖磚（做法同 search-map.shot.ts） ---------------------------------------

export type Requests = Array<{ url: string; status: number | null | undefined }>;

/** 記下頁面發出的每個請求。status：HTTP 狀態；連線失敗是 null；還沒有結果是 undefined。 */
export function trackRequests(page: Page): Requests {
  const requests: Requests = [];
  const byRequest = new Map<unknown, Requests[number]>();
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
  return requests;
}

const MAP_FAILED_TEXT = '地圖暫時無法顯示。列表的租屋都能照常詢問。';

/** 桌機的找租屋頁有地圖：載入完成、沒有失敗的畫面、圖磚都有結果而且沒有失敗，才拍。 */
export async function expectMapReady(page: Page, requests: Requests): Promise<void> {
  await expect(page.getByRole('region', { name: '租屋地圖' })).toBeVisible();
  await expect(page.getByText('地圖載入中')).toBeHidden({ timeout: 60_000 });
  if (await page.getByText(MAP_FAILED_TEXT).isVisible()) throw new Error(`地圖顯示「${MAP_FAILED_TEXT}」，不拍底圖是空的截圖`);
  await expect.poll(() => pendingProblem(requests) ?? 'ok', { timeout: 30_000, message: '截圖前圖磚必須都有結果' }).toBe('ok');
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  const problem = tileProblem(requests);
  if (problem) throw new Error(`底圖沒有載好：${problem}`);
}

// ---- 照片 -------------------------------------------------------------------------

/** 兩種畫面的路徑去掉網址的來源，訊息與紀錄只留路徑。 */
const pathOf = (src: string) => src.replace(/^https?:\/\/[^/]+/, '');

interface ImageFact {
  src: string;
  visible: boolean;
  complete: boolean;
  naturalWidth: number;
  decoded: boolean;
}

/**
 * 範圍內每一張照片都捲進畫面、等它載完並解碼，再回報事實給 imageProblem。
 * 看不見的（桌機收起來的、關著的放大視窗裡的）不等，因為瀏覽器不會載它們。
 */
export async function settleImages(scope: Locator, minimum: number, label: string): Promise<string[]> {
  const imgs = scope.locator('img');
  const total = await imgs.count();
  for (let i = 0; i < total; i += 1) {
    const img = imgs.nth(i);
    if (await img.isVisible()) await img.scrollIntoViewIfNeeded();
  }
  let facts: ImageFact[] = [];
  await expect
    .poll(
      async () => {
        facts = await imgs.evaluateAll((els) =>
          Promise.all(
            (els as HTMLImageElement[]).map(async (el) => {
              const box = el.getBoundingClientRect();
              const visible = box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('dialog:not([open])');
              const done = el.complete && el.naturalWidth > 0;
              // decode() 在圖片載不到時會失敗；還在載時等不到，所以限時
              const decoded = visible && done ? await Promise.race([el.decode().then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 10_000))]) : false;
              return { src: el.getAttribute('src') ?? '', visible, complete: el.complete, naturalWidth: el.naturalWidth, decoded };
            }),
          ),
        );
        return imageProblem(facts, minimum) ?? 'ok';
      },
      { timeout: 60_000, message: `${label}：照片必須都載到內容` },
    )
    .toBe('ok');
  return facts.filter((f) => f.visible).map((f) => pathOf(f.src));
}

/** 把所有捲動過的地方捲回最上面與最左邊，截圖才是頁面剛打開的樣子。 */
export async function resetScroll(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    for (const el of document.querySelectorAll<HTMLElement>('*')) if (el.scrollTop > 0 || el.scrollLeft > 0) el.scrollTo({ left: 0, top: 0, behavior: 'instant' });
  });
}
