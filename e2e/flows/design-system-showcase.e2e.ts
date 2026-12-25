import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { axeCounts } from '../helpers/usability';
import { checkBaseline, pageShot } from '../helpers/visual-baseline';
import { copyHitsIn } from '../../src/lib/ui-copy/check';
import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';

// 設計系統展示站的渲染後量測與截圖（#1132，#1128 的 G8、G9、G14、G16，加上 G11 的 axe）：
// 總覽、代號、一個元件頁（按鈕）、三種版型的示範頁各拍一張，1440 寬、2 倍。檔名以 design-system- 開頭，CI 的 usability 工作上傳。
// 展示站只開給平台營運者；營運者走 email 驗證碼登入，email 由外殼 scripts/e2e/run-e2e.sh 設進 PLATFORM_OPERATOR_EMAILS。
// 示範頁的資料寫在程式裡（src/lib/design-system/demo-views.ts），不讀資料庫，不需要 E2E_DEMO_DATA。
// 元件範例（[data-slot="specimen"]）刻意並排每一種變體，所以「主要按鈕只在頁首」「可填元素的位置」不算範例裡的元件。
// 這支測試由 CI 的 usability 工作跑，開發機不跑（#1006）。
// 每頁另有 1 倍的截圖比對（baselineCheck，基準只取自 CI）；各頁互相獨立（不用 serial），一頁失敗不影響其他頁。每個測試自己 goto，不依賴前一個測試留下的頁面。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const BASE = '/settings/design-system';
const SHOT = (name: string) => `e2e/screenshots/design-system-${name}.png`;
const FILLABLE = 'input, select, textarea, [contenteditable], [role=combobox], [role=textbox], [role=radio], [role=checkbox], [role=switch], [role=slider]';
const METRICS = { headerHeight: 44, buttonHeight: 28, asideWidth: 320 } as const;

let context: BrowserContext;
let operator: Page;

/**
 * 營運者的瀏覽器：沒有登入狀態的新 context，1440 寬、2 倍，時間固定，與其他截圖一致。
 * 必須用 newUserContext：flows 專案預設帶屋主的登入狀態，直接 browser.newContext 會沿用它，營運者登不進來（CI run 50656811380）。
 */
const operatorContext = (browser: Browser): Promise<BrowserContext> => newUserContext(browser, { deviceScaleFactor: 2 });

/** 版型共用的量測：頁首高度、主要按鈕至多一個而且在頁首（範例除外）、可填元素只在允許的區域、按鈕高度。回傳違規說明。 */
async function frameProblems(page: Page, allowFillableIn: string): Promise<string[]> {
  return page.evaluate(
    ([metrics, fillable, allowed]) => {
      const out: string[] = [];
      const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const root = document.querySelector('[data-template]');
      if (!root) return ['找不到版型'];
      const inSpecimen = (el: Element) => Boolean(el.closest('[data-slot="specimen"]'));
      const header = root.querySelector('[data-slot="page-header"]');
      if (!header || !near(header.getBoundingClientRect().height, metrics.headerHeight)) out.push(`頁首高 ${header?.getBoundingClientRect().height}px，應為 ${metrics.headerHeight}px`);
      const primaries = Array.from(root.querySelectorAll('[data-slot="button"][data-variant="default"]')).filter((el) => !inSpecimen(el) && visible(el));
      if (primaries.length > 1) out.push(`主要按鈕有 ${primaries.length} 個，至多 1 個`);
      for (const el of primaries) if (!el.closest('[data-slot="page-header"]')) out.push(`主要按鈕不在頁首：「${el.textContent}」`);
      // 有文字的按鈕高 28px；只有圖示的按鈕（「第 n／共 m」的上一筆、下一筆）另有尺寸
      const labelled = (b: Element) => !b.getAttribute('data-size')?.startsWith('icon');
      for (const el of Array.from(root.querySelectorAll('[data-slot="button"]')).filter((b) => !inSpecimen(b) && visible(b) && labelled(b) && b.closest('[data-slot="page-header"]'))) {
        if (!near(el.getBoundingClientRect().height, metrics.buttonHeight)) out.push(`頁首按鈕高 ${el.getBoundingClientRect().height}px，應為 ${metrics.buttonHeight}px：「${el.textContent}」`);
      }
      for (const el of Array.from(root.querySelectorAll(fillable))) {
        if (!allowed || !el.closest(allowed)) out.push(`可填元素不在允許的區域：${el.outerHTML.slice(0, 60)}`);
      }
      for (const aside of Array.from(document.querySelectorAll('[data-slot="page-aside"]'))) {
        if (aside.querySelector(fillable)) out.push('右欄有可填元素（G8）');
        if (root.getAttribute('data-template') !== 'info') out.push('右欄只出現在資訊頁');
      }
      return out;
    },
    [METRICS, FILLABLE, allowFillableIn] as const,
  );
}

/** 畫面上不得出現的字：程式檔路徑、檢查代號、內部流程文字。innerText 與所有 [title]（滑鼠停留提示）都要檢查。規則只有一份：src/lib/ui-copy/banned.json 的 internal 組（#1133）。 */
async function internalTextProblems(page: Page, selector: string): Promise<string[]> {
  const found = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return null;
    return { lines: (root as HTMLElement).innerText.split('\n'), titles: Array.from(root.querySelectorAll('[title]')).map((el) => el.getAttribute('title') ?? '') };
  }, selector);
  if (!found) return ['找不到版型'];
  return [
    ...found.lines.flatMap((line) => copyHitsIn(line, [], 'internal').map((h) => `畫面文字：${line}（${h.match}）`)),
    ...found.titles.flatMap((title) => copyHitsIn(title, [], 'internal').map((h) => `title：${title}（${h.match}）`)),
  ];
}

/** 總覽每張元件卡片的範例完整可見：內容的外框在範例區裡，範例區沒有內容溢出。回傳被裁切的元件名。 */
async function croppedCards(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-slot="gallery-card"]')).flatMap((card) => {
      const box = card.querySelector('[data-slot="specimen"]') as HTMLElement | null;
      if (!box) return [];
      const name = card.querySelector('a')?.textContent ?? '(未知)';
      const frame = box.getBoundingClientRect();
      const problems: string[] = [];
      if (box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1) problems.push(`溢出 ${box.scrollWidth}x${box.scrollHeight} > ${box.clientWidth}x${box.clientHeight}`);
      for (const child of Array.from(box.children)) {
        const r = child.getBoundingClientRect();
        if (r.left < frame.left - 1 || r.right > frame.right + 1 || r.top < frame.top - 1 || r.bottom > frame.bottom + 1) problems.push(`內容超出範例區 (${Math.round(r.width)}x${Math.round(r.height)} 在 ${Math.round(frame.width)}x${Math.round(frame.height)})`);
      }
      return problems.length ? [`${name}：${problems.join('；')}`] : [];
    }),
  );
}

/** 整頁截圖（2 倍，給人看）：做法在 e2e/helpers/visual-baseline.ts。 */
async function fullPageShot(page: Page, path: string): Promise<void> {
  await pageShot(page, { path });
}

/**
 * 進版控的基準是 1 倍的截圖（#1132）。用 expect.soft：比對失敗讓這個測試失敗，但不中斷同一頁後面的檢查。
 * 這支測試不用 serial，一頁失敗不會讓後面的頁被略過，一次 CI 看得到全部有差異的頁。
 */
async function baselineCheck(name: string, fullPage = true): Promise<void> {
  expect.soft(await checkBaseline(operator, test.info(), 'linear', name, { fullPage }), `截圖比對 linear/${name}`).toEqual([]);
}

test.beforeAll(async ({ browser }) => {
  for (const route of ['/settings/design-system', '/settings/design-system/components/[id]', '/settings/design-system/templates/single', '/settings/design-system/templates/list', '/settings/design-system/templates/info', '/settings/design-system/compositions/shell', '/settings/design-system/compositions/list']) {
    expect(ROUTE_REGISTRY.find((e) => e.route === route)?.status, route).toBe('migrated');
  }
  context = await operatorContext(browser);
  operator = await context.newPage();
  await signIn(operator, OPERATOR_EMAIL);
});

test.afterAll(async () => {
  await context?.close();
});

test('總覽：四層架構、元件與版型，各連到自己的頁面，截圖：總覽', async () => {
  await operator.goto(BASE);
  const root = operator.locator('[data-template="single"]');
  await expect(root).toHaveAttribute('data-variant', 'showcase');
  await expect(operator.getByRole('heading', { level: 2 })).toHaveText(['四層架構', '表單與輸入', '版面與結構', '導覽', '浮層', '回饋與載入', '顯示', '組合元件', '版型', '應用組合', '原型', '版型的共用部分', '自動檢查']);
  // 每個元件是一張卡片，卡片上是真的元件範例（不能操作）
  await expect(root.locator('[data-slot="gallery-card"] [data-slot="specimen"][inert]')).toHaveCount(49);
  // 畫面上的字與滑鼠停留提示沒有程式檔位置、檢查代號與「由自動檢查守住」
  expect(await internalTextProblems(operator, '[data-template="single"]')).toEqual([]);
  // 每張卡片的範例完整可見，寬的元件縮小而不是被裁切
  expect(await croppedCards(operator)).toEqual([]);
  await expect(root.locator(`a[href^="${BASE}/components/"]`)).toHaveCount(49);
  for (const kind of ['single', 'list', 'info']) await expect(root.locator(`a[href="${BASE}/templates/${kind}"]`)).toHaveCount(1);
  await expect(root.locator(`a[href="${BASE}/prototypes/cases"]`)).toHaveCount(1);
  await expect(root.locator(`a[href="${BASE}/prototypes/cases/case-1"]`)).toHaveCount(1);
  await expect(root.locator(`a[href="${BASE}/prototypes/case-owner-view"]`)).toHaveCount(1);
  await expect(root.locator(`a[href="${BASE}/prototypes/signature-editor"]`)).toHaveCount(1);
  await expect(root.locator(`a[href="${BASE}/prototypes/paper-confirm"]`)).toHaveCount(1);
  for (const kind of ['shell', 'list']) await expect(root.locator(`a[href="${BASE}/compositions/${kind}"]`)).toHaveCount(1);
  expect(await frameProblems(operator, '[data-slot="specimen"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await fullPageShot(operator, SHOT('overview'));
  await baselineCheck('overview');
});

test('設計變數：值來自主題檔，截圖：設計變數', async () => {
  await operator.goto(`${BASE}/tokens`);
  await expect(operator.locator('[data-template="single"]')).toHaveAttribute('data-variant', 'settings');
  // 品牌色的實際值讀真的主題檔；畫面上看得到它，而且沒有程式檔位置與檢查代號
  const theme = readFileSync('src/components/reui/theme-linear.css', 'utf8');
  const brandHover = theme.match(/--brand-hover:\s*(#[0-9a-fA-F]{6})/)?.[1];
  expect(brandHover).toBeTruthy();
  await expect(operator.getByText(brandHover!).first()).toBeVisible();
  expect(await internalTextProblems(operator, '[data-template="single"]')).toEqual([]);
  expect(await frameProblems(operator, '[data-slot="setting-control"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await fullPageShot(operator, SHOT('tokens'));
  await baselineCheck('tokens');
});

test('元件頁（按鈕）：固定段落、真的元件、量出來的高度，截圖：元件頁', async () => {
  await operator.goto(`${BASE}/components/button`);
  const root = operator.locator('[data-template="single"]');
  await expect(root).toHaveAttribute('data-variant', 'showcase');
  await expect(operator.getByRole('heading', { level: 2 })).toHaveText(['說明', '使用時機與禁止事項', '範例', '變體', '尺寸', '狀態', '無障礙']);
  await expect(root.locator('[data-slot="specimen"] [data-slot="button"][data-variant="destructive"]')).toHaveCount(1);
  // 預設尺寸的按鈕：瀏覽器量出來的高度和主題檔的 --control-height 一樣（G9）
  const sizes = root.locator('section', { has: operator.getByRole('heading', { name: '尺寸' }) });
  await expect(sizes.locator('[data-slot="measured"]').nth(1)).toHaveText(`高 ${METRICS.buttonHeight}px`);
  // 沒有內容的段落不顯示，畫面上沒有「第二批補上」
  await expect(root.getByText('第二批補上')).toHaveCount(0);
  // 範例的名稱在範例上方，名稱一行寫完，不擠成一字一行（CI 截圖 design-system-component-button.png 的退回）
  const squeezed = await root.locator('[data-slot="specimen-label"]').evaluateAll((labels) =>
    labels.flatMap((label) => {
      const title = label.firstElementChild as HTMLElement | null;
      const line = title ? parseFloat(getComputedStyle(title).lineHeight) : 0;
      const tooTall = title && title.getBoundingClientRect().height > line * 1.5;
      const tooNarrow = label.getBoundingClientRect().width < 300;
      return tooTall || tooNarrow ? [`${title?.textContent}：寬 ${label.getBoundingClientRect().width}px、名稱高 ${title?.getBoundingClientRect().height}px`] : [];
    }),
  );
  expect(squeezed).toEqual([]);
  expect(await internalTextProblems(operator, '[data-template="single"]')).toEqual([]);
  // 「範例」段的卡片不再重複寫一次「範例」：標題只有段標題這一個
  const exampleSection = root.locator('section', { has: operator.getByRole('heading', { level: 2, name: '範例', exact: true }) });
  await expect(exampleSection.getByText('範例', { exact: true })).toHaveCount(1);
  expect(await frameProblems(operator, '[data-slot="specimen"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('component-button') });
  await baselineCheck('component-button', false);
});

test('單欄示範，截圖：單欄', async () => {
  await operator.goto(`${BASE}/templates/single`);
  await expect(operator.locator('[data-template="single"]')).toHaveAttribute('data-variant', 'settings');
  await expect(operator.getByRole('heading', { level: 2 })).toHaveText(['組織資料', '簽約', '通知']);
  expect(await frameProblems(operator, '[data-slot="setting-control"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('demo-single') });
  await baselineCheck('demo-single', false);
});

test('列表示範：點一列直接進詳情（G16），截圖：列表', async () => {
  await operator.goto(`${BASE}/templates/list`);
  const root = operator.locator('[data-template="list"]');
  await expect(root.locator('[data-slot="filter-bar"]')).toHaveCount(1);
  expect(await frameProblems(operator, '[data-slot="filter-bar"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('demo-list') });
  await baselineCheck('demo-list', false);
  await root.locator(`a[href="${BASE}/templates/info"]`).first().click();
  await operator.waitForURL((url) => url.pathname === `${BASE}/templates/info`);
  await expect(operator.locator('[role="dialog"]')).toHaveCount(0);
});

test('資訊頁示範（詳情）：右欄只有唯讀與導覽資料，截圖：資訊頁', async () => {
  // 直接開網址的樣子，沒有「第 n／共 m」。共用同一個分頁，前一項從列表點進來會留下順序，先清掉，截圖才不受前一項影響
  await operator.goto(`${BASE}/templates/list`);
  await operator.evaluate(() => sessionStorage.clear());
  await operator.goto(`${BASE}/templates/info`);
  await expect(operator.locator('[data-template="info"] [data-slot="page-content"] h1')).toBeVisible();
  const aside = operator.locator('[data-slot="page-aside"][data-placement="inline"]');
  await expect(aside).toBeVisible();
  await expect(operator.locator('[data-slot="record-pager"]')).toHaveCount(0);
  expect(Math.round((await aside.boundingBox())!.width)).toBe(METRICS.asideWidth);
  expect(await frameProblems(operator, '[data-slot="page-content"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('demo-info') });
  await baselineCheck('demo-info', false);
});

test('資訊頁示範（引導式建立）：必填沒填時寫出原因，截圖：引導式建立', async () => {
  // 先從列表點進資訊頁，讓這個分頁記下「從列表打開」：下面確認引導式建立仍不顯示「第 n／共 m」
  await operator.goto(`${BASE}/templates/list`);
  await operator.locator(`[data-template="list"] a[href="${BASE}/templates/info"]`).first().click();
  await expect(operator.locator('[data-slot="record-pager"]')).toBeVisible();
  await operator.goto(`${BASE}/templates/info?mode=guided`);
  await expect(operator.locator('[data-template="info"] [data-slot="page-content"]')).toHaveAttribute('data-mode', 'guided');
  await operator.locator('[data-slot="page-header"]').getByRole('button', { name: '下一步' }).click();
  await expect(operator.getByText('這一項必須填寫').first()).toBeVisible();
  // 引導式建立不顯示「第 n／共 m」
  await expect(operator.locator('[data-slot="record-pager"]')).toHaveCount(0);
  expect(await frameProblems(operator, '[data-slot="page-content"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('demo-guided') });
  await baselineCheck('demo-guided', false);
});

// 應用組合只在 ReUI 版比對截圖（design-system-reui.e2e.ts）；Linear 版只確認打得開、結構正確
test('應用組合「外框」：Linear 版也正常顯示', async () => {
  await operator.goto(`${BASE}/compositions/shell`);
  await expect(operator.locator('[data-template="shell"]')).toHaveCount(1);
  await expect(operator.locator('[data-specimen="shell"][inert]')).toHaveCount(2);
  for (const slot of ['sidebar', 'shell-header', 'shell-content', 'shell-aside']) await expect(operator.locator(`[data-specimen="shell"] [data-slot="${slot}"]`).first()).toBeVisible();
  expect(await frameProblems(operator, '')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('composition-shell') });
});

test('應用組合「資料列表」：Linear 版也正常顯示', async () => {
  await operator.goto(`${BASE}/compositions/list`);
  await expect(operator.locator('[data-template="list"] tbody [data-slot="table-row"]')).toHaveCount(10);
  expect(await frameProblems(operator, '[data-slot="filter-bar"]')).toEqual([]);
  expect(await axeCounts(operator)).toEqual({});
  await operator.screenshot({ path: SHOT('composition-list') });
});

test('不是平台營運者：展示站每一頁只顯示原因', async ({ page }) => {
  // page 是 flows 專案預設登入的使用者（e2e/setup），不是平台營運者
  for (const path of [BASE, `${BASE}/tokens`, `${BASE}/components/button`, `${BASE}/templates/single`, `${BASE}/templates/list`, `${BASE}/templates/info`, `${BASE}/compositions/shell`, `${BASE}/compositions/list`]) {
    await page.goto(path);
    await expect(page.getByText('只有平台營運者身分能開啟設計系統')).toBeVisible();
    await expect(page.locator('[data-slot="specimen"]')).toHaveCount(0);
  }
});
