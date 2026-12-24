import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { pageShot } from '../helpers/visual-baseline';

// 原型（#1222、#1353、ADR-0119）：假資料的頁面，給使用者點著確認。這裡把使用者會做的操作實際做一遍，並看每一種狀況都不破版。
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
  // 照底層的步驟排序（和正式的案件列表相同）：最前面是「建立」，被擋住的案件和「準備合約與文件」排在一起，不排在最前面
  await expect(rows().first()).toContainText('建立');
  await expect(rows().first()).not.toContainText(/等.+生效/);

  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveCount(0);
  await page.getByRole('button', { name: '顯示欄位' }).click();
  await page.getByRole('menuitemcheckbox', { name: '迄日' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveCount(1);
});

test('案件列表：點一列到那一筆的詳情，麵包屑回列表；「新增案件」到寫明尚未製作的頁，側欄留在原型', async () => {
  await open();
  const title = (await rows().first().getByRole('link').first().textContent()) ?? '';
  await rows().first().getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`${CASES}/case-\\d+$`));
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole('region', { name: '下一步' })).toBeVisible();
  await page.getByRole('navigation', { name: '目前位置' }).getByRole('link', { name: '案件' }).click();
  await expect(page).toHaveURL(new RegExp(`${CASES}$`));
  // 資料很多的 200 件也開得到自己的詳情
  await page.goto(`${CASES}?state=long`);
  await rows().first().getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`${CASES}/long-\\d+$`));
  await expect(page.getByRole('region', { name: '下一步' })).toBeVisible();
  await open();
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

// ---- 案件詳情（#1353） ----

const DETAIL = `${CASES}/case-1`;
const DETAIL_SITUATIONS = ['normal', 'empty', 'long', 'member', 'forbidden', 'missing', 'loading', 'error'] as const;
/**
 * 每一種案件狀態的那一筆與下一步的標題。規則和正式頁相同（src/lib/case-detail/next-step.ts，load.ts 也用它）；
 * 標題是推導出來的，和單元測試 prototype-case-detail.test.ts 的 HOST_HEADLINES 是同一組範例。
 */
const STATE_NEXT_STEPS = [
  ['草稿', '房屋委託租賃契約書：可以送簽'],
  ['簽署中', '住宅租賃契約書：等簽署完成'],
  ['生效中', '生效中，沒有待處理的項目'],
  ['退租中', '案件已結束'],
  ['結算中', '案件已結束'],
  ['已結案', '案件已結束'],
  ['已放棄', '案件已放棄'],
  ['已終止', '委託已終止，案件已結束'],
  ['已到期', '委託已到期，案件已結束'],
] as const;
const nextStep = () => page.getByRole('region', { name: '下一步' });
// 標示列的切換是官方的 ToggleGroup（type="single"）：Radix 把根元素畫成 role=radiogroup（不是 group），aria-label 在根元素，每一項是 role=radio
const stateGroup = () => page.getByRole('radiogroup', { name: '切換案件狀態' });
const situationGroup = () => page.getByRole('radiogroup', { name: '切換要看的狀況' });

test('案件詳情：從標示列切換九種案件狀態，狀態標籤與下一步跟著改', async () => {
  await open(DETAIL);
  for (const [label, headline] of STATE_NEXT_STEPS) {
    await stateGroup().getByRole('radio', { name: label }).click();
    await expect(stateGroup().getByRole('radio', { name: label })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('[data-slot="page-heading"] [data-slot="badge"]')).toHaveText(label);
    await expect(nextStep().getByRole('heading', { level: 2 })).toHaveText(headline);
  }
});

test('案件詳情：前提案件寫出是否已生效，連到那一件', async () => {
  await open(DETAIL);
  const prerequisites = page.getByRole('region', { name: '前提案件' });
  await expect(prerequisites).toContainText('已生效');
  await open(`${CASES}/case-4`);
  await expect(page.getByRole('region', { name: '前提案件' })).toContainText('尚未生效');
  // 被前提擋住的草稿，下一步寫等哪一件生效
  await expect(nextStep().getByRole('heading', { level: 2 })).toHaveText('等包租案件生效');
  await page.getByRole('region', { name: '前提案件' }).getByRole('link', { name: '包租案件' }).click();
  await expect(page).toHaveURL(new RegExp(`${CASES}/case-3$`));
  await expect(page.getByRole('region', { name: '到簽約的文件項目' })).toBeVisible();
});

test('案件詳情：送簽與放棄案件都先再次確認，確認後只顯示結果', async () => {
  await open(`${CASES}/case-23`);
  // 主要動作在頁首右端，整頁只有一個
  await expect(page.locator('[data-slot="page-actions"]').getByRole('button')).toHaveText(['送簽']);
  await page.getByRole('button', { name: '送簽' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('送簽後合約內容不能再修改');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '已確認' })).toHaveCount(0);

  await page.getByRole('button', { name: '放棄案件' }).click();
  await expect(dialog).toContainText('不能復原');
  await dialog.getByRole('button', { name: '確認放棄' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: '已確認放棄案件' })).toContainText('沒有寫入資料');
  // 不寫入：狀態仍是草稿
  await expect(page.locator('[data-slot="page-heading"] [data-slot="badge"]')).toHaveText('草稿');

  // 還有文件在簽的案件，放棄按鈕停用並寫出原因
  await open(DETAIL);
  await expect(page.getByRole('button', { name: '放棄案件' })).toBeDisabled();
  await expect(page.getByRole('region', { name: '放棄案件' })).toContainText('請先撤回送簽');
});

test('案件詳情：案件成員身分只能看，沒有主要動作與放棄案件', async () => {
  await open(`${CASES}/case-23?state=member`);
  await expect(page.getByRole('region', { name: '案件成員' })).toBeVisible();
  await expect(page.getByRole('button', { name: '送簽' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '放棄案件' })).toHaveCount(0);
  await expect(page.getByText('文件項目由主辦組織處理，這裡只顯示案件概況。')).toBeVisible();
});

test('案件詳情：頁籤照案件狀態顯示，下一步帶到對應的頁籤；其他頁籤寫尚未製作', async () => {
  await open(`${CASES}/case-10`);
  await expect(page.getByRole('tab', { name: '點交與修繕' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('「點交與修繕」的內容尚未製作。')).toBeVisible();
  await page.getByRole('tab', { name: '概況' }).click();
  await expect(page.getByRole('region', { name: '到簽約的文件項目' })).toBeVisible();
  await nextStep().getByRole('link', { name: '前往「點交與修繕」' }).click();
  await expect(page).toHaveURL(/tab=handover/);
  await expect(page.getByRole('tab', { name: '點交與修繕' })).toHaveAttribute('aria-selected', 'true');
  // 切換頁籤時寫回網址（照正式頁 CaseDetailTabs 的 history.replaceState），重新整理後停在同一個頁籤
  await page.getByRole('tab', { name: '帳務' }).click();
  await expect(page).toHaveURL(/tab=billing/);
  await page.reload();
  await expect(page.getByRole('tab', { name: '帳務' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('「帳務」的內容尚未製作。')).toBeVisible();
  // 有文件頁的項目連到寫明尚未製作的暫用頁，麵包屑回案件詳情
  await page.getByRole('tab', { name: '概況' }).click();
  await page.getByRole('region', { name: '到簽約的文件項目' }).getByRole('link').first().click();
  await expect(page.getByText('合約文件頁尚未製作')).toBeVisible();
  await page.getByRole('link', { name: '返回案件詳情' }).click();
  await expect(page).toHaveURL(new RegExp(`${CASES}/case-10$`));
});

test('案件詳情：從標示列切換七種狀況', async () => {
  await open(DETAIL);
  const pick = (name: string) => situationGroup().getByRole('radio', { name }).click();
  await pick('欄位沒有值');
  await expect(page.locator('[data-slot="detail-facts"]')).toContainText('—');
  // 沒有成員時案件成員整區不顯示，和正式頁 CaseMembers 相同
  await expect(page.getByRole('region', { name: '案件成員', exact: true })).toHaveCount(0);
  await pick('資料很長');
  await expect(page.getByRole('region', { name: '案件成員' }).locator('tbody tr')).toHaveCount(16);
  await pick('沒有權限');
  await expect(page.getByText('目前的身分沒有查看案件的權限。請從左上角切換身分。')).toBeVisible();
  await pick('找不到');
  await expect(page.getByRole('heading', { level: 1, name: '找不到案件' })).toBeVisible();
  await pick('載入中');
  await expect(page.getByRole('progressbar', { name: '載入中' })).toHaveCount(1);
  await pick('載入失敗');
  // Next 的路由宣告元素也是 role=alert：只取寫著失敗原因的那一個
  await expect(page.getByRole('alert').filter({ hasText: '案件讀取失敗' })).toBeVisible();
  await page.getByRole('link', { name: '重新載入' }).click();
  await expect(page).toHaveURL(new RegExp(`${DETAIL}$`));
  await pick('一般');
  await expect(nextStep()).toBeVisible();
});

const overflowAt = async () =>
  page.evaluate(() => {
    const tables = Array.from(document.querySelectorAll('[data-slot="table-container"]'));
    return { page: document.documentElement.scrollWidth - window.innerWidth, table: Math.max(0, ...tables.map((t) => t.scrollWidth - t.clientWidth)) };
  });

for (const state of DETAIL_SITUATIONS) {
  test(`案件詳情（${state}）：1280 與 1440 寬不破版、無障礙檢查通過`, async () => {
    const path = state === 'normal' ? DETAIL : `${DETAIL}?state=${state}`;
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await open(path);
      const over = await overflowAt();
      expect.soft(over.page, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
      expect.soft(over.table, `${width} 寬時成員表格橫向捲動`).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(path);
    await pageShot(page, { path: `e2e/screenshots/design-system-prototype-case-detail-${state}.png` });
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);
  });
}

test('案件詳情：九種案件狀態的那一筆都不破版、無障礙檢查通過', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(DETAIL);
  for (const [label] of STATE_NEXT_STEPS) {
    await stateGroup().getByRole('radio', { name: label }).click();
    await expect(page.locator('[data-slot="page-heading"] [data-slot="badge"]')).toHaveText(label);
    expect.soft((await overflowAt()).page, `${label}：整頁橫向捲動`).toBeLessThanOrEqual(0);
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect.soft(violations.flatMap((v) => v.nodes.map((node) => `${label} axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);
  }
});
