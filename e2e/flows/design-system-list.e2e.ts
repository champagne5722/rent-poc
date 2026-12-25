import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { seedProperty, uniqueSuffix, verifyPropertyViaApi } from '../helpers/api';

// 列表版型的渲染後量測（#1130，#1128 的 G8、G9、G14、G16）。審核台列表是第一個用列表版型的路由（登記表 src/lib/ui-structure/route-registry.mjs）。
// 期望值來自主題檔 src/components/reui/theme-linear.css：頁首 44px、列高 44px。
// 這支測試由 CI 的 usability 工作跑；開發機不跑（#1006）。
// 審核台只有平台營運者能開（屋主會看到「只有平台營運者身分能開啟」），所以用營運者登入，沿用 e2e/helpers/api.ts 的做法：
// 營運者的 email 取自 BASELINE_OPERATOR_EMAIL，PLATFORM_OPERATOR_EMAILS 由 scripts/e2e/run-e2e.sh 設定。
// 測試開始前用屋主登記一個物件、同意個資告知並送出謄本（verifyPropertyViaApi 的 submitOnly），讓審核台至少有一筆待核對。
// 路由清單從登記表讀：以後每個遷移成列表版型的路由加進來，不用改這支測試。

import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const OWNER_STATE = 'e2e-results/.auth/state.json';

/** 一列：一列一筆的清單（item），或資料表的資料列（#1222）。 */
const ROW = '[data-template="list"] :is([data-slot="item"], tbody [data-slot="table-row"])';

/** 應用組合的列表打開是官方外觀（#1633），這支量的是舊的列表版型，所以明寫舊版主題。 */
const hrefOf = (route: string): string => (route === '/settings/design-system/compositions/list' ? `${route}?theme=linear` : route);

const listRoutes = ROUTE_REGISTRY.filter((e) => e.status === 'migrated' && e.template === 'list' && !e.route.includes('['));

for (const entry of listRoutes) {
  test.describe(`列表版型 ${entry.route}`, () => {
    test.describe.configure({ mode: 'serial' });
    test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

    let owner: BrowserContext;
    let operator: BrowserContext;
    let page: Page;

    test.beforeAll(async ({ browser }) => {
      test.setTimeout(180_000);
      owner = await newUserContext(browser, { storageState: OWNER_STATE, deviceScaleFactor: 2 });
      const ownerPage = await owner.newPage();
      // 地址不用 seedProperty 的預設值：usability.e2e.ts 的種子用預設地址，同址會讓它的 getByRole 比對到 2 個元素
      const property = await seedProperty(ownerPage, `版型量測物件 ${uniqueSuffix()}`, '台北市信義區松仁路 1 號 5 樓');
      await verifyPropertyViaApi(ownerPage, browser, property, { submitOnly: true });
      operator = await newUserContext(browser, { deviceScaleFactor: 2 });
      page = await operator.newPage();
      await signIn(page, OPERATOR_EMAIL);
    });

    test.afterAll(async () => {
      await owner?.close();
      await operator?.close();
    });

    test('結構與尺寸（G8、G9、G14）', async () => {
      await page.goto(hrefOf(entry.route));
      const root = page.locator('[data-template="list"]');
      await expect(root).toHaveCount(1);
      // G8：列表沒有右欄；篩選列以外沒有可填元素
      await expect(page.locator('[data-slot="page-aside"]')).toHaveCount(0);
      const stray = await root.locator('input, select, textarea, [contenteditable], [role=combobox], [role=textbox]').evaluateAll((els) => els.filter((el) => !el.closest('[data-slot="filter-bar"]')).length);
      expect(stray).toBe(0);
      // G9：頁首與列高對照主題檔（theme-linear.css）。測試開始前已留下待核對的一筆，所以一定有列
      const header = await page.locator('[data-slot="page-header"]').boundingBox();
      expect(header?.height).toBe(44);
      const firstRow = page.locator(ROW).first();
      await expect(firstRow).toBeVisible();
      // 資料表的列高含合併邊框的半條線，容許 1px
      expect(Math.abs((await firstRow.boundingBox())!.height - 44)).toBeLessThanOrEqual(1);
      // G9：頁首有文字的按鈕高 28px，與單欄、資訊頁同一個值（只有圖示的按鈕另有尺寸）
      const headerButtons = await page
        .locator('[data-slot="page-header"] [data-slot="button"]')
        .evaluateAll((els) => els.filter((el) => !el.getAttribute('data-size')?.startsWith('icon') && el.getBoundingClientRect().height > 1).map((el) => [el.textContent, el.getBoundingClientRect().height]));
      expect(headerButtons.filter(([, height]) => Math.abs(Number(height) - 28) > 0.5)).toEqual([]);
      // G14：主要動作至多一個，而且在頁首內
      const primaries = page.locator('[data-slot="button"][data-variant="default"]');
      expect(await primaries.count()).toBeLessThanOrEqual(1);
      expect(await primaries.evaluateAll((els) => els.filter((el) => !el.closest('[data-slot="page-header"]')).length)).toBe(0);
    });

    test('點一列直接進詳情，沒有開出對話框（G16）', async () => {
      await page.goto(hrefOf(entry.route));
      const firstRow = page.locator(ROW).first();
      await expect(firstRow).toBeVisible();
      const from = page.url();
      await firstRow.click();
      await page.waitForURL((url) => url.toString() !== from);
      await expect(page.locator('[role=dialog]')).toHaveCount(0);
    });

    // 截圖：有資料與空狀態各一張。有資料必拍，沒有就失敗。空狀態用沒有列的檢視分頁拍，不改資料庫；
    // 找不到沒有列的分頁時略過那一張，並在測試註記寫原因。
    test('截圖：有資料與空狀態', async () => {
      await page.goto(hrefOf(entry.route));
      const shot = (kind: 'data' | 'empty') =>
        page.screenshot({ path: `e2e/screenshots/design-system-list-${entry.route.replace(/\W+/g, '-')}-${kind}.png`, fullPage: false });
      const tabs = page.locator('[data-template="list"] [role="tab"]');
      const tabCount = await tabs.count();
      const found: Record<'data' | 'empty', boolean> = { data: false, empty: false };
      for (let i = 0; i < Math.max(tabCount, 1); i++) {
        if (tabCount > 0) await tabs.nth(i).click();
        const kind = (await page.locator('[data-template="list"] [data-slot="empty"]').count()) > 0 ? 'empty' : 'data';
        if (found[kind]) continue;
        found[kind] = true;
        await shot(kind);
      }
      expect(found.data, '測試開始前已留下待核對的一筆，但沒有任何分頁有列').toBe(true);
      if (!found.empty) test.info().annotations.push({ type: '略過空狀態截圖', description: '這個路由所有檢視分頁都有資料，沒有可拍的空狀態' });
    });
  });
}
