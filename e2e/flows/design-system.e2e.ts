import { expect, test } from '@playwright/test';
import { designSystemViolations, type DesignSystemExpectation } from '../helpers/design-system';
import { muteDevServerReload } from '../baseline/session';

// 設計系統 v2 的渲染後量測（設計系統草案第七節）。對已經改用頁面範本的頁面，量頁首列、列、按鈕、外框與字級，違規數必須是 0。
// 沒有基準檔：這些是數值的規則，不是「不比現在差」，所以一律是 0。
// 新頁面改用範本後加進下面的清單；全部頁面都改完時，清單改成從路由表推出來，沒登記的路由讓測試失敗。
// 執行：npm run e2e -- e2e/flows/design-system.e2e.ts（CI 的 usability 工作會跑）。

const TARGETS: { name: string; path: string; expectation: DesignSystemExpectation; screenshot: string }[] = [
  // 示範資料（林小姐）：要處理 3 列、簽署中 1 列、不動產 3 列、動產 1 列；沒有 90 天內到期的合約，那一段不出現
  {
    name: '資產總覽（示範資料）',
    path: '/owner?account=lin%40example.com',
    expectation: { minRows: 8, sections: ['要處理', '簽署中', '不動產', '動產'] },
    screenshot: '9-資產總覽-內容第二版-實際畫面.png',
  },
  // 示範資料（陳家）：五段都有列
  {
    name: '資產總覽（示範資料，五段都有）',
    path: '/owner?account=chen.ming%40example.com',
    expectation: { minRows: 7, sections: ['要處理', '簽署中', '90 天內到期的租賃合約', '不動產', '動產'] },
    screenshot: '9b-資產總覽-內容第二版-五段都有.png',
  },
  // 資料庫：測試帳號沒有資產，量的是空狀態
  { name: '資產總覽（沒有資產）', path: '/owner', expectation: { minRows: 0, sections: [] }, screenshot: '10-資產總覽-內容第二版-沒有資產.png' },
];

// 設了 DS_SCREENSHOT_DIR 時，另外用 2 倍的解析度把每個畫面存成圖（給使用者看的截圖）；平常與 CI 不存。
const SCREENSHOT_DIR = process.env.DS_SCREENSHOT_DIR;

for (const target of TARGETS) {
  test(`設計系統量測：${target.name}`, async ({ page, browser }, testInfo) => {
    await muteDevServerReload(page.context());
    await page.goto(target.path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const violations = await designSystemViolations(page, target.expectation);
    expect(violations, `${target.name} 不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);

    if (SCREENSHOT_DIR) {
      const { baseURL, viewport, timezoneId, locale, colorScheme, storageState } = testInfo.project.use;
      const context = await browser.newContext({ baseURL, viewport, timezoneId, locale, colorScheme, storageState, deviceScaleFactor: 2 });
      const shot = await context.newPage();
      await shot.goto(target.path);
      await expect(shot.getByRole('heading', { level: 1 })).toBeVisible();
      await shot.evaluate(() => document.fonts.ready);
      await shot.screenshot({ path: `${SCREENSHOT_DIR}/${target.screenshot}` });
      await context.close();
    }
  });
}
