import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { FIXED_ENVIRONMENT, muteDevServerReload, signIn } from '../baseline/session';
import { axeCounts } from '../helpers/usability';

// 「設定 › 設計系統 › 代號」的渲染後量測與截圖（#1132，#1128 的 G8、G9、G14，加上 G11 的 axe）。
// 這一頁只有平台營運者看得到內容，usability.e2e.ts 用屋主登入量不到，所以 axe 在這裡跑，違規必須是 0。版型是單欄的設定變體。
// 期望值來自主題檔 src/components/reui/theme-linear.css：頁首 44px、按鈕 28px、內容欄最寬 960px、字級七級、預設品牌色 #5e6ad2。
// 這支測試由 CI 的 usability 工作跑（design-system-*.e2e.ts），開發機不跑（#1006）。
// 平台營運者走 email 驗證碼登入，和 e2e/helpers/api.ts 相同；營運者的 email 由外殼 scripts/e2e/run-e2e.sh 設進 PLATFORM_OPERATOR_EMAILS，應用程式沒有後門。
// 測試改了品牌色，結束時一定還原成預設，同一個資料庫上的其他量測才不受影響。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const ROUTE = '/settings/design-system/tokens';
const API = '/api/settings/design-system';
const SHOT = (name: string) => `e2e/screenshots/design-system-settings-${name}.png`;

const DEFAULT_BRAND = '#5e6ad2';
/** 合格的品牌色：白字 5.8:1。 */
const PASSING_BRAND = '#1f6f5c';
/** Linear 量到的顏色：白字只有 3.96:1，不合格。 */
const FAILING_BRAND = '#6d78d5';

const METRICS = { headerHeight: 44, buttonHeight: 28, contentMaxWidth: 960 } as const;
/** 字級只有七級：尺寸與字重的組合（px／weight）。 */
const TYPE_SCALE = ['24/600', '20/600', '15/600', '15/400', '13/500', '13/400', '12/500'];
const FILLABLE = 'input, select, textarea, [contenteditable], [role=combobox], [role=textbox]';

test.describe.configure({ mode: 'serial' });

let context: BrowserContext;
let operator: Page;

/** 營運者的瀏覽器：1440 寬、2 倍，時間固定，與其他截圖一致。 */
async function operatorContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ ...FIXED_ENVIRONMENT, deviceScaleFactor: 2 });
  await ctx.clock.setFixedTime(new Date('2026-11-10T10:00:00+08:00'));
  await muteDevServerReload(ctx);
  return ctx;
}

const brandOf = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand').trim().toLowerCase());
const brandInput = (page: Page) => page.getByLabel('品牌色的色碼');
const saveButton = (page: Page) => page.locator('[data-slot="page-header"]').getByRole('button', { name: '儲存' });

async function restoreDefault(): Promise<void> {
  const response = await operator.request.delete(API);
  expect(response.ok(), `還原品牌色失敗：${response.status()}`).toBe(true);
}

test.beforeAll(async ({ browser }) => {
  context = await operatorContext(browser);
  operator = await context.newPage();
  await signIn(operator, OPERATOR_EMAIL);
  // 前一次執行中途失敗時可能留著覆寫，先還原
  await restoreDefault();
});

test.afterAll(async () => {
  if (operator) await restoreDefault();
  await context?.close();
});

test('結構與尺寸（G8、G9、G14），截圖：設定頁', async () => {
  await operator.goto(ROUTE);
  const root = operator.locator('[data-template="single"]');
  await expect(root).toHaveCount(1);
  await expect(root).toHaveAttribute('data-variant', 'settings');
  await expect(operator.getByRole('heading', { level: 2 })).toHaveText(['品牌色', '顏色', '狀態色', '字級', '尺寸', '版面寬度與間距']);

  const problems = await operator.evaluate(
    ([metrics, scale, fillable]) => {
      const out: string[] = [];
      const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const root = document.querySelector('[data-template="single"]');
      if (!root) return ['找不到單欄版型'];

      // G8：單欄沒有右欄；可填元素只在設定變體的控制項裡
      if (document.querySelector('[data-slot="page-aside"]')) out.push('單欄版型出現右欄（page-aside）');
      if (root.getAttribute('data-variant') !== 'settings') out.push('有可填元素的單欄頁必須是設定變體');
      for (const el of Array.from(root.querySelectorAll(fillable))) {
        if (!el.closest('[data-slot="setting-control"]')) out.push(`可填元素不在設定列的控制項裡：${el.outerHTML.slice(0, 60)}`);
      }

      // G9：頁首 44px、內容欄最寬 960px、按鈕 28px
      const header = root.querySelector('[data-slot="page-header"]');
      if (!header || !near(header.getBoundingClientRect().height, metrics.headerHeight)) out.push(`頁首高 ${header?.getBoundingClientRect().height}px，應為 ${metrics.headerHeight}px`);
      const column = root.querySelector('[data-slot="single-section"]')?.parentElement;
      if (!column || column.getBoundingClientRect().width > metrics.contentMaxWidth + 0.5) out.push(`內容欄寬 ${column?.getBoundingClientRect().width}px，最寬 ${metrics.contentMaxWidth}px`);
      for (const el of Array.from(root.querySelectorAll('[data-slot="button"]')).filter(visible)) {
        if (!near(el.getBoundingClientRect().height, metrics.buttonHeight)) out.push(`按鈕高 ${el.getBoundingClientRect().height}px，應為 ${metrics.buttonHeight}px：「${el.textContent}」`);
      }

      // G14：主要動作至多一個，而且在頁首
      const primaries = Array.from(root.querySelectorAll('[data-slot="button"][data-variant="default"]'));
      if (primaries.length > 1) out.push(`主要按鈕有 ${primaries.length} 個，至多 1 個`);
      for (const el of primaries) if (!el.closest('[data-slot="page-header"]')) out.push(`主要按鈕不在頁首：「${el.textContent}」`);

      // G9：看得到的文字，尺寸與字重只能是七級之一
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const found = new Map<string, string>();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const sample = (node.textContent ?? '').trim();
        const el = node.parentElement;
        if (!sample || !el || el.closest('script, style, noscript, nextjs-portal')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1 || getComputedStyle(el).visibility === 'hidden') continue;
        const style = getComputedStyle(el);
        const key = `${parseFloat(style.fontSize)}/${style.fontWeight}`;
        if (!found.has(key)) found.set(key, sample.slice(0, 20));
      }
      for (const [key, sample] of found) if (!scale.includes(key)) out.push(`字級 ${key} 不在七級之內：「${sample}」`);
      return out;
    },
    [METRICS, TYPE_SCALE, FILLABLE] as const,
  );
  expect(problems).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  expect(await brandOf(operator)).toBe(DEFAULT_BRAND);
  await expect(saveButton(operator)).toBeDisabled();
  await operator.screenshot({ path: SHOT('page') });
});

test('只有平台營運者能開：其他身分看到原因，API 回 403', async ({ page }) => {
  // page 是 flows 專案預設登入的使用者（e2e/setup），不是平台營運者
  await page.goto(ROUTE);
  await expect(page.getByText('只有平台營運者身分能開啟設計系統')).toBeVisible();
  await expect(page.locator(FILLABLE)).toHaveCount(0);
  expect((await page.request.put(API, { data: { brand: PASSING_BRAND } })).status()).toBe(403);
});

test('對比不合格不能存，截圖：對比不合格', async () => {
  await operator.goto(ROUTE);
  await brandInput(operator).fill(FAILING_BRAND);
  await expect(brandInput(operator)).toHaveAttribute('aria-invalid', 'true');
  await expect(operator.locator('[data-slot="alert"]')).toContainText('對比不足，不能儲存');
  await expect(operator.locator('[data-slot="alert"]')).toContainText('品牌色上的白色文字 3.96:1，至少要 4.5:1');
  await expect(saveButton(operator)).toBeDisabled();
  expect(await axeCounts(operator)).toEqual({});
  // 繞過畫面直接呼叫 API 也存不進去
  expect((await operator.request.put(API, { data: { brand: FAILING_BRAND } })).status()).toBe(422);
  await operator.screenshot({ path: SHOT('low-contrast') });
});

test('存合格的品牌色：新版頁面一起換色，截圖：改色後', async () => {
  await operator.goto(ROUTE);
  await brandInput(operator).fill(PASSING_BRAND);
  await expect(saveButton(operator)).toBeEnabled();
  await saveButton(operator).click();
  await expect(operator.getByRole('status').filter({ hasText: '已儲存' })).toBeVisible();
  // 存好之後同一個值不能再存，還原立刻可以按（不等重新整理）
  await expect(saveButton(operator)).toBeDisabled();
  await expect(operator.getByRole('button', { name: '還原成預設' })).toBeEnabled();
  await expect.poll(() => brandOf(operator)).toBe(PASSING_BRAND);

  await operator.reload();
  expect(await brandOf(operator)).toBe(PASSING_BRAND);
  await operator.screenshot({ path: SHOT('brand-changed') });

  // 另一個新版頁面（審核台，列表版型）也換成新的品牌色
  await operator.goto('/desk');
  await expect(operator.locator('[data-template="list"]')).toHaveCount(1);
  expect(await brandOf(operator)).toBe(PASSING_BRAND);

  // 還原成預設後回到主題檔的值
  await operator.goto(ROUTE);
  await operator.getByRole('button', { name: '還原成預設' }).click();
  await expect(operator.getByRole('status').filter({ hasText: '已還原成預設' })).toBeVisible();
  await operator.reload();
  expect(await brandOf(operator)).toBe(DEFAULT_BRAND);
});
