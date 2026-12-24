import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { clickToUrl, clickUntil } from '../helpers/ui';
import { WCAG_TAGS, axeViolations } from '../helpers/usability';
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
/** 瀏覽器自己的對話框：只有離開前的確認（beforeunload）是預期的，其他一律讓測試失敗。 */
const beforeUnloads: string[] = [];
const unexpectedDialogs: string[] = [];
/** 原型不得寫入資料：送出時不得有任何寫入 /api/ 的請求（POST、PUT、PATCH、DELETE）。 */
const writes: string[] = [];
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const expectNoWrites = () => expect(writes, '原型的操作不得送出寫入請求').toEqual([]);

test.beforeAll(async ({ browser }) => {
  context = await newUserContext(browser, { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  page = await context.newPage();
  // 表單有未送出的內容時，重新整理或換網址會跳出瀏覽器自己的確認（beforeunload）：測試換頁時按「離開」並記下來。
  // 其他種類的對話框（alert、confirm、prompt）不該出現：記下來，每個測試結束時檢查
  page.on('dialog', (d) => {
    if (d.type() === 'beforeunload') {
      beforeUnloads.push(d.message());
      void d.accept();
    } else {
      unexpectedDialogs.push(`${d.type()}：${d.message()}`);
      void d.dismiss();
    }
  });
  await signIn(page, OPERATOR_EMAIL);
  // 登入之後才開始記：登入本身要寫入
  page.on('request', (request) => {
    if (WRITE_METHODS.has(request.method()) && new URL(request.url()).pathname.startsWith('/api/')) writes.push(`${request.method()} ${request.url()}`);
  });
});

test.beforeEach(() => {
  beforeUnloads.length = 0;
  unexpectedDialogs.length = 0;
  writes.length = 0;
});

test.afterEach(() => {
  expect(unexpectedDialogs, '出現了不該有的瀏覽器對話框').toEqual([]);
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
  await clickUntil(page.getByRole('button', { name: '清除篩選' }), footer().filter({ hasText: '共 24 筆，第 1 到 10 筆' }));
  await expect(footer()).toHaveText('共 24 筆，第 1 到 10 筆');

  await page.getByRole('group', { name: '搜尋與篩選' }).getByRole('button', { name: '狀態' }).click();
  await page.getByRole('checkbox', { name: '簽署中' }).click();
  await page.keyboard.press('Escape');
  await expect(footer()).toHaveText('共 5 筆，第 1 到 5 筆');
  for (const row of await rows().all()) await expect(row).toContainText('簽署中');
});

test('案件列表：檢視、排序、換頁、顯示欄位', async () => {
  await open();
  await clickUntil(page.getByRole('tab', { name: /已結束/ }), page.getByRole('tab', { name: /已結束/, selected: true }));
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
  // 欄位的位置取自表頭的順序（角色 columnheader），每一列取同一位置的儲存格（角色 cell）
  const column = (await page.getByRole('columnheader').allInnerTexts()).findIndex((text) => text.trim() === '步驟');
  expect(column, '找不到「步驟」欄').toBeGreaterThanOrEqual(0);
  const texts: string[] = [];
  for (const row of await rows().all()) texts.push((await row.getByRole('cell').nth(column).innerText()).trim());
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
  await clickToUrl(page, rows().first().getByRole('link').first(), new RegExp(`${CASES}/case-\\d+$`));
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
  await clickUntil(page.getByRole('radio', { name: '沒有資料' }), page.getByText('沒有進行中的案件'));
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
    expect(await axeViolations(page)).toEqual([]);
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
    await clickUntil(stateGroup().getByRole('radio', { name: label }), stateGroup().getByRole('radio', { name: label, checked: true }));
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
  await clickToUrl(page, page.getByRole('region', { name: '前提案件' }).getByRole('link', { name: '包租案件' }), new RegExp(`${CASES}/case-3$`));
  await expect(page.getByRole('region', { name: '到簽約的文件項目' })).toBeVisible();
});

test('案件詳情：送簽與放棄案件都先再次確認，確認後只顯示結果', async () => {
  await open(`${CASES}/case-23`);
  // 主要動作在頁首右端，整頁只有一個
  await expect(page.locator('[data-slot="page-actions"]').getByRole('button')).toHaveText(['送簽']);
  const dialog = page.getByRole('alertdialog');
  await clickUntil(page.getByRole('button', { name: '送簽' }), dialog);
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
  await clickUntil(page.getByRole('tab', { name: '概況' }), page.getByRole('tab', { name: '概況', selected: true }));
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
  await clickUntil(situationGroup().getByRole('radio', { name: '欄位沒有值' }), situationGroup().getByRole('radio', { name: '欄位沒有值', checked: true }));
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
    expect(await axeViolations(page)).toEqual([]);
  });
}

test('案件詳情：九種案件狀態的那一筆都不破版、無障礙檢查通過', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(DETAIL);
  for (const [label] of STATE_NEXT_STEPS) {
    await clickUntil(stateGroup().getByRole('radio', { name: label }), stateGroup().getByRole('radio', { name: label, checked: true }));
    await expect(page.locator('[data-slot="page-heading"] [data-slot="badge"]')).toHaveText(label);
    expect.soft((await overflowAt()).page, `${label}：整頁橫向捲動`).toBeLessThanOrEqual(0);
    expect.soft((await axeViolations(page)).map((violation) => `${label} ${violation}`)).toEqual([]);
  }
});

// 換頁的過場（#1433）：用戶端換頁時新頁的內容先出現，標題晚一點才補上（CI 量到 300 毫秒以上）。
// 掃描要等過場結束；頁面真的沒有標題時仍然要失敗。下面兩題用「拿掉 <title>」模擬這兩種情況。
type TitleGuardWindow = { titleGuard?: MutationObserver };
/**
 * 拿掉頁面的 <title>，回傳原本的標題文字。
 * 框架可能在幾百毫秒內又把標題補回去（CI 上看到的），所以同時設一個守衛：補回 head 的 <title> 馬上再拿掉，
 * 這樣「沒有標題」的狀態不靠時間。要讓標題回來時用 restoreTitleAfter，測試結束前用 stopTitleGuard 收掉守衛。
 */
const removeTitle = () =>
  page.evaluate(() => {
    const title = document.querySelector('head > title');
    if (!title) throw new Error('頁面原本就沒有 <title>');
    const text = title.textContent ?? '';
    const guard = new MutationObserver(() => document.querySelectorAll('head > title').forEach((node) => node.remove()));
    guard.observe(document.head, { childList: true });
    (window as unknown as TitleGuardWindow).titleGuard = guard;
    title.remove();
    return text;
  });
/** 收掉守衛，之後框架補回來的標題照常留著。 */
const stopTitleGuard = () => page.evaluate(() => (window as unknown as TitleGuardWindow).titleGuard?.disconnect());
/** 過了 afterMs 毫秒收掉守衛並在 <head> 補回標題：模擬換頁時標題晚一點才補上。 */
const restoreTitleAfter = (text: string, afterMs: number) =>
  page.evaluate(
    ({ text: titleText, ms }) => {
      setTimeout(() => {
        (window as unknown as TitleGuardWindow).titleGuard?.disconnect();
        const title = document.createElement('title');
        title.textContent = titleText;
        document.head.append(title);
      }, ms);
    },
    { text, ms: afterMs },
  );

test('案件詳情：沒有標題的那一刻直接掃描會回報沒有標題，標題晚一點才出現時等過場結束再掃描就通過（#1433）', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(DETAIL);
  // 重現 #1433 的失敗：頁面沒有標題的那一刻直接掃描（修正前的寫法），回報的訊息和 CI 上相同。標題在掃描完之前不會回來，結果不靠時間
  const titleText = await removeTitle();
  const during = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  expect(during.violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual(['axe:document-title html']);
  // 修正後的寫法：標題還不在，半秒後才補上；掃描等標題回來才判斷（等待上限 5 秒）
  expect(await page.title()).toBe('');
  await restoreTitleAfter(titleText, 500);
  expect(await axeViolations(page)).toEqual([]);
});

test('案件詳情：頁面一直沒有標題時，無障礙檢查仍然失敗（#1433）', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(DETAIL);
  await removeTitle();
  try {
    expect(await axeViolations(page, { titleTimeout: 1_000 })).toEqual(['axe:document-title html']);
  } finally {
    await stopTitleGuard();
  }
});

// ---- 登錄物件與新增案件（#1354） ----

const FORM = '/settings/design-system/prototypes/properties/new';
const FORM_SITUATIONS = ['normal', 'invalid', 'submitting', 'failed', 'forbidden'] as const;
const submitForm = () => page.getByRole('button', { name: '送出登錄申請' });
const formStates = () => page.getByRole('radiogroup', { name: '切換要看的狀況' });
/** 點開選單、點選項。選單的選項是 Radix 放在 body 底下的清單，不在欄位裡。 */
const choose = async (label: string, option: string | RegExp) => {
  await clickUntil(page.getByRole('combobox', { name: label }), page.getByRole('option', { name: option }));
  await page.getByRole('option', { name: option }).click();
};
/** 登錄物件的每個欄位：角色與名稱，照畫面上的順序。aria-invalid 與說明文字都從這裡取，不靠 DOM 結構。 */
const PROPERTY_FIELDS = [
  ['textbox', '物件名稱'],
  ['textbox', '完整地址'],
  ['combobox', '型態'],
  ['spinbutton', '坪數'],
  ['spinbutton', '預設租金（元/月）'],
  ['textbox', '備註'],
  ['combobox', '縣市'],
  ['combobox', '鄉鎮市區'],
  ['combobox', '段小段'],
  ['textbox', '建號'],
  ['textbox', '分號'],
  ['spinbutton', '緯度（選填）'],
  ['spinbutton', '經度（選填）'],
] as const;
const propertyField = (role: (typeof PROPERTY_FIELDS)[number][0], name: string) => page.getByRole(role, { name, exact: name === '建號' || name === '分號' });
/** 只有這些欄位標成無效（aria-invalid），其他都不是。 */
const expectInvalidOnly = async (labels: readonly string[]) => {
  for (const [role, name] of PROPERTY_FIELDS) {
    if (labels.includes(name)) await expect(propertyField(role, name), `${name} 要標成無效`).toHaveAttribute('aria-invalid', 'true');
    else await expect(propertyField(role, name), `${name} 不該標成無效`).not.toHaveAttribute('aria-invalid', 'true');
  }
};
/** 目前焦點若在選單選項上，回傳選項文字，否則回傳 null。 */
const focusedOptionText = () => page.evaluate(() => (document.activeElement?.getAttribute('role') === 'option' ? (document.activeElement.textContent ?? '') : null));
/**
 * 用鍵盤選：Enter 打開、↓ 移到那個選項（最多 10 下）、Enter 選。
 * 選單元件按方向鍵後才延後一個工作階段移動焦點，而且下一個選項是從按鍵當下的焦點算起：
 * 所以選單打開後先等焦點落進選項，之後每按一下都等焦點換到另一個選項才判斷與再按（不用固定秒數）。
 */
const pickByKeyboard = async (option: string | RegExp) => {
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  const target = page.getByRole('option', { name: option });
  await expect.poll(focusedOptionText, { message: '選單打開後焦點要落在某個選項上' }).not.toBeNull();
  for (let i = 0; i < 10 && !(await target.evaluate((el) => el === document.activeElement)); i++) {
    const before = await focusedOptionText();
    await page.keyboard.press('ArrowDown');
    await expect.poll(focusedOptionText, { message: `第 ${i + 1} 次按 ↓ 後焦點要離開「${before}」，目標選項是 ${String(option)}` }).not.toBe(before);
  }
  await expect(target, `按 ↓ 最多 10 次後焦點要在目標選項 ${String(option)}`).toBeFocused();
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
  await propertyField('textbox', '建號').fill('1234');
};
/** 必填的欄位與它們沒填時的訊息，照畫面上的順序。 */
const REQUIRED_FIELDS = [
  ['textbox', '物件名稱', '請輸入名稱'],
  ['textbox', '完整地址', '請輸入地址'],
  ['combobox', '縣市', '請選縣市'],
  ['combobox', '鄉鎮市區', '請選鄉鎮市區'],
  ['combobox', '段小段', '請選段小段'],
  ['textbox', '建號', '請填建號'],
] as const;
const REQUIRED_LABELS: readonly string[] = REQUIRED_FIELDS.map(([, name]) => name);

test('登錄物件：空白送出時指出缺哪幾欄，錯誤關聯到欄位，焦點移到第一個錯的欄位', async () => {
  await open(FORM);
  await expect(page.getByRole('heading', { level: 1, name: '登錄物件' })).toBeVisible();
  await clickUntil(submitForm(), page.getByText('請輸入名稱', { exact: true }));
  await expectInvalidOnly(REQUIRED_LABELS);
  await expect(propertyField('textbox', '物件名稱')).toBeFocused();
  // 錯誤用 aria-describedby 關聯到欄位：每個必填欄位的說明文字是它自己的訊息
  for (const [role, name, message] of REQUIRED_FIELDS) await expect(propertyField(role, name)).toHaveAccessibleDescription(new RegExp(message));
  // 必填的欄位看得出必填（aria-required）；選填的不是
  for (const [role, name] of PROPERTY_FIELDS) {
    if (REQUIRED_LABELS.includes(name)) await expect(propertyField(role, name), `${name} 要標成必填`).toHaveAttribute('aria-required', 'true');
    else await expect(propertyField(role, name), `${name} 不是必填`).not.toHaveAttribute('aria-required', 'true');
  }
  // 寫了名稱之後離開那一欄，那一欄的錯誤馬上消失；其他欄位的錯誤還在
  await propertyField('textbox', '物件名稱').fill('大安區溫馨兩房');
  await propertyField('textbox', '完整地址').focus();
  await expectInvalidOnly(REQUIRED_LABELS.filter((name) => name !== '物件名稱'));
  await expect(propertyField('textbox', '物件名稱')).not.toHaveAccessibleDescription(/請輸入名稱/);
  expectNoWrites();
});

test('登錄物件：選單打開時不提早顯示「請選縣市」，關上之後離開才檢查（Radix Select 的 blur）', async () => {
  await open(FORM);
  const city = page.getByRole('combobox', { name: '縣市' });
  await clickUntil(city, page.getByRole('listbox'));
  await expect(page.getByRole('listbox')).toBeVisible();
  await expect(page.getByText('請選縣市', { exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: '臺北市' }).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByText('請選縣市', { exact: true })).toHaveCount(0);
  // 鄉鎮市區：打開又不選就關上。焦點回到欄位，還沒離開，所以還沒有錯誤；按 Tab 離開才檢查
  const town = page.getByRole('combobox', { name: '鄉鎮市區' });
  await clickUntil(town, page.getByRole('listbox'));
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
  expect(beforeUnloads, '送出成功後換頁不該再有離開前的確認').toEqual([]);
  expectNoWrites();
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
  await expect(propertyField('textbox', '建號')).toHaveValue('1234');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab'); // 分號、緯度、經度：不填
  await expect(submitForm()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/prototypes\/registrations\/prototype-registration$/);
  expectNoWrites();
});

// 送出失敗的原因：正式頁連不上或伺服器錯誤時顯示的那一句（SAVE_FAILED_MESSAGE），沒有更細的原因
const failureNote = () => page.getByRole('note').filter({ hasText: '儲存失敗' });

test('登錄物件：送出失敗時保留已填的內容並顯示原因，焦點移到原因，可以再送', async () => {
  await open(`${FORM}?state=failed`);
  await expect(page.getByLabel('物件名稱')).toHaveValue('大安區溫馨兩房');
  await expect(failureNote()).toBeVisible();
  await clickUntil(submitForm(), page.getByRole('button', { name: '送出登錄申請', disabled: true }));
  await expect(submitForm()).toBeDisabled();
  await expect(failureNote()).toBeVisible();
  await expect(submitForm()).toBeEnabled();
  // 送出中按鈕停用，焦點會掉到 body；失敗後焦點要有去處：移到顯示原因的那一則
  await expect(failureNote()).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`${FORM}\\?state=failed$`));
  await expect(page.getByLabel('物件名稱')).toHaveValue('大安區溫馨兩房');
  await expect(page.getByLabel('完整地址')).toHaveValue('臺北市大安區金華街 120 號 3 樓');
  await expect(propertyField('textbox', '建號')).toHaveValue('1234');
  expectNoWrites();
});

test('登錄物件：改過內容後重新整理，瀏覽器先問要不要離開；沒改過就不問', async () => {
  await open(FORM);
  // 前一個測試留在有未送出內容的頁面時，離開它會跳出確認：換頁之後才開始記
  beforeUnloads.length = 0;
  // 沒改內容：重新整理不問
  await page.reload();
  expect(beforeUnloads).toEqual([]);
  // 改了內容：要有使用者的操作（點進欄位、打字）瀏覽器才會問
  const name = page.getByLabel('物件名稱');
  await name.click();
  await name.pressSequentially('測試');
  await expect(name).toHaveValue('測試');
  await page.reload();
  expect(beforeUnloads.length, '改過內容後重新整理沒有出現離開前的確認').toBe(1);
  // 重新整理後是乾淨的表單，沒有未送出的內容
  await expect(page.getByLabel('物件名稱')).toHaveValue('');
});

test('登錄物件：有改過的內容再離開會先確認（站內連結攔得到），沒改時不問', async () => {
  await open(FORM);
  await page.getByLabel('物件名稱').fill('測試');
  // 側欄的連結是 next/link：document 的 capture 監聽要攔得到
  const dialog = page.getByRole('alertdialog');
  await clickUntil(page.locator('[data-slot="sidebar-content"]').getByRole('link', { name: '案件' }), dialog);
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
  await clickUntil(formStates().getByRole('radio', { name: '欄位錯誤' }), formStates().getByRole('radio', { name: '欄位錯誤', checked: true }));
  await expectInvalidOnly(REQUIRED_LABELS);
  await pick('送出中');
  await expect(submitForm()).toBeDisabled();
  await expect(submitForm()).toHaveAttribute('aria-busy', 'true');
  await pick('送出失敗');
  await expect(failureNote()).toBeVisible();
  await expect(page.getByLabel('物件名稱')).toHaveValue('大安區溫馨兩房');
  await pick('沒有權限');
  await expect(page.getByText('目前的身分沒有登錄物件的權限。請從左上角切換身分，或回到不動產。')).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);
  await pick('一般');
  await expectInvalidOnly([]);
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
    expect(await axeViolations(page)).toEqual([]);
  });
}

// 新增案件對話框：案件列表的「新增案件」
const dialog = () => page.getByRole('dialog', { name: '新增案件' });
const createStates = () => page.getByRole('radiogroup', { name: '切換新增案件的狀況' });
const chooseIn = async (label: string, option: string | RegExp) => {
  await clickUntil(dialog().getByRole('combobox', { name: label }), page.getByRole('option', { name: option }));
  await page.getByRole('option', { name: option }).click();
};
const openDialog = async () => {
  await open();
  await clickUntil(page.getByRole('button', { name: '新增案件' }), dialog());
};

test('新增案件：被擋下的組合寫出原因並停用送出；可以辦的組合送出後到案件詳情原型', async () => {
  await openDialog();
  // 還沒選資產：送出鈕可以按（不用停用代替驗證，F10），按下後資產欄位顯示錯誤、錯誤關聯到欄位、焦點移到資產欄位，對話框不關
  const assetField = dialog().getByRole('combobox', { name: '資產' });
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeEnabled();
  await expect(assetField).not.toHaveAttribute('aria-invalid', 'true');
  await dialog().getByRole('button', { name: '新增租賃案件' }).click();
  await expect(assetField).toHaveAttribute('aria-invalid', 'true');
  await expect(assetField).toHaveAttribute('aria-required', 'true');
  await expect(assetField).toHaveAccessibleDescription(/請選資產/);
  await expect(dialog().getByText('請選資產', { exact: true })).toBeVisible();
  await expect(assetField).toBeFocused();
  await expect(dialog()).toBeVisible();
  expectNoWrites();
  // 選了資產之後錯誤消失
  await chooseIn('資產', '長安東路一段 18 號 6 樓（尚未核對）');
  await expect(assetField).not.toHaveAttribute('aria-invalid', 'true');
  await expect(dialog().getByText('請選資產', { exact: true })).toHaveCount(0);
  // 沒有核對的資產（已知會被擋下，維持停用，原因寫在按鈕上方）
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
  expectNoWrites();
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
  expectNoWrites();
});

test('新增案件：從標示列切換五種狀況', async () => {
  const pick = async (name: string) => {
    await open();
    await clickUntil(createStates().getByRole('radio', { name }), dialog());
  };
  await pick('一般');
  await expect(dialog().getByRole('alert')).toHaveCount(0);
  // 還沒選資產：送出鈕可以按，錯誤等按下送出才出現
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeEnabled();
  await pick('欄位錯誤');
  await expect(dialog().getByRole('alert')).toContainText('物件尚未通過平台的文件核對');
  await pick('送出中');
  await expect(dialog().getByRole('button', { name: '新增中' })).toBeDisabled();
  await pick('送出失敗');
  await expect(dialog().getByRole('alert')).toContainText('網路連線失敗，請檢查連線後再試');
  // 再送一次也失敗：留在對話框，已選的內容還在，焦點移到顯示原因的那一則（送出中按鈕停用，焦點會掉到 body）
  await dialog().getByRole('button', { name: '新增租賃案件' }).click();
  await expect(dialog().getByRole('button', { name: '新增租賃案件' })).toBeEnabled();
  await expect(dialog().getByRole('alert')).toContainText('網路連線失敗，請檢查連線後再試');
  await expect(dialog().getByRole('alert')).toBeFocused();
  expectNoWrites();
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
    expect(await axeViolations(page)).toEqual([]);
  });
}

// 屋主看包租案件（#1379）：業者與屋主（兩種做法）在送簽之前與之後各看到什麼，切換用滑鼠點，每一種組合有自己的網址。
const OWNER_VIEW = '/settings/design-system/prototypes/case-owner-view';
const ownerGroup = (name: string) => page.getByRole('radiogroup', { name });
const ownerPick = async (group: string, option: string) => {
  await ownerGroup(group).getByRole('radio', { name: option, exact: true }).click();
};

test('屋主看包租案件：切換是原型用的；點切換到每一種組合，網址跟著改，內容照做法與送簽前後', async () => {
  await open(OWNER_VIEW);
  await expect(page.locator('[data-slot="prototype-banner"]')).toContainText('切換是原型用的，正式頁沒有');
  await expect(ownerGroup('屋主看到的做法')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: '到簽約的文件項目' })).toBeVisible();
  await ownerPick('誰在看', '屋主（案件成員）');
  await expect(page).toHaveURL(/who=owner&way=1&phase=before/);
  // 做法一，送簽之前：沒有進度數字與文件項目清單，一句話說明其餘文件由主辦組織準備中
  await expect(page.getByText('其餘文件由主辦組織準備中。')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '到簽約的文件項目' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '填寫聯絡資料' })).toBeVisible();
  // 做法二：和業者相同的進度與文件狀態
  await ownerPick('屋主看到的做法', '做法二：和業者相同的進度與文件狀態');
  await expect(page).toHaveURL(/who=owner&way=2&phase=before/);
  await expect(page.getByRole('heading', { level: 2, name: '到簽約的文件項目' })).toBeVisible();
  // 送簽之後：做法一也看得到進度
  await ownerPick('屋主看到的做法', '做法一：只看步驟與輪到自己的事');
  await ownerPick('案件走到哪', '送簽之後');
  await expect(page).toHaveURL(/who=owner&way=1&phase=after/);
  await expect(page.getByRole('heading', { level: 2, name: '到簽約的文件項目' })).toBeVisible();
  // 輪到自己的事先再次確認，確認後只顯示結果，不寫入。兩件輪到自己的事各有自己的按鈕名稱（簽署合約、簽署確認書），讀螢幕的人分得出來
  await expect(page.getByRole('button', { name: '簽署確認書', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '簽署合約', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '確認', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '沒有寫入資料' })).toBeVisible();
  expectNoWrites();
  // 狀況：沒有輪到自己的事、載入失敗
  await ownerPick('狀況', '沒有輪到自己的事');
  await expect(page.getByText('目前沒有輪到你處理的事。')).toBeVisible();
  await ownerPick('狀況', '載入失敗');
  await expect(page.getByRole('alert').filter({ hasText: '案件讀取失敗' })).toBeVisible();
  expect((await overflowAt()).page).toBeLessThanOrEqual(0);
});

// ---- 屋主自租的合約文件頁與擬約頁（#1468） ----
// 截圖給人看：SHOTS_1468 有值時拍到那個資料夾（1280 寬、2 倍），沒有時拍到 e2e/screenshots/

const DOC = '/settings/design-system/prototypes/documents/case-11~lease.contract';
const DRAFT = `${DOC}/edit`;
const SHOTS = process.env.SHOTS_1468 ?? 'e2e/screenshots';
const shot = (name: string) => pageShot(page, { path: `${SHOTS}/${name}.png` });
const contractGroup = () => page.getByRole('radiogroup', { name: '切換合約狀態' });
const draftForm = () => page.getByRole('form', { name: /住宅租賃契約書（草稿）/ });
const checklist = () => page.getByRole('region', { name: '送簽前還差' });
const badge = () => page.locator('[data-slot="page-heading"] [data-slot="badge"]');
const axeOf = async () => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()).violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`));

test('屋主自租：從案件列表一路點到契約生效（列表、詳情、合約文件頁、擬約頁、送簽、等待簽名、生效）', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open();
  // 搜尋承租人找到這一件（屋主自租的住宅租賃案件）
  await page.getByRole('searchbox', { name: '搜尋物件、案件種類或當事人' }).fill('蔡宜庭');
  await expect(rows()).toHaveCount(1);
  await shot('01-case-list');
  await clickToUrl(page, rows().first().getByRole('link').first(), /\/cases\/case-11$/);
  await shot('02-case-detail');
  await clickToUrl(page, page.getByRole('link', { name: '住宅租賃契約書' }), /\/documents\/case-11~lease\.contract$/);
  await expect(badge()).toHaveText('草稿');
  await shot('03-doc-draft-missing');
  // 還差項目時按送簽：被擋下，列出缺的每一項，每一項連到擬約頁的那一欄
  await page.locator('[data-slot="page-actions"]').getByRole('button', { name: '送簽' }).click();
  await expect(page.getByRole('note').filter({ hasText: '還不能送簽' })).toContainText('3 項');
  // 清單只在「下一步」一份，焦點移到那裡
  await expect(page.getByRole('region', { name: '下一步' })).toBeFocused();
  await expect(page.getByRole('region', { name: '下一步' }).getByRole('listitem').getByRole('link')).toHaveText(['選簽署方式', '出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
  await shot('04-doc-send-blocked');
  // 繼續編輯：第一個可操作的項目是簽署方式
  await clickToUrl(page, page.getByRole('region', { name: '下一步' }).getByRole('link', { name: '繼續編輯' }), /\/edit\?contract=draft-missing/);
  await expect(draftForm().getByRole('radio').first()).toHaveAccessibleName('線上簽署');
  await shot('05-draft-unchosen');
  await draftForm().getByRole('radio', { name: '線上簽署' }).click();
  await expect(checklist()).toContainText('還沒記錄交付契約全文的日期');
  await draftForm().getByLabel('交付日').fill('2026-12-18');
  await draftForm().getByLabel('出租人聯絡電話').fill('0912-345-678');
  await draftForm().getByRole('radio', { name: '負責回復原狀' }).click();
  await expect(checklist()).toContainText('都填好了');
  await expect(page.locator('[data-slot="form-save-status"]')).toHaveText('已儲存', { timeout: 10_000 });
  await shot('06-draft-filled');
  await clickToUrl(page, page.getByRole('link', { name: '回合約文件頁' }), /contract=draft-ready/);
  await expect(page.getByRole('region', { name: '下一步' })).toContainText('可以送簽');
  await shot('07-doc-draft-ready');
  // 送簽：確認對話框寫明簽署人、順序、簽署方式與送簽後內容不能再改
  await page.locator('[data-slot="page-actions"]').getByRole('button', { name: '送簽' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('送簽後合約內容不能再修改');
  await expect(confirm.getByRole('definition')).toHaveText(['住宅租賃契約書', /線上簽署/, '1. 承租人 蔡宜庭2. 出租人 黃國華']);
  await expect(confirm).toContainText('線上簽署');
  await shot('08-doc-send-confirm');
  await clickToUrl(page, confirm.getByRole('button', { name: '確認送簽' }), /contract=awaiting-tenant/);
  await expect(badge()).toHaveText('待承租人簽');
  await expect(page.getByRole('note').filter({ hasText: '已送簽' })).toBeVisible();
  await shot('09-doc-awaiting-tenant');
  // 取得簽署連結：複製，回饋寫明是哪一位；畫面不顯示網址
  await page.getByRole('button', { name: '取得蔡宜庭的簽署連結' }).click();
  await expect(page.getByRole('note').filter({ hasText: '已複製蔡宜庭的簽署連結' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toMatch(/https?:\/\//);
  await shot('10-doc-sign-link-copied');
  await clickUntil(contractGroup().getByRole('radio', { name: '待出租人簽' }), contractGroup().getByRole('radio', { name: '待出租人簽', checked: true }));
  await expect(page.getByRole('region', { name: '簽署人' })).toContainText('2026-12-21 簽署');
  await shot('11-doc-awaiting-landlord');
  await clickUntil(contractGroup().getByRole('radio', { name: '已完成' }), contractGroup().getByRole('radio', { name: '已完成', checked: true }));
  await expect(page.getByRole('region', { name: '下一步' })).toContainText('契約生效');
  await shot('12-doc-completed');
  await clickToUrl(page, page.getByRole('region', { name: '下一步' }).getByRole('link', { name: '返回案件詳情' }), /\/cases\/case-11$/);
  expectNoWrites();
});

test('合約文件頁：七種合約狀態與七種狀況，1280 與 1440 寬不破版、無障礙檢查通過', async () => {
  const combos = [
    ...['draft-missing', 'draft-ready', 'awaiting-tenant', 'awaiting-landlord', 'completed', 'declined', 'voided'].map((c) => [`contract-${c}`, `contract=${c}`] as const),
    ...['empty', 'long', 'forbidden', 'missing', 'loading', 'error'].map((s) => [`state-${s}`, `state=${s}`] as const),
  ];
  for (const [name, query] of combos) {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await open(`${DOC}?${query}`);
      expect.soft((await overflowAt()).page, `${name} ${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
    }
    await shot(`doc-${name}`);
    expect.soft(await axeOf(), name).toEqual([]);
  }
  // 頁籤的內容也拍：簽署狀態與版本與歷程（資料很長時歷程很多筆）
  for (const tab of ['signing', 'history']) {
    await open(`${DOC}?contract=completed&state=long&tab=${tab}`);
    expect.soft((await overflowAt()).page, `long ${tab} 整頁橫向捲動`).toBeLessThanOrEqual(0);
    expect.soft((await overflowAt()).table, `long ${tab} 表格橫向捲動`).toBeLessThanOrEqual(0);
    await shot(`doc-long-tab-${tab}`);
    expect.soft(await axeOf(), tab).toEqual([]);
  }
});

test('合約文件頁：撤回先再次確認；已撤回看得到複製出來的新草稿，複製為新草稿是主要動作', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(`${DOC}?contract=awaiting-tenant&tab=signing`);
  await page.getByRole('region', { name: '撤回' }).getByRole('button', { name: '撤回' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('無法恢復');
  await shot('doc-void-confirm');
  await clickToUrl(page, page.getByRole('alertdialog').getByRole('button', { name: '撤回合約' }), /contract=voided/);
  await expect(badge()).toHaveText('已撤回');
  await expect(page.locator('[data-slot="page-actions"]').getByRole('button')).toHaveText(['複製為新草稿']);
  await page.getByRole('tab', { name: '版本與歷程' }).click();
  await expect(page.getByRole('region', { name: '撤回後複製的關係' })).toContainText('撤回後複製的新草稿');
  expectNoWrites();
});

test('擬約頁：還沒選、線上簽署、紙本簽署的「送簽前還差」各不相同，改選後已填的內容還在；按一項焦點移到那一欄', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(DRAFT);
  const items = () => checklist().getByRole('button');
  await expect(items()).toHaveText(['選簽署方式', '出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
  await draftForm().getByLabel('承租人聯絡電話').fill('0911-111-111');
  await draftForm().getByRole('radio', { name: '線上簽署' }).click();
  await expect(items()).toHaveText(['還沒記錄交付契約全文的日期', '出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
  await draftForm().getByRole('radio', { name: '紙本簽署' }).click();
  await expect(items()).toHaveText(['出租人聯絡電話還沒填', '室內裝修的返還方式還沒填']);
  await expect(draftForm().getByLabel('承租人聯絡電話')).toHaveValue('0911-111-111');
  await items().first().click();
  await expect(draftForm().getByLabel('出租人聯絡電話')).toBeFocused();
});

test('擬約頁：每一種狀況與簽署方式，1280 與 1440 寬不破版、無障礙檢查通過', async () => {
  const combos = [
    ...['normal', 'empty', 'long', 'invalid', 'half', 'deposit', 'short', 'property-gaps', 'save-failed', 'unsaved', 'forbidden', 'missing', 'loading', 'error'].map((s) => [`state-${s}`, s === 'normal' ? '' : `?state=${s}`] as const),
    ...['online', 'paper'].map((m) => [`method-${m}`, `?method=${m}`] as const),
  ];
  for (const [name, query] of combos) {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await open(`${DRAFT}${query}`);
      expect.soft((await overflowAt()).page, `${name} ${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
    }
    await shot(`draft-${name}`);
    expect.soft(await axeOf(), name).toEqual([]);
  }
});

test('擬約頁：押金超過二個月、租期少於三十日寫明原因並列進送簽前還差；有未存的內容時離開先確認', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(`${DRAFT}?state=deposit`);
  await expect(checklist()).toContainText('押金最高不得超過二個月租金的總額');
  await expect(draftForm().locator('#contract-draft-deposit-error')).toHaveText('押金最高不得超過二個月租金的總額');
  await open(`${DRAFT}?state=short`);
  await expect(checklist()).toContainText('租賃期間至少三十日');
  await open(`${DRAFT}?state=unsaved`);
  await expect(page.locator('[data-slot="form-save-status"]')).toHaveText('還沒儲存');
  await page.getByRole('link', { name: '回合約文件頁' }).click();
  await expect(page.getByRole('alertdialog', { name: '確定離開這一頁？' })).toBeVisible();
  await shot('draft-leave-confirm');
  await page.getByRole('button', { name: '繼續填寫' }).click();
  await open(`${DRAFT}?state=save-failed`);
  await expect(page.locator('[data-slot="form-save-status"]')).toContainText('儲存失敗');
  expectNoWrites();
});
