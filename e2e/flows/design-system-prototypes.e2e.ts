import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { pageShot } from '../helpers/visual-baseline';

// 原型（#1222、ADR-0119）：假資料的頁面，給使用者點著確認。這裡把使用者會做的操作實際做一遍，並看五種狀況都不破版。
// 原型會依使用者的意見一直改，不放截圖基準；截圖給人看（e2e/screenshots/design-system-prototype-*.png）。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const CASES = '/settings/design-system/prototypes/cases';
const SITUATIONS = ['normal', 'empty', 'long', 'loading', 'error'] as const;

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  context = await newUserContext(browser, { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  await signIn(page, OPERATOR_EMAIL);
});

test.afterAll(async () => {
  await context?.close();
});

const rows = () => page.locator('tbody tr');
const footer = () => page.locator('[data-slot="list-footer"] [role="status"]');
const open = async (path = CASES) => {
  await page.goto(path);
  await expect(page.locator('[data-official] [data-slot="prototype-banner"]')).toContainText('原型，假資料');
};

test('案件列表：搜尋、篩選、清除', async () => {
  await open();
  await expect(footer()).toHaveText('共 24 筆，第 1 到 10 筆');
  const search = page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' });
  await search.fill('林志豪');
  await expect(rows()).toHaveCount(1);
  await expect(rows()).toContainText('信義路三段 120 號 5 樓');
  await search.fill('沒有這一件');
  await expect(rows()).toContainText('有 24 件被隱藏');
  await page.getByRole('button', { name: '清除篩選' }).click();
  await expect(footer()).toHaveText('共 24 筆，第 1 到 10 筆');

  await page.getByRole('group', { name: '搜尋與篩選' }).getByRole('button', { name: '狀態' }).click();
  await page.getByRole('checkbox', { name: '簽署中' }).click();
  await page.keyboard.press('Escape');
  await expect(footer()).toHaveText('共 5 筆，第 1 到 5 筆');
  for (const row of await rows().all()) await expect(row).toContainText('簽署中');
});

test('案件列表：檢視、排序、換頁、顯示欄位', async () => {
  await open();
  await page.getByRole('tab', { name: /已結束/ }).click();
  await expect(rows()).toHaveCount(5);
  await page.getByRole('tab', { name: /進行中/ }).click();
  await page.locator('[data-step="next"]').click();
  await expect(footer()).toHaveText('共 24 筆，第 11 到 20 筆');

  await page.getByRole('columnheader', { name: '步驟' }).getByRole('button').click();
  await page.getByRole('menuitem', { name: '由小到大' }).click();
  await expect(page.getByRole('columnheader', { name: '步驟' })).toHaveAttribute('aria-sort', 'ascending');
  // 被擋住的案件排在最前面，寫出等什麼
  await expect(rows().first()).toContainText(/等.+生效/);

  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveCount(0);
  await page.getByRole('button', { name: '顯示欄位' }).click();
  await page.getByRole('menuitemcheckbox', { name: '迄日' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveCount(1);
});

test('案件列表：點一列與「新增案件」到寫明尚未製作的頁，側欄留在原型', async () => {
  await open();
  const title = (await rows().first().getByRole('link').first().textContent()) ?? '';
  await rows().first().getByRole('link').first().click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByText('案件詳情尚未製作')).toBeVisible();
  await page.getByRole('link', { name: '回案件列表' }).click();
  await expect(page).toHaveURL(new RegExp(`${CASES}$`));
  await page.getByRole('link', { name: '新增案件' }).click();
  await expect(page.getByText('新增案件的表單尚未製作')).toBeVisible();
  await page.locator('[data-slot="sidebar-content"]').getByRole('link', { name: '案件' }).click();
  await expect(page).toHaveURL(new RegExp(`${CASES}$`));
});

test('案件列表：從標示列切換五種狀況', async () => {
  await open();
  const pick = (name: string) => page.getByRole('radio', { name }).click();
  await pick('沒有資料');
  await expect(page.getByText('沒有進行中的案件')).toBeVisible();
  await pick('資料很多');
  await expect(footer()).toContainText('共 168 筆');
  await pick('載入中');
  await expect(page.getByRole('progressbar', { name: '載入中' })).toHaveCount(1);
  await pick('載入失敗');
  // Next 的路由宣告元素（next-route-announcer）也是 role=alert，換頁後才出現；只取寫著失敗原因的那一個
  await expect(page.getByRole('alert').filter({ hasText: '案件讀取失敗' })).toBeVisible();
  await page.getByRole('link', { name: '重新載入' }).click();
  await expect(footer()).toContainText('共 24 筆');
});

for (const state of SITUATIONS) {
  test(`案件列表（${state}）：不破版、無障礙檢查通過`, async () => {
    for (const width of [1280, 1440, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await open(state === 'normal' ? CASES : `${CASES}?state=${state}`);
      const over = await page.evaluate(() => {
        const table = document.querySelector('[data-slot="table-container"]');
        return { page: document.documentElement.scrollWidth - window.innerWidth, table: table ? table.scrollWidth - table.clientWidth : 0 };
      });
      expect.soft(over.page, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
      // 手機寬度的表格在自己的框裡左右捲
      if (width >= 1280) expect.soft(over.table, `${width} 寬時表格橫向捲動`).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(state === 'normal' ? CASES : `${CASES}?state=${state}`);
    await pageShot(page, { path: `e2e/screenshots/design-system-prototype-cases-${state}.png` });
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);
  });
}
