import { expect, test } from '@playwright/test';

// 列表版型的渲染後量測（#1130，#1128 的 G8、G9、G14、G16）。審核台列表是第一個用列表版型的路由（登記表 src/lib/ui-structure/route-registry.mjs）。
// 期望值來自主題檔 src/components/reui/theme-linear.css：頁首 44px、列高 44px。
// 這支測試由 CI 的 usability 工作跑；開發機不跑（#1006）。登入與種子資料沿用 usability.e2e.ts 的做法。
// 路由清單從登記表讀：以後每個遷移成列表版型的路由加進來，不用改這支測試。

import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';

const listRoutes = ROUTE_REGISTRY.filter((e) => e.status === 'migrated' && e.template === 'list' && !e.route.includes('['));

for (const entry of listRoutes) {
  test.describe(`列表版型 ${entry.route}`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

    test('結構與尺寸（G8、G9、G14）', async ({ page }) => {
      await page.goto(entry.route);
      const root = page.locator('[data-template="list"]');
      await expect(root).toHaveCount(1);
      // G8：列表沒有右欄；篩選列以外沒有可填元素
      await expect(page.locator('[data-slot="page-aside"]')).toHaveCount(0);
      const stray = await root.locator('input, select, textarea, [contenteditable], [role=combobox], [role=textbox]').evaluateAll((els) => els.filter((el) => !el.closest('[data-slot="filter-bar"]')).length);
      expect(stray).toBe(0);
      // G9：頁首與列高對照主題檔（theme-linear.css）
      const header = await page.locator('[data-slot="page-header"]').boundingBox();
      expect(header?.height).toBe(44);
      const firstRow = page.locator('[data-slot="item"]').first();
      if ((await firstRow.count()) > 0) expect((await firstRow.boundingBox())?.height).toBe(44);
      // G14：主要動作至多一個，而且在頁首內
      const primaries = page.locator('[data-slot="button"][data-variant="default"]');
      expect(await primaries.count()).toBeLessThanOrEqual(1);
      expect(await primaries.evaluateAll((els) => els.filter((el) => !el.closest('[data-slot="page-header"]')).length)).toBe(0);
    });

    test('點一列直接進詳情，沒有開出對話框（G16）', async ({ page }) => {
      await page.goto(entry.route);
      const firstRow = page.locator('[data-template="list"] [data-slot="item"]').first();
      test.skip((await firstRow.count()) === 0, '這個環境沒有資料');
      const from = page.url();
      await firstRow.click();
      await page.waitForURL((url) => url.toString() !== from);
      await expect(page.locator('[role=dialog]')).toHaveCount(0);
    });

    // 截圖：有資料與空狀態各一張。空狀態用檢視分頁切到沒有列的那一頁，不改資料庫。
    // 該環境沒有任何有列的分頁（或沒有空的分頁）時，對應那張跳過，不當成失敗。
    test('截圖：有資料與空狀態', async ({ page }) => {
      await page.goto(entry.route);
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
      expect(found.data || found.empty).toBe(true);
    });
  });
}
