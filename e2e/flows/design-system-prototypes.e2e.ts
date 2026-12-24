import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { pageShot } from '../helpers/visual-baseline';

// 原型（#1222、#1353、ADR-0119）：假資料的頁面，給使用者點著確認。這裡把使用者會做的操作實際做一遍，並看每一種狀況都不破版。
// 原型會依使用者的意見一直改，不放截圖基準；截圖給人看（e2e/screenshots/design-system-prototype-*.png）。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const CASES = '/settings/design-system/prototypes/cases';
const SITUATIONS = ['normal', 'empty', 'long', 'loading', 'error'] as const;
/** 骨幹步驟的順序（src/lib/case-model/labels.ts 的 SPINE_STEP_LABELS）。 */
const STEP_ORDER = ['建立', '確認當事人', '準備合約與文件', '簽署', '進行中', '結束'];

let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  context = await newUserContext(browser, { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  // 表單有未送出的內容時，重新整理或換網址會跳出瀏覽器自己的確認（beforeunload）：測試換頁時一律按「離開」
  page.on('dialog', (d) => void d.accept());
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
  // 照底層的步驟排序（和正式的案件列表相同）：被擋住的案件和「準備合約與文件」排在一起，不排在最前面。
  // 步驟取自每一件的詳情（prototypeListRow）：沒有任何一件是「建立」（連當事人都還沒填的案件，詳情推導的步驟是「確認當事人」），所以最前面是「確認當事人」。
  // 整頁的順序也要由小到大：每一列的名次不小於上一列
  await expect(rows().first()).toContainText('確認當事人');
  await expect(rows().first()).not.toContainText(/等.+生效/);
  const column = await page.getByRole('columnheader', { name: '步驟' }).evaluate((th) => Array.from(th.parentElement!.children).indexOf(th));
  const texts = await rows().evaluateAll((trs, at) => trs.map((tr) => (tr.children[at] as HTMLElement).innerText.trim()), column);
  const rank = (text: string) => (/^等.+生效$/.test(text) ? STEP_ORDER.indexOf('準備合約與文件') : STEP_ORDER.indexOf(text));
  expect(texts.length).toBe(10);
  texts.forEach((text, i) => {
    expect(rank(text), `步驟「${text}」不在已知的步驟裡`).toBeGreaterThanOrEqual(0);
    if (i > 0) expect(rank(text), `第 ${i + 1} 列「${text}」排在「${texts[i - 1]}」後面`).toBeGreaterThanOrEqual(rank(texts[i - 1]));
  });

  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveCount(0);
  await page.getByRole('button', { name: '顯示欄位' }).click();
  await page.getByRole('menuitemcheckbox', { name: '迄日' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('columnheader', { name: '迄日' })).toHaveCount(1);
});

test('案件列表：點一列到那一筆的詳情，麵包屑回列表；「新增案件」開對話框，側欄留在原型', async () => {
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
  await page.getByRole('button', { name: '新增案件' }).click();
  await expect(page.getByRole('dialog', { name: '新增案件' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${CASES}$`));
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

// ---- 登錄物件與新增案件（#1354） ----

const FORM = '/settings/design-system/prototypes/properties/new';
const FORM_SITUATIONS = ['normal', 'invalid', 'submitting', 'failed', 'forbidden'] as const;
const submitForm = () => page.getByRole('button', { name: '送出登錄申請' });
const formStates = () => page.getByRole('radiogroup', { name: '切換要看的狀況' });
/** 點開選單、點選項。選單的選項是 Radix 放在 body 底下的清單，不在欄位裡。 */
const choose = async (label: string, option: string | RegExp) => {
  await page.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option }).click();
};
/** 用鍵盤選：Enter 打開、↓ 移到那個選項（最多 10 下）、Enter 選。 */
const pickByKeyboard = async (option: string | RegExp) => {
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  const target = page.getByRole('option', { name: option });
  for (let i = 0; i < 10 && !(await target.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('ArrowDown');
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toHaveCount(0);
};
const fillForm = async () => {
  await page.getByLabel('物件名稱').fill('大安區溫馨兩房');
  await page.getByLabel('完整地址').fill('臺北市大安區金華街 120 號 3 樓');
  await page.getByLabel('坪數').fill('28.5');
  await page.getByLabel('預設租金（元/月）').fill('32000');
  await choose('縣市', '臺北市');
  await choose('鄉鎮市區', '大安區');
  await choose('段小段', /金華 二/);
  await page.getByLabel('建號', { exact: true }).fill('1234');
};
const REQUIRED_MESSAGES = ['請輸入名稱', '請輸入地址', '請選縣市', '請選鄉鎮市區', '請選段小段', '請填建號'];

test('登錄物件：空白送出時指出缺哪幾欄，錯誤關聯到欄位，焦點移到第一個錯的欄位', async () => {
  await open(FORM);
  await expect(page.getByRole('heading', { level: 1, name: '登錄物件' })).toBeVisible();
  await submitForm().click();
  const invalid = page.locator('[aria-invalid="true"]');
  await expect(invalid).toHaveCount(6);
  await expect(page.getByLabel('物件名稱')).toBeFocused();
  const described = await invalid.evaluateAll((els) => els.map((el) => (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ')));
  expect(described.map((text) => REQUIRED_MESSAGES.filter((m) => text.includes(m)).join())).toEqual(REQUIRED_MESSAGES);
  // 寫了名稱之後離開那一欄，那一欄的錯誤馬上消失；其他欄位的錯誤還在
  await page.getByLabel('物件名稱').fill('大安區溫馨兩房');
  await page.getByLabel('完整地址').focus();
  await expect(invalid).toHaveCount(5);
});

test('登錄物件：選單打開時不提早顯示「請選縣市」，關上之後離開才檢查（Radix Select 的 blur）', async () => {
  await open(FORM);
  const city = page.getByRole('combobox', { name: '縣市' });
  await city.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await expect(page.getByText('請選縣市', { exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: '臺北市' }).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByText('請選縣市', { exact: true })).toHaveCount(0);
  // 鄉鎮市區：打開又不選就關上。焦點回到欄位，還沒離開，所以還沒有錯誤；按 Tab 離開才檢查
  const town = page.getByRole('combobox', { name: '鄉鎮市區' });
  await town.click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(town).toBeFocused();
  await expect(page.getByText('請選鄉鎮市區', { exact: true })).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.getByText('請選鄉鎮市區', { exact: true })).toBeVisible();
  // 選了縣市之後，換縣市會清掉下層：先選鄉鎮市區再換縣市，鄉鎮市區回到提示文字
  await choose('鄉鎮市區', '大安區');
  await expect(town).toContainText('大安區');
  await choose('縣市', '新北市');
  await expect(town).toContainText('選鄉鎮市區');
});

test('登錄物件：選單的預設值「整層住家」在伺服端渲染就有，不用等載入完（Radix Select 的 SSR）', async () => {
  const response = await page.request.get(FORM);
  expect(response.status()).toBe(200);
  const body = await response.text();
  const trigger = body.match(/<button[^>]*id="property-new-type"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
  expect(trigger, '找不到「型態」的選單').not.toBe('');
  expect(trigger).toContain('整層住家');
  await open(FORM);
  await expect(page.getByRole('combobox', { name: '型態' })).toContainText('整層住家');
});

test('登錄物件：填完送出，送出中按鈕停用並顯示進行中，成功後到下一頁看到結果；不用重新整理', async () => {
  await open(FORM);
  await fillForm();
  await submitForm().click();
  await expect(submitForm()).toBeDisabled();
  await expect(submitForm()).toHaveAttribute('aria-busy', 'true');
  await expect(page).toHaveURL(/\/prototypes\/registrations\/prototype-registration$/);
  await expect(page.getByRole('status').filter({ hasText: '已送出登錄申請' })).toBeVisible();
  await expect(page.getByText('登錄申請頁尚未製作')).toBeVisible();
  // 送出成功後換頁不會再問「確定離開」
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('登錄物件：只用鍵盤填完並送出', async () => {
  await open(FORM);
  await page.getByLabel('物件名稱').focus();
  const type = async (text: string) => {
    await page.keyboard.type(text);
    await page.keyboard.press('Tab');
  };
  const pick = async () => {
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await page.keyboard.press('Tab');
  };
  await type('大安區溫馨兩房');
  await type('臺北市大安區金華街 120 號 3 樓');
  await page.keyboard.press('Tab'); // 型態：用預設值
  await type('28.5');
  await type('32000');
  await page.keyboard.press('Tab'); // 備註：不填
  await pick(); // 縣市：第一個
  await pick(); // 鄉鎮市區：第一個
  await pick(); // 段小段：第一個
  await type('1234');
  await expect(page.getByLabel('建號', { exact: true })).toHaveValue('1234');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab'); // 分號、緯度、經度：不填
  await expect(submitForm()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/prototypes\/registrations\/prototype-registration$/);
});

test('登錄物件：送出失敗時保留已填的內容並顯示原因，可以再送', async () => {
  await open(`${FORM}?state=failed`);
  await expect(page.getByLabel('物件名稱')).toHaveValue('大安區溫馨兩房');
  await expect(page.getByText('儲存失敗', { exact: true })).toBeVisible();
  await submitForm().click();
  await expect(submitForm()).toBeDisabled();
  await expect(page.getByText('儲存失敗', { exact: true })).toBeVisible();
  await expect(submitForm()).toBeEnabled();
  await expect(page).toHaveURL(new RegExp(`${FORM}\\?state=failed$`));
  await expect(page.getByLabel('物件名稱')).toHaveValue('大安區溫馨兩房');
  await expect(page.getByLabel('完整地址')).toHaveValue('臺北市大安區金華街 120 號 3 樓');
  await expect(page.getByLabel('建號', { exact: true })).toHaveValue('1234');
});

test('登錄物件：有改過的內容再離開會先確認（站內連結攔得到），沒改時不問', async () => {
  await open(FORM);
  await page.getByLabel('物件名稱').fill('測試');
  // 側欄的連結是 next/link：document 的 capture 監聽要攔得到
  await page.locator('[data-slot="sidebar-content"]').getByRole('link', { name: '案件' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('填寫的內容還沒有送出');
  await expect(page).toHaveURL(new RegExp(`${FORM}$`));
  await dialog.getByRole('button', { name: '繼續填寫' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('物件名稱')).toHaveValue('測試');
  await expect(page).toHaveURL(new RegExp(`${FORM}$`));
  // 取消也是連結
  await page.getByRole('link', { name: '取消' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '離開' }).click();
  await expect(page).toHaveURL(/\/prototypes\/properties$/);
  await expect(page.getByText('不動產頁尚未製作')).toBeVisible();

  // 沒改內容：側欄與取消都直接離開
  await open(FORM);
  await page.locator('[data-slot="sidebar-content"]').getByRole('link', { name: '不動產', exact: true }).click();
  await expect(page).toHaveURL(/\/prototypes\/properties$/);
  await expect(dialog).toHaveCount(0);
  await open(FORM);
  await page.getByLabel('物件名稱').fill('測試');
  await page.getByLabel('物件名稱').fill('');
  await page.getByRole('link', { name: '取消' }).click();
  await expect(page).toHaveURL(/\/prototypes\/properties$/);
  await expect(dialog).toHaveCount(0);
});

test('登錄物件：從標示列切換五種狀況', async () => {
  await open(FORM);
  const pick = (name: string) => formStates().getByRole('radio', { name }).click();
  await pick('欄位錯誤');
  await expect(page.locator('[aria-invalid="true"]')).toHaveCount(6);
  await pick('送出中');
  await expect(submitForm()).toBeDisabled();
  await expect(submitForm()).toHaveAttribute('aria-busy', 'true');
  await pick('送出失敗');
  await expect(page.getByText('儲存失敗', { exact: true })).toBeVisible();
  await expect(page.getByLabel('物件名稱')).toHaveValue('大安區溫馨兩房');
  await pick('沒有權限');
  await expect(page.getByText('目前的身分沒有登錄物件的權限。請從左上角切換身分，或回到不動產。')).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);
  await pick('一般');
  await expect(page.locator('[aria-invalid="true"]')).toHaveCount(0);
  await expect(page.getByLabel('物件名稱')).toHaveValue('');
  await expect(submitForm()).toBeEnabled();
});

for (const state of FORM_SITUATIONS) {
  test(`登錄物件（${state}）：1280 與 1440 寬不破版、無障礙檢查通過`, async () => {
    const path = state === 'normal' ? FORM : `${FORM}?state=${state}`;
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await open(path);
      expect.soft((await overflowAt()).page, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(path);
    await pageShot(page, { path: `e2e/screenshots/design-system-prototype-property-new-${state}.png` });
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);
  });
}

// 新增案件對話框：案件列表的「新增案件」
const dialog = () => page.getByRole('dialog', { name: '新增案件' });
const createStates = () => page.getByRole('radiogroup', { name: '切換新增案件的狀況' });
const chooseIn = async (label: string, option: string | RegExp) => {
  await dialog().getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option }).click();
};
const openDialog = async () => {
  await open();
  await page.getByRole('button', { name: '新增案件' }).click();
  await expect(dialog()).toBeVisible();
};

test('新增案件：被擋下的組合寫出原因並停用送出；可以辦的組合送出後到案件詳情原型', async () => {
  await openDialog();
  // 還沒選資產：不能送
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeDisabled();
  // 沒有核對的資產
  await chooseIn('資產', '長安東路一段 18 號 6 樓（尚未核對）');
  await expect(dialog().getByRole('alert')).toContainText('物件尚未通過平台的文件核對');
  await expect(dialog().getByRole('link', { name: '查看物件的核對狀態' })).toBeVisible();
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeDisabled();
  // 沒有已接受的申請
  await chooseIn('資產', /南京東路五段 250 號 9 樓/);
  await chooseIn('業務', '委託管理案件');
  await expect(dialog().getByRole('alert')).toContainText('這件資產沒有已接受的委託管理申請。委託管理案件由受託的業者從已接受的申請建立。');
  await expect(dialog().getByRole('link', { name: '前往申請' })).toBeVisible();
  await expect(dialog().getByRole('button', { name: '新增委託管理案件' })).toBeDisabled();
  // 可以辦的組合：沒有原因，送出後到那一件案件的詳情原型
  await chooseIn('資產', /新竹市東區光復路二段 101 號 11 樓/);
  await chooseIn('業務', '委託管理案件');
  await expect(dialog().getByRole('alert')).toHaveCount(0);
  await expect(dialog()).toContainText('委託管理案件涵蓋申請在這件資產的 1 個租賃單位。');
  const submit = dialog().getByRole('button', { name: '新增委託管理案件' });
  await expect(submit).toBeEnabled();
  await submit.click();
  // 送出中：按鈕字換成「新增中」，停用
  const busy = dialog().getByRole('button', { name: '新增中' });
  await expect(busy).toBeDisabled();
  await expect(busy).toHaveAttribute('aria-busy', 'true');
  await expect(page).toHaveURL(new RegExp(`${CASES}/case-13$`));
  await expect(page.getByRole('heading', { level: 1, name: '新竹市東區光復路二段 101 號 11 樓' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('新增案件：來源申請有兩份時多一個欄位；關掉再開是乾淨的', async () => {
  await openDialog();
  await chooseIn('資產', /臺中市西屯區市政路 500 號 18 樓/);
  await chooseIn('業務', '委託租賃案件');
  await expect(dialog().getByRole('combobox', { name: '來源申請' })).toBeVisible();
  await expect(dialog()).toContainText('「A 房」');
  await chooseIn('來源申請', /B 房/);
  await expect(dialog()).toContainText('「B 房」');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: '新增案件' }).click();
  await expect(dialog().getByRole('combobox', { name: '資產' })).toContainText('選擇資產');
  await expect(dialog().getByRole('combobox', { name: '業務' })).toContainText('租賃案件');
});

test('新增案件：只用鍵盤填完並送出', async () => {
  await open();
  await page.getByRole('button', { name: '新增案件' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog()).toBeVisible();
  // 開啟後焦點在對話框裡第一個可操作的欄位：資產
  await expect(dialog().getByRole('combobox', { name: '資產' })).toBeFocused();
  await pickByKeyboard(/新竹市東區光復路二段 101 號 11 樓/);
  await expect(dialog().getByRole('combobox', { name: '資產' })).toContainText('新竹市東區光復路二段 101 號 11 樓');
  await page.keyboard.press('Tab');
  await expect(dialog().getByRole('combobox', { name: '業務' })).toBeFocused();
  await pickByKeyboard('委託管理案件');
  await expect(dialog().getByRole('combobox', { name: '業務' })).toContainText('委託管理案件');
  await page.keyboard.press('Tab'); // 取消
  await page.keyboard.press('Tab');
  await expect(dialog().getByRole('button', { name: '新增委託管理案件' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${CASES}/case-13$`));
});

test('新增案件：從標示列切換五種狀況', async () => {
  const pick = async (name: string) => {
    await open();
    await createStates().getByRole('radio', { name }).click();
    await expect(dialog()).toBeVisible();
  };
  await pick('一般');
  await expect(dialog().getByRole('alert')).toHaveCount(0);
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeDisabled();
  await pick('欄位錯誤');
  await expect(dialog().getByRole('alert')).toContainText('物件尚未通過平台的文件核對');
  await pick('送出中');
  await expect(dialog().getByRole('button', { name: '新增中' })).toBeDisabled();
  await pick('送出失敗');
  await expect(dialog().getByRole('alert')).toContainText('網路連線失敗，請檢查連線後再試');
  // 再送一次也失敗：留在對話框，已選的內容還在
  await dialog().getByRole('button', { name: '新增租賃案件' }).click();
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeEnabled();
  await expect(dialog().getByRole('alert')).toContainText('網路連線失敗，請檢查連線後再試');
  await expect(dialog().getByRole('combobox', { name: '資產' })).toContainText('林森北路 380 號 12 樓');
  await pick('沒有權限');
  await expect(dialog().getByRole('alert')).toContainText('你的角色是唯讀，沒有新增案件的權限。');
});

for (const state of FORM_SITUATIONS) {
  test(`新增案件對話框（${state}）：1280 與 1440 寬不破版、無障礙檢查通過`, async () => {
    const path = state === 'normal' ? `${CASES}/new` : `${CASES}/new?state=${state}`;
    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      await open(path);
      await expect(dialog()).toBeVisible();
      expect.soft((await overflowAt()).page, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
      const box = await dialog().boundingBox();
      expect.soft(box !== null && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 800, `${width} 寬時對話框超出視窗`).toBe(true);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(path);
    await expect(dialog()).toBeVisible();
    await pageShot(page, { path: `e2e/screenshots/design-system-prototype-case-new-${state}.png`, fullPage: false });
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);
  });
}
