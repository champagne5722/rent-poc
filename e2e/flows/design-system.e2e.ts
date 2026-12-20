import { expect, test } from '@playwright/test';
import { designSystemViolations, type DesignSystemExpectation } from '../helpers/design-system';
import { muteDevServerReload } from '../baseline/session';

// 設計系統 v2 的渲染後量測（設計系統草案第七節）。對已經改用頁面範本的頁面，量頁首列、列、按鈕、外框與字級，違規數必須是 0。
// 沒有基準檔：這些是數值的規則，不是「不比現在差」，所以一律是 0。
// 新頁面改用範本後加進下面的清單；全部頁面都改完時，清單改成從路由表推出來，沒登記的路由讓測試失敗。
// 執行：npm run e2e -- e2e/flows/design-system.e2e.ts（CI 的 usability 工作會跑）。

const TARGETS: { name: string; path: string; expectation: DesignSystemExpectation }[] = [
  // 示範資料：三個區段都有列
  { name: '資產總覽（示範資料）', path: '/owner?account=lin%40example.com', expectation: { minRows: 5 } },
  // 資料庫：測試帳號沒有資產，量的是空狀態
  { name: '資產總覽（沒有資產）', path: '/owner', expectation: { minRows: 0 } },
];

for (const target of TARGETS) {
  test(`設計系統量測：${target.name}`, async ({ page }) => {
    await muteDevServerReload(page.context());
    await page.goto(target.path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const violations = await designSystemViolations(page, target.expectation);
    expect(violations, `${target.name} 不符合設計系統的數值：\n${violations.join('\n')}`).toEqual([]);
  });
}
