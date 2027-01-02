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
  // 退租中與結算中還沒結案，寫還要做的事（#1394 留言 8038653305：原本寫「案件已結束」是寫錯）
  ['退租中', '完成退租點交'],
  ['結算中', '在系統外完成結算後，到「系統外結算」記錄並結案'],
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
  // 切換頁籤時寫回網址（照詳情頁版型 DashboardDetailTemplate（src/components/reui/templates/）的 history.replaceState），重新整理後停在同一個頁籤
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

// ---- 簽名框編輯器（#1536）：合約編輯頁用的同一個元件，配示範合約與示範席位 ----

const SIGNATURE = '/settings/design-system/prototypes/signature-editor';
const SIGNATURE_SITUATIONS = ['normal', 'empty', 'long', 'overlap', 'stale', 'readonly', 'preview', 'loading', 'error', 'refresh'] as const;
type SignatureSituation = (typeof SIGNATURE_SITUATIONS)[number];
const pdfLoading = () => page.getByRole('progressbar', { name: '載入合約 PDF' });
const contractPage = (n: number) => page.getByRole('img', { name: `合約第 ${n} 頁`, exact: true });
const seatRow = (seat: string) => page.getByRole('list', { name: '每位簽署人的簽名框' }).getByRole('listitem').filter({ hasText: seat });
const editorButtons = () => page.getByRole('button', { name: /簽名框/ });
/** 框上寫的字，例如「出租人簽名」。唯讀時不是按鈕，所以用文字找。 */
const signatureBox = (seat: string) => page.getByText(`${seat}簽名`, { exact: true });

/** 開一種狀況。合約 PDF 在瀏覽器才讀，讀完之前沒有合約頁也不能操作，所以先等載入中消失。 */
const openSignature = async (state: SignatureSituation = 'normal') => {
  await open(state === 'normal' ? SIGNATURE : `${SIGNATURE}?state=${state}`);
  if (state === 'loading') return expect(pdfLoading()).toBeVisible();
  await expect(pdfLoading()).toHaveCount(0, { timeout: 60_000 });
  if (state !== 'error') await expect(contractPage(1)).toBeVisible();
};

/** 框在合約頁上的位置與大小（CSS 像素，相對合約頁的左上角），捲動不影響。框是合約頁圖片的兄弟元素。 */
const boxRect = (seat: string, scroll = false) =>
  signatureBox(seat).evaluate((element, toCenter) => {
    let box: Element = element;
    while (box.parentElement && !box.parentElement.querySelector(':scope > img')) box = box.parentElement;
    const sheet = box.parentElement;
    if (!sheet) throw new Error('框不在合約頁上');
    if (toCenter) box.scrollIntoView({ block: 'center', behavior: 'instant' });
    const [b, s] = [box.getBoundingClientRect(), sheet.getBoundingClientRect()];
    return { x: b.x - s.x - sheet.clientLeft, y: b.y - s.y - sheet.clientTop, w: b.width, h: b.height, screenX: b.x, screenY: b.y };
  }, scroll);

const mouseDrag = async (from: { x: number; y: number }, by: { x: number; y: number }) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 10 });
  await page.mouse.up();
};
/** 抓著框的上緣內側拖曳：避開中間的按鈕與邊上的縮放把手。 */
const dragBox = async (seat: string, by: { x: number; y: number }) => {
  const box = await boxRect(seat, true);
  await mouseDrag({ x: box.screenX + box.w / 2, y: box.screenY + 9 }, by);
};
/** 抓著右下角縮放。 */
const resizeBox = async (seat: string, by: { x: number; y: number }) => {
  const box = await boxRect(seat, true);
  await mouseDrag({ x: box.screenX + box.w + 3, y: box.screenY + box.h + 3 }, by);
};
/**
 * 內容比容器寬多少像素：工作區、卡片與合約頁的捲動框，取最大的。
 * 官方外框與卡片都是 overflow: hidden，內容太寬時被裁掉，不會撐寬整頁，所以量每一層容器自己的 scrollWidth，不量 document。
 */
const editorOverflow = () =>
  page.evaluate(() => {
    const workspace = document.querySelector('[data-official] [data-scroll-region="workspace"]');
    if (!workspace) throw new Error('找不到工作區');
    const sheets = Array.from(workspace.querySelectorAll('img[alt^="合約第"]')).map((img) => img.parentElement!.parentElement!);
    return Math.max(...[workspace, ...Array.from(workspace.querySelectorAll('[data-slot="card"]')), ...sheets].map((el) => el.scrollWidth - el.clientWidth));
  });
const expectNear = (actual: number, expected: number, tolerance: number, what: string) => expect(Math.abs(actual - expected), `${what}：量到 ${actual}，應為 ${expected}（誤差 ${tolerance} 以內）`).toBeLessThanOrEqual(tolerance);

test('簽名框編輯器：新增、拖曳、縮放、按鈕微調、刪除，每位簽署人的簽名框數跟著改，不寫入', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSignature();
  await expect(seatRow('出租人')).toContainText('1 個簽名框');
  await expect(seatRow('承租人')).toContainText('還沒有簽名框');

  await page.getByRole('button', { name: '新增承租人簽名框（第 1 頁）' }).click();
  await expect(signatureBox('承租人')).toBeVisible();
  await expect(seatRow('承租人')).toContainText('1 個簽名框');

  // 拖曳：放開時可能吸附到對齊線，所以容許 6 像素的吸附距離加 1 像素的捨入
  const start = await boxRect('出租人');
  await dragBox('出租人', { x: 60, y: 150 });
  const dragged = await boxRect('出租人');
  expectNear(dragged.x, start.x + 60, 7, '拖曳後的左緣');
  expectNear(dragged.y, start.y + 150, 7, '拖曳後的上緣');
  expectNear(dragged.w, start.w, 1, '拖曳不改寬度');
  expectNear(dragged.h, start.h, 1, '拖曳不改高度');

  // 縮放：左上角不動
  await resizeBox('出租人', { x: 40, y: 30 });
  const resized = await boxRect('出租人');
  expectNear(resized.w, dragged.w + 40, 2, '縮放後的寬度');
  expectNear(resized.h, dragged.h + 30, 2, '縮放後的高度');
  expectNear(resized.x, dragged.x, 1, '縮放不改左緣');
  expectNear(resized.y, dragged.y, 1, '縮放不改上緣');

  // 按鈕微調：每按一次 8 pt，合約頁 595.28 pt 畫成 680 像素，所以是 9.14 像素
  const STEP = 9.14;
  const nudges = [
    ['右移', 'x', STEP],
    ['左移', 'x', -STEP],
    ['下移', 'y', STEP],
    ['上移', 'y', -STEP],
    ['加寬', 'w', STEP],
    ['縮窄', 'w', -STEP],
    ['加高', 'h', STEP],
    ['縮短', 'h', -STEP],
  ] as const;
  await page.getByRole('button', { name: '出租人簽名', exact: true }).click();
  await expect(page.getByRole('button', { name: '出租人簽名', exact: true })).toHaveAttribute('aria-pressed', 'true');
  for (const [name, side, by] of nudges) {
    const before = await boxRect('出租人');
    await page.getByRole('button', { name: `出租人簽名框${name}`, exact: true }).click();
    const after = await boxRect('出租人');
    for (const key of ['x', 'y', 'w', 'h'] as const) expectNear(after[key], before[key] + (key === side ? by : 0), 1, `${name}之後的 ${key}`);
  }

  await page.getByRole('button', { name: '刪除出租人簽名框', exact: true }).click();
  await expect(signatureBox('出租人')).toHaveCount(0);
  await expect(seatRow('出租人')).toContainText('還沒有簽名框');
  await expect(seatRow('承租人')).toContainText('1 個簽名框');
  expectNoWrites();
});

test('簽名框編輯器：沒有簽名框時，清單寫每位簽署人都還沒有簽名框', async () => {
  await openSignature('empty');
  for (const seat of ['出租人', '承租人']) {
    await expect(seatRow(seat)).toContainText('還沒有簽名框');
    await expect(signatureBox(seat)).toHaveCount(0);
  }
});

test('簽名框編輯器：兩位簽署人的框重疊時有提示，移開後提示消失', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSignature('overlap');
  // Next 的路由宣告元素也是 role=alert：只取寫著重疊的那一個
  const warning = page.getByRole('alert').filter({ hasText: '甲乙簽名框重疊' });
  await expect(warning).toContainText('第 1 頁');
  await dragBox('承租人', { x: 0, y: 120 });
  await expect(warning).toHaveCount(0);
  await expect(signatureBox('承租人')).toBeVisible();
  expectNoWrites();
});

test('簽名框編輯器：不會被接受的框列出第幾頁與哪一位簽署人，刪除後清單少一項，焦點移到結果', async () => {
  await openSignature('stale');
  const list = (count: number) => page.getByRole('group', { name: `${count} 個簽名框要刪除才能送簽` });
  await expect(list(2).getByRole('listitem')).toHaveCount(2);
  await expect(list(2)).toContainText('承租人的簽名框在第 98 頁');
  await expect(list(2)).toContainText('第 1 頁執業人員的簽名框不是這份合約的簽署席位');

  await page.getByRole('button', { name: '刪除第 98 頁承租人的簽名框' }).click();
  await expect(list(1).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText('已刪除第 98 頁承租人的簽名框', { exact: true })).toBeFocused();

  await page.getByRole('button', { name: '刪除第 1 頁執業人員的簽名框' }).click();
  await expect(page.getByRole('group', { name: '要刪除才能送簽' })).toHaveCount(0);
  await expect(page.getByText('已刪除第 1 頁執業人員的簽名框', { exact: true })).toBeFocused();
  // 合法的框都還在
  for (const seat of ['出租人', '承租人']) await expect(seatRow(seat)).toContainText('1 個簽名框');
  expectNoWrites();
});

test('簽名框編輯器：唯讀時看得到框，沒有新增、微調、刪除，也拖不動', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSignature('readonly');
  for (const seat of ['出租人', '承租人']) await expect(signatureBox(seat)).toBeVisible();
  await expect(editorButtons()).toHaveCount(0);
  const before = await boxRect('出租人');
  await dragBox('出租人', { x: 60, y: 150 });
  await resizeBox('出租人', { x: 40, y: 30 });
  const after = await boxRect('出租人');
  for (const key of ['x', 'y', 'w', 'h'] as const) expectNear(after[key], before[key], 0.5, `唯讀的框拖曳與縮放之後的 ${key}`);
  expectNoWrites();
});

test('簽名框編輯器：還沒選簽署方式時只有合約 PDF；載入中與讀取失敗各有說明', async () => {
  await openSignature('preview');
  for (const seat of ['出租人', '承租人']) await expect(signatureBox(seat)).toHaveCount(0);
  await expect(editorButtons()).toHaveCount(0);
  await expect(page.getByRole('list', { name: '每位簽署人的簽名框' })).toHaveCount(0);

  await openSignature('loading');
  await expect(pdfLoading()).toHaveCount(1);
  await expect(contractPage(1)).toHaveCount(0);

  const missing = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/sample-contract/missing'));
  await openSignature('error');
  expect((await missing).status()).toBe(404);
  const failure = page.getByRole('alert').filter({ hasText: '合約預覽讀不到' });
  await expect(failure).toBeVisible();
  await expect(failure.getByRole('button', { name: '重新讀取', exact: true })).toBeVisible();
  // 只有中文說明：沒有網址與英文原文
  await expect(failure).not.toContainText(/https?:|\/api\/|[A-Za-z]{4,}/);
  await expect(contractPage(1)).toHaveCount(0);
});

test('簽名框編輯器：讀取失敗後按重新讀取，仍失敗就維持說明，讀得到就顯示合約，簽署人清單的簽名框數不變', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  let working = false;
  let hits = 0;
  const sample = await page.request.get('/api/settings/design-system/sample-contract');
  const body = await sample.body();
  await page.route('**/sample-contract/missing*', (route) => {
    hits += 1;
    return working ? route.fulfill({ status: 200, contentType: 'application/pdf', body }) : route.fulfill({ status: 404, body: 'Not Found' });
  });
  await openSignature('error');
  const failure = page.getByRole('alert').filter({ hasText: '合約預覽讀不到' });
  await expect(failure).toBeVisible();
  await expect(seatRow('出租人')).toContainText('1 個簽名框');

  // 仍然讀不到：說明留著，沒有跳去別處，也不重新載入整頁
  const before = hits;
  await failure.getByRole('button', { name: '重新讀取', exact: true }).click();
  await expect.poll(() => hits).toBeGreaterThan(before);
  await expect(failure).toBeVisible();
  await expect(failure.getByRole('button', { name: '重新讀取', exact: true })).toBeVisible();
  await expect(seatRow('出租人')).toContainText('1 個簽名框');

  // 讀得到：顯示合約，還沒存的簽名框都在
  working = true;
  await failure.getByRole('button', { name: '重新讀取', exact: true }).click();
  await expect(contractPage(1)).toBeVisible({ timeout: 60_000 });
  await expect(failure).toHaveCount(0);
  await expect(signatureBox('出租人')).toBeVisible();
  await expect(seatRow('出租人')).toContainText('1 個簽名框');
  // 按鈕不見了，焦點移到結果文字，不是回到頁首
  await expect(page.getByText('合約已重新讀取', { exact: true })).toBeFocused();
  expectNoWrites();
});

test('簽名框編輯器：讀取失敗時焦點在重新讀取上才移焦點；焦點已在別處就不搶', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const sample = await page.request.get('/api/settings/design-system/sample-contract');
  const body = await sample.body();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  let working = false;
  await page.route('**/sample-contract/missing*', async (route) => {
    if (!working) return route.fulfill({ status: 404, body: 'Not Found' });
    held = true;
    await gate;
    return route.fulfill({ status: 200, contentType: 'application/pdf', body });
  });
  await openSignature('error');
  const failure = page.getByRole('alert').filter({ hasText: '合約預覽讀不到' });
  working = true;
  await failure.getByRole('button', { name: '重新讀取', exact: true }).click();
  await expect.poll(() => held).toBe(true);
  // 讀取中：說明與按鈕還在，按鈕仍有焦點；使用者把焦點移去別處
  await expect(failure.getByRole('button', { name: '重新讀取中…', exact: true })).toBeFocused();
  const elsewhere = page.getByRole('radio', { name: '沒有簽名框', exact: true });
  await elsewhere.focus();
  release();
  await expect(contractPage(1)).toBeVisible({ timeout: 60_000 });
  // 焦點沒被搶；結果文字照寫（同一個來源讀成功了），只是不移焦點
  await expect(elsewhere).toBeFocused();
  await expect(page.getByText('合約已重新讀取', { exact: true })).toBeVisible();
  expectNoWrites();
});

test('簽名框編輯器：預覽沒有更新時留著舊合約；重新讀取成功後焦點到結果文字，之後換來源讀完不搶輸入中的焦點', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const sample = await page.request.get('/api/settings/design-system/sample-contract');
  const body = await sample.body();
  let working = false;
  let hits = 0;
  await page.route('**/sample-contract/missing*', (route) => {
    hits += 1;
    return working ? route.fulfill({ status: 200, contentType: 'application/pdf', body }) : route.fulfill({ status: 404, body: 'Not Found' });
  });
  await openSignature('refresh');
  const changeSource = page.getByRole('button', { name: '換一份合約', exact: true });
  const reload = page.getByRole('button', { name: '重新讀取', exact: true });

  // 換成讀不到的合約：舊的預覽留著，說明沒有更新，可以重新讀取
  await changeSource.click();
  await expect(page.getByText('預覽沒有更新，畫面上是上一次讀到的合約。', { exact: true })).toBeVisible();
  await expect(contractPage(1)).toBeVisible();
  await expect(reload).toBeVisible();

  // 重新讀取成功：按鈕消失，焦點落在結果文字
  working = true;
  await reload.click();
  await expect(page.getByText('合約已重新讀取', { exact: true })).toBeFocused();
  await expect(reload).toHaveCount(0);

  // 之後換來源（像合約頁存檔後換網址）：焦點在別處就不動，結果文字也不留著
  const typing = page.getByRole('radio', { name: '沒有簽名框', exact: true });
  await typing.focus();
  const before = hits;
  await changeSource.evaluate((button) => (button as HTMLButtonElement).click());
  await expect.poll(() => hits).toBeGreaterThan(before);
  await expect(page.getByText('預覽更新中…')).toHaveCount(0);
  await expect(typing).toBeFocused();
  await expect(page.getByText('合約已重新讀取')).toHaveCount(0);
  expectNoWrites();
});

test('簽名框編輯器：「已刪除…」在新增簽名框之後清掉', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSignature();
  await page.getByRole('button', { name: '刪除出租人簽名框', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('已刪除出租人簽名框', { exact: true })).toBeFocused();
  await page.getByRole('button', { name: '新增承租人簽名框（第 1 頁）' }).click();
  await expect(signatureBox('承租人')).toBeVisible();
  await expect(page.getByText('已刪除出租人簽名框')).toHaveCount(0);
  expectNoWrites();
});

test('簽名框編輯器：簽署人清單的每一列之間有 1px 分隔線，顏色和上下緣相同', async () => {
  await openSignature();
  const lines = await page.evaluate(() => {
    const list = document.querySelector('ul[aria-label="每位簽署人的簽名框"]')!;
    const rows = Array.from(list.children).map((row) => getComputedStyle(row));
    const own = getComputedStyle(list);
    return { top: own.borderTopWidth, bottom: own.borderBottomWidth, edge: own.borderTopColor, first: rows[0].borderTopWidth, second: rows[1].borderTopWidth, secondColor: rows[1].borderTopColor };
  });
  expect(lines).toEqual({ top: '1px', bottom: '1px', edge: lines.edge, first: '0px', second: '1px', secondColor: lines.edge });
});

test('簽名框編輯器：用鍵盤刪除合約頁面上的簽名框，焦點留在同一頁並讀出結果', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSignature();
  const remove = page.getByRole('button', { name: '刪除出租人簽名框', exact: true });
  await remove.focus();
  await page.keyboard.press('Enter');
  const result = page.getByText('已刪除出租人簽名框', { exact: true });
  await expect(result).toBeFocused();
  await expect(signatureBox('出租人')).toHaveCount(0);
  // 結果文字和被刪的框在同一頁：同一個頁面區塊裡也有那一頁的合約圖
  await expect(page.locator('div:has(> p:focus)').locator('img[alt="合約第 1 頁"]')).toHaveCount(1);
  await expect(seatRow('出租人')).toContainText('還沒有簽名框');
  expectNoWrites();
});

for (const state of SIGNATURE_SITUATIONS) {
  test(`簽名框編輯器（${state}）：1280 與 1440 寬不破版、無障礙檢查通過`, async () => {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await openSignature(state);
      expect.soft(await editorOverflow(), `${width} 寬時內容超出容器`).toBeLessThanOrEqual(0);
    }
    // 資料很長：前四頁每位簽署人各三個框都畫得出來，沒有一個被當成要刪除的框
    if (state === 'long') {
      await expect(contractPage(4)).toBeVisible();
      for (const seat of ['出租人', '承租人']) await expect(seatRow(seat)).toContainText('12 個簽名框');
      await expect(page.getByRole('group', { name: '要刪除才能送簽' })).toHaveCount(0);
    }
    // 合約有很多頁，整頁的 2 倍截圖可能太高而拍不完整：只拍上面的清單、提示與第一頁
    await page.setViewportSize({ width: 1280, height: 2000 });
    await pageShot(page, { path: `e2e/screenshots/design-system-prototype-signature-editor-${state}.png`, fullPage: false });
    await page.setViewportSize({ width: 1280, height: 800 });
    expect(await axeViolations(page)).toEqual([]);
  });
}

// ---- 紙本簽署確認頁（#1537）：簽署人用手機看的整頁，沒有後台的側欄與頁首 ----

const PAPER = '/settings/design-system/prototypes/paper-confirm';
const PAPER_SITUATIONS = ['normal', 'no-address', 'long', 'loading', 'invalid', 'failed', 'submit-failed', 'stale'] as const;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
const paperOpen = async (state: (typeof PAPER_SITUATIONS)[number] = 'normal') => {
  await page.goto(state === 'normal' ? PAPER : `${PAPER}?state=${state}`);
  await expect(page.locator('[data-slot="prototype-standalone"] [data-slot="prototype-banner"]')).toContainText('原型，假資料');
};
const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const focusedText = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
/** 簽署人內容裡每個可以點的元素的高度（核取方塊看包住它的整列標籤）。 */
const targetHeights = () =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-slot="prototype-standalone"] main :is(button, a[href], [role="checkbox"], textarea)'))
      .filter((el) => el.getBoundingClientRect().height > 1)
      .map((el) => {
        const box = el.getAttribute('role') === 'checkbox' ? (el.closest('label') ?? el) : el;
        return { name: (box.textContent ?? '').trim().slice(0, 16), height: box.getBoundingClientRect().height };
      }),
  );

for (const state of PAPER_SITUATIONS) {
  test(`紙本簽署確認頁（${state}）：375 與 1280 寬沒有橫向捲動，沒有後台外框，點擊目標至少 44px，無障礙檢查通過`, async () => {
    for (const viewport of [PHONE, DESKTOP]) {
      await page.setViewportSize(viewport);
      await paperOpen(state);
      expect.soft(await pageOverflow(), `${viewport.width} 寬出現橫向捲動`).toBeLessThanOrEqual(0);
      await expect(page.locator('[data-sidebar], [data-slot="shell-header"]')).toHaveCount(0);
      for (const t of await targetHeights()) expect.soft(t.height, `「${t.name}」`).toBeGreaterThanOrEqual(44);
    }
    await page.setViewportSize(DESKTOP);
    expect(await axeViolations(page)).toEqual([]);
    expectNoWrites();
  });
}

test('紙本簽署確認頁：只用鍵盤走完確認與否認，換步驟後焦點在新標題，送出中不能重複送出', async () => {
  await page.setViewportSize(PHONE);
  await paperOpen();
  const ack = page.getByRole('checkbox', { name: '我已閱讀個人資料告知' });
  await ack.focus();
  await page.keyboard.press('Space');
  await expect(ack).toBeChecked();
  const confirm = page.getByRole('button', { name: '這是我簽的契約' });
  await confirm.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
  const submit = page.getByRole('button', { name: '送出確認' });
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(submit).toBeDisabled();
  await expect(page.getByRole('button', { name: '回上一步' })).toBeDisabled();
  await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toBeFocused();
  // 否認：原因欄、回上一步、送出
  await paperOpen();
  await ack.focus();
  await page.keyboard.press('Space');
  await page.getByRole('button', { name: '我沒有簽這份契約' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '再確認一次' })).toBeFocused();
  await page.getByLabel('原因（選填，200 字以內）').fill('不是我簽的');
  await page.getByRole('button', { name: '送出否認' }).click();
  await expect(page.getByRole('heading', { name: '已記錄你的否認' })).toBeFocused();
  expect(await focusedText()).toBe('已記錄你的否認');
  expectNoWrites();
});

test('紙本簽署確認頁：沒有勾選的核取方塊在白底與淺灰底都有 3:1 的邊框，勾選、錯誤、焦點、停用的樣子不同於它（#1635）', async () => {
  await page.setViewportSize(PHONE);
  await paperOpen();
  const ack = page.getByRole('checkbox', { name: '我已閱讀個人資料告知' });
  /** 把任何 CSS 顏色（oklch 等）換成 sRGB，再算 WCAG 相對亮度。 */
  const luminanceOf = (color: string) =>
    page.evaluate((value) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.fillStyle = value;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      const lin = (c: number) => ((c / 255) <= 0.04045 ? c / 255 / 12.92 : (((c / 255) + 0.055) / 1.055) ** 2.4);
      return a === 0 ? -1 : 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    }, color);
  const contrastOf = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const borderOf = () => ack.evaluate((el) => ({ width: getComputedStyle(el).borderTopWidth, color: getComputedStyle(el).borderTopColor, style: getComputedStyle(el).borderTopStyle }));
  const token = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

  // 沒有勾選：邊框看得到，對白底與淺灰底至少 3:1
  const idle = await borderOf();
  expect(idle.style).toBe('solid');
  expect(parseFloat(idle.width)).toBeGreaterThanOrEqual(1);
  const idleLum = await luminanceOf(idle.color);
  expect(idleLum, '邊框不得是透明').toBeGreaterThanOrEqual(0);
  for (const surface of ['--background', '--muted', '--sidebar']) {
    expect(contrastOf(idleLum, await luminanceOf(await token(surface))), `對 ${surface}`).toBeGreaterThanOrEqual(3);
  }
  // 輸入框、下拉選單用的 --input 沒有被加深
  expect(await luminanceOf(await token('--input'))).toBeCloseTo(await luminanceOf('oklch(0.922 0 0)'), 4);

  // 勾選：邊框是主色
  await ack.click();
  await expect(ack).toBeChecked();
  expect((await borderOf()).color).not.toBe(idle.color);
  expect(await luminanceOf((await borderOf()).color)).toBeCloseTo(await luminanceOf(await token('--primary')), 3);
  await ack.click();
  await expect(ack).not.toBeChecked();
  expect((await borderOf()).color).toBe(idle.color);

  // 錯誤：邊框是錯誤色
  await ack.evaluate((el) => el.setAttribute('aria-invalid', 'true'));
  expect(await luminanceOf((await borderOf()).color)).toBeCloseTo(await luminanceOf(await token('--destructive')), 3);
  await ack.evaluate((el) => el.removeAttribute('aria-invalid'));

  // 停用：邊框不是這個值（官方的停用樣子：半透明、沒有邊框）
  await ack.evaluate((el) => el.setAttribute('disabled', ''));
  expect((await borderOf()).color).not.toBe(idle.color);
  await ack.evaluate((el) => el.removeAttribute('disabled'));

  // 鍵盤焦點：邊框是焦點色
  await page.keyboard.press('Tab');
  await ack.focus();
  await expect(ack).toBeFocused();
  expect(await luminanceOf((await borderOf()).color)).toBeCloseTo(await luminanceOf(await token('--ring')), 3);
  expectNoWrites();
});

test('紙本簽署確認頁：送出失敗保留選擇與原因，再按一次成功；內容已更新要重新整理才回到開頭', async () => {
  await paperOpen('submit-failed');
  await page.getByRole('checkbox', { name: '我已閱讀個人資料告知' }).click();
  await page.getByRole('button', { name: '我沒有簽這份契約' }).click();
  await page.getByLabel('原因（選填，200 字以內）').fill('我沒簽');
  await page.getByRole('button', { name: '送出否認' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '處理時發生錯誤，請稍後再按一次' })).toBeVisible();
  await expect(page.getByLabel('原因（選填，200 字以內）')).toHaveValue('我沒簽');
  await page.getByRole('button', { name: '送出否認' }).click();
  await expect(page.getByRole('heading', { name: '已記錄你的否認' })).toBeVisible();

  await paperOpen('stale');
  await page.getByRole('checkbox', { name: '我已閱讀個人資料告知' }).click();
  await page.getByRole('button', { name: '這是我簽的契約' }).click();
  await page.getByRole('button', { name: '送出確認' }).click();
  await expect(page.getByRole('alert').filter({ hasText: '個資告知已更新' })).toBeVisible();
  await page.getByRole('button', { name: '重新整理頁面' }).click();
  await expect(page.getByRole('checkbox', { name: '我已閱讀個人資料告知' })).not.toBeChecked();
  expectNoWrites();
});

test('紙本簽署確認頁：原因欄 Enter 是換行並顯示字數；送出失敗後焦點回到送出鈕，鍵盤直接再送一次成功', async () => {
  await page.setViewportSize(PHONE);
  await paperOpen('submit-failed');
  await page.getByRole('checkbox', { name: '我已閱讀個人資料告知' }).click();
  await page.getByRole('button', { name: '我沒有簽這份契約' }).click();
  const reason = page.getByLabel('原因（選填，200 字以內）');
  await expect(page.getByText('0 / 200')).toBeVisible();
  await reason.focus();
  await page.keyboard.type('第一行');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二行');
  // Enter 是換行，沒有送出
  await expect(reason).toHaveValue('第一行\n第二行');
  await expect(page.getByRole('heading', { name: '再確認一次' })).toBeVisible();
  await expect(page.getByText('7 / 200')).toBeVisible();
  const submit = page.getByRole('button', { name: '送出否認' });
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: '處理時發生錯誤，請稍後再按一次' })).toBeVisible();
  // 原因欄沒有錯，不指向送出錯誤；送出鈕指向它
  await expect(reason).not.toHaveAttribute('aria-describedby', /paper-confirm-error/);
  await expect(submit).toHaveAttribute('aria-describedby', 'paper-confirm-error');
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '已記錄你的否認' })).toBeFocused();
  expectNoWrites();
});

test('紙本簽署確認頁：走完之後再按一次目前的狀況就回到開頭，不必切到別的狀況', async () => {
  await paperOpen();
  await page.getByRole('checkbox', { name: '我已閱讀個人資料告知' }).click();
  await page.getByRole('button', { name: '這是我簽的契約' }).click();
  await page.getByRole('button', { name: '送出確認' }).click();
  await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toBeVisible();
  await page.getByRole('radio', { name: '可以確認' }).click();
  await expect(page.getByRole('checkbox', { name: '我已閱讀個人資料告知' })).not.toBeChecked();
  await expect(page.getByRole('heading', { name: '已記錄你的確認' })).toHaveCount(0);
  expectNoWrites();
});

/* 資產主頁與賣掉這棟（#1709）：排法與數字照使用者 2026-12-29 看過的「兩頁樣本」。數字的比對在 src/lib/design-system/prototype-asset/pages.test.ts，這裡看操作與版面 */

const ASSET_HOME = '/settings/design-system/prototypes/asset-home';
const ASSET_SALE = '/settings/design-system/prototypes/asset-sale';
/** 剛做完的結果。Next 的路由宣告元素也是 role=status／alert，所以用原型自己的標記。 */
const assetResult = () => page.locator('[data-result]');
const popup = () => page.locator('[role="dialog"], [role="alertdialog"]');

/** 前面的測試會留下手機寬度；窄寬時官方麵包屑不顯示上一層。會換寬度的測試之後都要自己設回桌機寬度 */
const assetOpen = async (path: string) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(path);
};

test('資產主頁：鍵盤記下一件待辦，焦點到結果，數字跟著變；改回來之後回到原樣', async () => {
  await assetOpen(`${ASSET_HOME}?start=managed`);
  const act = page.getByRole('button', { name: /^記下收到/ }).first();
  await expect(act).toBeVisible();
  await expect(async () => {
    if (await popup().isVisible()) return;
    await act.focus();
    await page.keyboard.press('Enter');
    await expect(popup()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 40_000 });
  const send = popup().getByRole('button').last();
  await send.focus();
  await page.keyboard.press('Enter');
  await expect(assetResult()).toContainText('待辦從 1 件變成都辦好了');
  await expect(assetResult()).toBeFocused();
  await expect(page.getByText('現在沒有待辦。')).toBeVisible();
  await page.getByRole('button', { name: '記錯了，改回來' }).press('Enter');
  await expect(assetResult()).toContainText('改回來了，剛才那一筆不算。');
  await expect(act).toBeVisible();
  expectNoWrites();
});

test('資產主頁：到賣掉這棟再回來是同一棟；已過戶時不能再賣', async () => {
  await assetOpen(`${ASSET_HOME}?start=managed`);
  await clickToUrl(page, page.getByRole('link', { name: '賣掉這棟' }), /asset-sale\?start=managed/);
  await expect(page.getByRole('heading', { level: 1, name: '賣掉這棟' })).toBeVisible();
  await clickToUrl(page, page.locator('[data-slot="breadcrumb"]').getByRole('link', { name: '四層透天' }), /asset-home\?start=managed/);
  await assetOpen(`${ASSET_HOME}?start=sold`);
  await expect(page.getByRole('link', { name: '賣掉這棟' })).toHaveCount(0);
  expectNoWrites();
});

test('賣掉這棟：押金表格的金額和表頭靠同一條右緣；結果提示排在內容裡，不蓋住東西', async () => {
  await assetOpen(`${ASSET_SALE}?start=waiting&tab=deposits`);
  const right = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[role="tabpanel"][data-state="active"] tr')).map((row) => {
      const range = document.createRange();
      range.selectNodeContents(row.lastElementChild!);
      return Math.round(range.getBoundingClientRect().right);
    }),
  );
  expect(right.length).toBeGreaterThan(2);
  expect(new Set(right).size, right.join()).toBe(1);
  await clickUntil(page.getByRole('button', { name: /^記下搬走/ }).first(), popup());
  await popup().getByRole('button').last().click();
  await expect(assetResult()).toBeVisible();
  expect(await assetResult().evaluate((el) => ['fixed', 'sticky', 'absolute'].includes(getComputedStyle(el).position))).toBe(false);
  expectNoWrites();
});

/* 現金帳、記一筆、文件、正在辦的事（#1834）：和資產主頁同一份假資料。數字的比對在 prototype-asset/daily.test.ts，這裡看操作、焦點與版面 */

const ASSET_MONEY = '/settings/design-system/prototypes/asset-money';
const ASSET_ENTRY = '/settings/design-system/prototypes/asset-entry';
const ASSET_DOCS = '/settings/design-system/prototypes/asset-docs';
const ASSET_MATTERS = '/settings/design-system/prototypes/asset-matters';
const figureOf = async () => (await page.locator('main').innerText()).match(/([\d,]+)\s元/)?.[1];
const pickOption = async (label: string, option: string) => {
  const list = page.getByRole('listbox');
  await clickUntil(page.getByRole('combobox', { name: label }), list);
  await list.getByRole('option', { name: option, exact: true }).click();
  await expect(list).toHaveCount(0);
};
const crumb = (name: string) => page.locator('[data-slot="breadcrumb"]').getByRole('link', { name });
const moneyRow = (text: string) => page.locator('[data-name="all"] tbody tr').filter({ hasText: text });

test('記一筆：滑鼠記支出並附單據，現金帳、主頁與文件一起變；修正與改回來都接得到', async () => {
  await assetOpen(`${ASSET_HOME}?start=managed`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const before = await figureOf();
  await assetOpen(`${ASSET_MONEY}?start=managed`);
  expect(await figureOf()).toBe(before);
  await clickToUrl(page, page.getByRole('link', { name: '記一筆' }), /asset-entry\?start=managed/);
  await page.getByRole('textbox', { name: '金額（元）' }).fill('12,000');
  await pickOption('類別', '持有的支出');
  await page.getByRole('textbox', { name: '說明（選填）' }).fill('換大門鎖');
  await page.getByLabel('單據（選填）').setInputFiles({ name: '門鎖單據.pdf', mimeType: 'application/pdf', buffer: Buffer.from('demo') });
  await clickToUrl(page, page.getByRole('button', { name: '記下來' }), /asset-money\?start=managed/);
  await expect(assetResult()).toContainText('記好了：換大門鎖');
  await expect(assetResult()).toBeFocused();
  await expect(moneyRow('換大門鎖')).toHaveCount(1);
  const after = await figureOf();
  expect(Number(before!.replaceAll(',', '')) - Number(after!.replaceAll(',', ''))).toBe(12000);

  // 修正：同一張表單，存好回到現金帳
  await clickToUrl(page, page.getByRole('link', { name: '修正：換大門鎖' }), /asset-entry\?.*fix=/);
  await expect(page.getByRole('textbox', { name: '金額（元）' })).toHaveValue('12000');
  await page.getByRole('textbox', { name: '金額（元）' }).fill('2000');
  await clickToUrl(page, page.getByRole('button', { name: '存好修正' }), /asset-money/);
  await expect(assetResult()).toContainText('修正好了');
  await expect(moneyRow('換大門鎖')).toHaveCount(3);
  await page.getByRole('button', { name: '記錯了，改回來' }).click();
  await expect(moneyRow('換大門鎖')).toHaveCount(1);
  expect(await figureOf()).toBe(after);

  // 走頁內的連結，資料才留著：主頁的數字與文件頁都看得到
  await clickToUrl(page, crumb('四層透天'), /asset-home/);
  expect(await figureOf()).toBe(after);
  await clickUntil(page.getByRole('tab', { name: /^文件/ }), page.getByRole('link', { name: /^看全部/ }));
  await clickToUrl(page, page.getByRole('link', { name: /^看全部/ }), /asset-docs/);
  await expect(page.getByRole('row').filter({ hasText: '換大門鎖' })).toHaveCount(1);
  expectNoWrites();
});

test('記一筆：只用鍵盤記收入；沒填完時焦點到第一個錯的欄位；存好後可以改回來', async () => {
  await assetOpen(`${ASSET_ENTRY}?start=managed`);
  const amountBox = page.getByRole('textbox', { name: '金額（元）' });
  await expect(async () => {
    await page.getByRole('button', { name: '記下來' }).press('Enter');
    await expect(amountBox).toHaveAttribute('aria-invalid', 'true', { timeout: 3_000 });
  }).toPass({ timeout: 40_000 });
  await expect(amountBox).toBeFocused();
  await page.keyboard.type('5000');
  const list = page.getByRole('listbox');
  for (const [label, option] of [['收到還是付出', '收到'], ['類別', '持有的收入']] as const) {
    await page.getByRole('combobox', { name: label }).press('Enter');
    await expect(list).toBeVisible();
    await expect(async () => {
      if (!(await list.getByRole('option', { name: option, exact: true }).evaluate((el) => el === document.activeElement))) await page.keyboard.press('ArrowDown');
      await expect(list.getByRole('option', { name: option, exact: true })).toBeFocused({ timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press('Enter');
    await expect(list).toHaveCount(0);
  }
  await page.getByRole('textbox', { name: '說明（選填）' }).focus();
  await page.keyboard.type('保險理賠');
  await page.getByRole('button', { name: '記下來' }).press('Enter');
  await expect(page).toHaveURL(/asset-money/);
  await expect(assetResult()).toContainText('記好了：保險理賠');
  await expect(assetResult()).toBeFocused();
  await page.getByRole('button', { name: '記錯了，改回來' }).press('Enter');
  await expect(assetResult()).toContainText('改回來了');
  await expect(moneyRow('保險理賠')).toHaveCount(0);
  expectNoWrites();
});

test('文件：鍵盤放一份文件，列在最上面；再拿掉', async () => {
  await assetOpen(`${ASSET_DOCS}?start=managed`);
  const put = page.getByRole('button', { name: '放一份文件' });
  await expect(async () => {
    if (!(await popup().isVisible())) await put.press('Enter');
    await expect(popup()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 40_000 });
  await popup().getByRole('textbox').first().fill('火險保單');
  await popup().locator('input[type="file"]').setInputFiles({ name: '火險保單.pdf', mimeType: 'application/pdf', buffer: Buffer.from('demo') });
  await popup().getByRole('button', { name: '放好' }).press('Enter');
  await expect(assetResult()).toContainText('「火險保單」放好了');
  await expect(assetResult()).toBeFocused();
  await expect(page.locator('[data-name="all"] tbody tr').first()).toContainText('火險保單');
  await page.getByRole('button', { name: '記錯了，改回來' }).press('Enter');
  await expect(page.getByRole('row').filter({ hasText: '火險保單' })).toHaveCount(0);
  expectNoWrites();
});

/** 鍵盤：焦點放上去按 Enter，直到對話框打開。 */
const openByKey = async (button: import('@playwright/test').Locator) => {
  await expect(async () => {
    if (!(await popup().isVisible())) await button.press('Enter');
    await expect(popup()).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 40_000 });
};
/** 頁首「其他」裡的「改回之前記的」。 */
const openTakeBack = async (key = false) => {
  const more = page.locator('main').getByRole('button', { name: /^其他：/ }).first();
  const item = page.getByRole('menuitem', { name: '改回之前記的' });
  if (key) {
    await more.press('Enter');
    await item.press('Enter');
  } else {
    await clickUntil(more, item);
    await item.click();
  }
  await expect(popup()).toContainText('要改回哪一件？');
};

test('同一筆賣價：先在現金帳記過，再記簽約與過戶，只算一次，兩列都看得到', async () => {
  await assetOpen(`${ASSET_ENTRY}?start=managed`);
  await page.getByRole('textbox', { name: '金額（元）' }).fill('46,800,000');
  await pickOption('收到還是付出', '收到');
  await pickOption('類別', '賣出');
  await page.getByRole('textbox', { name: '說明（選填）' }).fill('賣價');
  await clickToUrl(page, page.getByRole('button', { name: '記下來' }), /asset-money\?start=managed/);
  const left = await figureOf();
  await clickToUrl(page, crumb('四層透天'), /asset-home/);
  await clickToUrl(page, page.getByRole('link', { name: '賣掉這棟' }), /asset-sale/);
  await clickUntil(page.getByRole('button', { name: '記下簽了買賣合約' }), popup());
  await expect(popup().getByRole('textbox', { name: /賣價/ })).toHaveValue(/46,?800,?000/);
  await expect(popup()).toContainText('現金帳記過 46,800,000');
  await popup().getByRole('button', { name: '記下來' }).click();
  await expect(assetResult()).toContainText('簽了買賣合約');
  await openByKey(page.getByRole('button', { name: '記下過戶' }).first());
  await popup().getByRole('button', { name: '記下過戶' }).press('Enter');
  await expect(assetResult()).toContainText('所有權移轉登記');
  await clickToUrl(page, crumb('四層透天'), /asset-home/);
  await clickUntil(page.getByRole('tab', { name: /^現金帳/ }), page.getByRole('link', { name: /^收入$/ }));
  await clickToUrl(page, page.getByRole('link', { name: /^收入$/ }), /asset-money\?.*tab=in/);
  expect(await figureOf()).toBe(left);
  await expect(page.locator('main')).not.toContainText('93,600,000');
  await clickUntil(page.getByRole('tab', { name: /^每一筆/ }), moneyRow('同一筆，只算一次'));
  await expect(moneyRow('賣價')).toHaveCount(2);
  expectNoWrites();
});

test('撤回的路：拿掉一筆、換頁放了別的文件，回來仍能只還原那一件（滑鼠）', async () => {
  await assetOpen(`${ASSET_MONEY}?start=managed`);
  const before = await figureOf();
  await clickUntil(page.getByRole('button', { name: /^看全部/ }), moneyRow('房屋稅').first());
  const row = moneyRow('房屋稅').filter({ has: page.getByRole('button', { name: /^其他/ }) }).first();
  await clickUntil(row.getByRole('button', { name: /^其他/ }), page.getByRole('menuitem', { name: '拿掉這一筆' }));
  await page.getByRole('menuitem', { name: '拿掉這一筆' }).click();
  await popup().getByRole('button', { name: '拿掉這一筆' }).click();
  await expect(assetResult()).toContainText('拿掉了');
  expect(await figureOf()).not.toBe(before);
  await clickToUrl(page, crumb('四層透天'), /asset-home/);
  await clickUntil(page.getByRole('tab', { name: /^文件/ }), page.getByRole('link', { name: /^看全部/ }));
  await clickToUrl(page, page.getByRole('link', { name: /^看全部/ }), /asset-docs/);
  await clickUntil(page.getByRole('button', { name: '放一份文件' }), popup());
  await popup().getByRole('textbox').first().fill('火險保單');
  await popup().locator('input[type="file"]').setInputFiles({ name: '火險保單.pdf', mimeType: 'application/pdf', buffer: Buffer.from('demo') });
  await popup().getByRole('button', { name: '放好' }).click();
  await expect(assetResult()).toContainText('「火險保單」放好了');
  await clickToUrl(page, crumb('四層透天'), /asset-home/);
  await clickUntil(page.getByRole('tab', { name: /^現金帳/ }), page.getByRole('link', { name: /^收入$/ }));
  await clickToUrl(page, page.getByRole('link', { name: /^收入$/ }), /asset-money/);
  await page.getByRole('tab', { name: /^每一筆/ }).click();
  await clickUntil(page.getByRole('button', { name: /^看全部/ }), moneyRow('房屋稅').first());
  await clickUntil(page.getByRole('button', { name: /^改回來：房屋稅/ }), popup());
  await popup().getByRole('button', { name: '改回來' }).click();
  await expect(assetResult()).toContainText('改回來了');
  expect(await figureOf()).toBe(before);
  await clickToUrl(page, crumb('四層透天'), /asset-home/);
  await clickUntil(page.getByRole('tab', { name: /^文件/ }), page.getByRole('link', { name: /^看全部/ }));
  await clickToUrl(page, page.getByRole('link', { name: /^看全部/ }), /asset-docs/);
  await expect(page.getByRole('row').filter({ hasText: '火險保單' })).toHaveCount(1);
  expectNoWrites();
});

test('撤回的路：收到代管交來的錢，換頁回來在正在辦的事與頁首都改得回來（鍵盤）', async () => {
  await assetOpen(`${ASSET_MATTERS}?start=managed`);
  const got = page.getByRole('button', { name: /記下收到 20,000 元/ });
  const record = async () => {
    await openByKey(got);
    await popup().getByRole('button').last().press('Enter');
    await expect(got).toHaveCount(0);
    await clickToUrl(page, crumb('四層透天'), /asset-home/);
    await page.goBack();
    await expect(page).toHaveURL(/asset-matters/);
    await expect(got).toHaveCount(0);
  };
  await record();
  await openByKey(page.getByRole('button', { name: /^改回來：/ }));
  await popup().getByRole('button', { name: '改回來' }).press('Enter');
  await expect(got).toHaveCount(1);
  await expect(assetResult()).toBeFocused();
  await record();
  await openTakeBack(true);
  await popup().getByRole('button', { name: '改回來' }).press('Enter');
  await expect(got).toHaveCount(1);
  expectNoWrites();
});

test('現金帳選期間：2027 年 1 月剩 40,000 元，頁首、拆項與每一筆一起變；換頁籤不會跑掉', async () => {
  await assetOpen(`${ASSET_MONEY}?start=managed`);
  const all = await figureOf();
  await expect(page.getByRole('combobox', { name: '期間' })).toContainText('持有至今');
  await pickOption('期間', '2027 年 1 月');
  await expect(page).toHaveURL(/period=2027-01/);
  await expect(page.locator('main')).toContainText('2027 年 1 月，收入扣掉支出');
  expect(await figureOf()).toBe('40,000');
  await expect(page.locator('[data-name="ledger"]')).toContainText('42,000');
  await expect(page.locator('[data-name="all"] tbody tr')).toHaveCount(3);
  await page.getByRole('tab', { name: /^收入/ }).click();
  await expect(page).toHaveURL(/period=2027-01.*tab=in|tab=in.*period=2027-01/);
  // 鍵盤換回持有至今，停在同一個頁籤
  await page.getByRole('combobox', { name: '期間' }).press('Enter');
  const first = page.getByRole('option', { name: '持有至今' });
  await expect(first).toBeVisible();
  await expect(async () => {
    await page.keyboard.press('Home');
    await expect(first).toBeFocused({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/period=/);
  await expect(page.getByRole('tab', { name: /^收入/ })).toHaveAttribute('aria-selected', 'true');
  expect(await figureOf()).toBe(all);
  expectNoWrites();
});

test('正在辦的事：走到賣掉這棟再回來，是同一個起點', async () => {
  await assetOpen(`${ASSET_MATTERS}?start=waiting`);
  await clickToUrl(page, page.locator('[data-name="doing"]').getByRole('link').first(), /asset-sale\?start=waiting/);
  await page.goBack();
  await expect(page).toHaveURL(/asset-matters\?start=waiting/);
  await expect(page.getByRole('heading', { level: 1, name: '正在辦的事' })).toBeVisible();
  await clickToUrl(page, crumb('四層透天'), /asset-home\?start=waiting/);
  expectNoWrites();
});

const ASSET_QUERIES = ['start=managed', 'start=renting', 'start=soon', 'start=none', 'start=waiting', 'start=sold', 'state=empty', 'state=long', 'state=loading', 'state=error'];
const ENTRY_QUERIES = ['start=managed', 'start=sold', 'state=long', 'state=loading', 'state=error', 'state=invalid', 'state=submitting', 'state=failed'];
for (const [name, path, queries] of [['資產主頁', ASSET_HOME, ASSET_QUERIES], ['賣掉這棟', ASSET_SALE, ASSET_QUERIES], ['現金帳', ASSET_MONEY, ASSET_QUERIES], ['記一筆', ASSET_ENTRY, ENTRY_QUERIES], ['文件', ASSET_DOCS, ASSET_QUERIES], ['正在辦的事', ASSET_MATTERS, ASSET_QUERIES]] as const) {
  for (const query of queries) {
    test(`${name}（${query}）：1280 與 1440 寬不破版、主要按鈕至多一顆、無障礙檢查通過`, async () => {
      for (const width of [1440, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await open(`${path}?${query}`);
        const over = await overflowAt();
        expect.soft(over.page, `${width} 寬時整頁橫向捲動`).toBeLessThanOrEqual(0);
        expect.soft(over.table, `${width} 寬時表格橫向捲動`).toBeLessThanOrEqual(0);
      }
      expect(await page.locator('[data-slot="button"][data-variant="default"]:visible').count()).toBeLessThanOrEqual(1);
      await pageShot(page, { path: `e2e/screenshots/design-system-prototype-${path.split('/').pop()}-${query.split('=')[1]}.png` });
      expect(await axeViolations(page)).toEqual([]);
    });
  }
}

// ---- 只有一位管理員的提醒（#1788、ADR-0128）：成員頁與我的待辦 ----

const SECOND_ADMIN = '/settings/design-system/prototypes/second-admin';
const reminderBlock = () => page.locator('[data-second-admin-reminder]');
const contentOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const state of ['one', 'two', 'no-asset', 'invited'] as const) {
  test(`只有一位管理員的提醒（${state}）：兩個畫面的出現與否一致，1280 與 1440 寬不破版、無障礙檢查通過`, async () => {
    const shown = state === 'one' || state === 'invited';
    for (const screen of ['members', 'todo'] as const) {
      for (const width of [1440, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await open(`${SECOND_ADMIN}?screen=${screen}&state=${state}`);
        await expect(reminderBlock()).toHaveCount(shown ? 1 : 0);
        expect.soft(await contentOverflow(), `${screen} 在 ${width} 寬出現橫向捲動`).toBeLessThanOrEqual(0);
      }
      if (state === 'one') await expect(reminderBlock()).toContainText('邀請管理員');
      if (state === 'invited') {
        await expect(reminderBlock()).toContainText('已送出邀請，等對方接受');
        await expect(reminderBlock().getByRole('link')).toHaveCount(0);
        await expect(reminderBlock().getByRole('button')).toHaveCount(0);
      }
      // 測試標記不得蓋掉元件自己的 data-slot，蓋掉後主題樣式套不上（PE-RENT-1788）
      if (shown) await expect(reminderBlock()).toHaveAttribute('data-slot', screen === 'members' ? 'alert' : 'item');
      await pageShot(page, { path: `e2e/screenshots/design-system-prototype-second-admin-${screen}-${state}.png` });
      expect(await axeViolations(page)).toEqual([]);
    }
    expectNoWrites();
  });
}

test('只有一位管理員的提醒：從我的待辦按「邀請管理員」，角色已選管理員，送出後提醒換成等對方接受', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(`${SECOND_ADMIN}?screen=todo`);
  const email = page.getByRole('textbox', { name: 'email' });
  await clickUntil(reminderBlock().getByRole('link', { name: '邀請管理員' }), email);
  await expect(email).toBeFocused();
  await expect(page.getByRole('combobox', { name: '組織角色' })).toHaveText('管理員');
  await email.fill('family@example.com');
  await page.getByRole('button', { name: '送出邀請' }).click();
  await expect(reminderBlock()).toContainText('已送出邀請，等對方接受');
  await expect(page.getByRole('status').filter({ hasText: '已送出邀請給 family@example.com。' })).toBeInViewport();
  await expect(email).toHaveValue('');
  await expect(page.getByRole('row').filter({ hasText: 'family@example.com' })).toHaveCount(1);
  // 我的待辦的這一項移到「等別人」
  await open(`${SECOND_ADMIN}?screen=todo&state=invited`);
  await expect(page.getByRole('region', { name: '等別人' }).locator('[data-second-admin-reminder]')).toHaveCount(1);
  expectNoWrites();
});

test('只有一位管理員的提醒：成員頁的「邀請管理員」把游標帶到邀請表單；載入中與載入失敗不出現提醒', async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(SECOND_ADMIN);
  const email = page.getByRole('textbox', { name: 'email' });
  await expect(page.getByRole('combobox', { name: '組織角色' })).toHaveText('業務人員');
  await clickUntil(reminderBlock().getByRole('button', { name: '邀請管理員' }), page.locator('input#invite-email:focus'));
  await expect(email).toBeFocused();
  await expect(page.getByRole('combobox', { name: '組織角色' })).toHaveText('管理員');
  for (const data of ['loading', 'error', 'long'] as const) {
    for (const screen of ['members', 'todo'] as const) {
      await open(`${SECOND_ADMIN}?screen=${screen}&data=${data}`);
      await expect(reminderBlock()).toHaveCount(data === 'long' ? 1 : 0);
      expect.soft(await contentOverflow(), `${screen} ${data} 出現橫向捲動`).toBeLessThanOrEqual(0);
      expect(await axeViolations(page)).toEqual([]);
    }
  }
  expectNoWrites();
});

test('只有一位管理員的提醒：送出後清單寫使用者填的 email，組織的狀況不跳掉，重複邀請與格式錯誤有訊息', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  const email = page.getByRole('textbox', { name: 'email' });
  const send = page.getByRole('button', { name: '送出邀請' });
  for (const [state, admins, shown] of [['two', 2, 0], ['no-asset', 1, 0], ['invited', 1, 1]] as const) {
    await open(`${SECOND_ADMIN}?state=${state}`);
    await email.fill('abc');
    await send.click();
    await expect(email).toHaveAccessibleDescription('請輸入正確的 email');
    await email.fill('friend@example.com');
    await expect(page.getByText('請輸入正確的 email')).toHaveCount(0);
    await send.click();
    await expect(page.getByRole('status').filter({ hasText: '已送出邀請給 friend@example.com。' })).toBeInViewport();
    await expect(page.getByRole('row').filter({ hasText: 'friend@example.com' })).toHaveCount(1);
    await expect(page.getByRole('row').filter({ hasText: '管理員' }).filter({ hasText: '2026-12-20' })).toHaveCount(admins - 1);
    await expect(reminderBlock()).toHaveCount(shown);
    await email.fill('friend@example.com');
    await send.click();
    await expect(page.getByText('這個 email 已經邀請過，或已經是成員。')).toBeVisible();
  }
  await open(`${SECOND_ADMIN}?screen=todo&state=invited`);
  const text = await reminderBlock().locator('[data-slot="item-description"]').boundingBox();
  expect(text!.width, '說明不得被右邊的字擠成一長條').toBeGreaterThan(240);
  await pageShot(page, { path: 'e2e/screenshots/design-system-prototype-second-admin-todo-invited-phone.png' });
  expectNoWrites();
});
