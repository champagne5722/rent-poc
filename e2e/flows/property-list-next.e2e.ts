import { expect, test, type Page } from '@playwright/test';
import { seedVerifiedProperty, uniqueSuffix } from '../helpers/api';

// 物件列表新版（#778，shadcn/ui 加 ReUI 的試做頁，網址 /properties?ui=next）。只驗證使用者看得到的行為：
// 物件一列一個，點一列開右側詳情面板而列表保持可見；篩選是標籤；顯示面板能切分組。
// 舊版 /properties 不受影響，由 property-detail.e2e.ts 照舊驗證。
// 環境變數 PROPERTY_NEXT_SHOTS 有值時，另存畫面到那個資料夾，給使用者確認效果用，不當基準比對。

const shots = process.env.PROPERTY_NEXT_SHOTS;

/** 存一張畫面給使用者看。彈出層有淡入動畫，先等它播完。 */
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${shots}/${name}.png` });
}

test('新版物件列表：列表、側邊詳情、篩選標籤與顯示面板', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const suffix = uniqueSuffix();
  const first = `E2E 新版列表 A ${suffix}`;
  const second = `E2E 新版列表 B ${suffix}`;
  await seedVerifiedProperty(page, browser, first);
  await seedVerifiedProperty(page, browser, second, '台北市信義區松仁路 58 號 10 樓');
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.goto('/properties?ui=next');
  await expect(page.getByRole('heading', { name: '物件', level: 1 })).toBeVisible();
  const rowA = page.locator('[data-property-row]').filter({ hasText: first });
  await expect(rowA).toBeVisible();
  await expect(page.locator('[data-property-row]').filter({ hasText: second })).toBeVisible();
  await shot(page, '1-list');

  // 側邊詳情：列表仍在，面板有完整頁連結與建立案件
  await rowA.click();
  const peek = page.getByRole('dialog');
  await expect(peek.getByRole('heading', { name: first })).toBeVisible();
  await expect(peek.getByRole('link', { name: '開啟完整頁' })).toBeVisible();
  await expect(peek.getByRole('button', { name: /建立案件/ }).first()).toBeVisible();
  await expect(page.locator('[data-property-row]').filter({ hasText: second })).toBeVisible();
  await shot(page, '2-peek');

  // 點另一列直接換內容
  // 面板蓋住列的右半邊，點列的左側（名稱）
  await page.locator('[data-property-row]').filter({ hasText: second }).click({ position: { x: 60, y: 20 } });
  await expect(peek.getByRole('heading', { name: second })).toBeVisible();
  await peek.getByRole('button', { name: '關閉' }).click();
  await expect(peek).toHaveCount(0);

  // 顯示面板：改成不分組，分組標題消失
  await page.getByRole('button', { name: '顯示' }).click();
  await shot(page, '3-display');
  await page.getByRole('combobox', { name: '分組' }).click();
  await page.getByRole('option', { name: '不分組' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^已成立\s*\d+$/ })).toHaveCount(0);

  // 篩選標籤：用關鍵字只留下一個物件
  await page.getByRole('button', { name: '新增篩選條件' }).click();
  await page.getByRole('option', { name: '名稱、地址、建號、顯示編碼' }).click();
  await page.getByRole('button', { name: '輸入文字…' }).click();
  await page.keyboard.type(`B ${suffix}`);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-property-row]').filter({ hasText: second })).toBeVisible();
  await expect(rowA).toHaveCount(0);
  await shot(page, '4-filtered');
});
