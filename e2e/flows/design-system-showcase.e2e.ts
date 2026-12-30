import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { axeCounts } from '../helpers/usability';
import { COMPOSITIONS, PROTOTYPES } from '../../src/lib/design-system/catalog';
import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';

// 設計系統展示站的入口與權限（#1132、#1633、#1516）：總覽只連到現行的示範與原型；不是平台營運者時每一頁只顯示原因。
// 畫面文字、量測與截圖在 design-system-reui.e2e.ts，原型在 design-system-prototypes.e2e.ts，品牌色在 design-system-settings.e2e.ts。
// 展示站只開給平台營運者；營運者走 email 驗證碼登入，email 由外殼 scripts/e2e/run-e2e.sh 設進 PLATFORM_OPERATOR_EMAILS。
// 這支測試由 CI 的 usability 工作跑，開發機不跑（#1006）。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const BASE = '/settings/design-system';

let context: BrowserContext;
let operator: Page;

/**
 * 營運者的瀏覽器：沒有登入狀態的新 context，1440 寬、2 倍，時間固定，與其他截圖一致。
 * 必須用 newUserContext：flows 專案預設帶屋主的登入狀態，直接 browser.newContext 會沿用它，營運者登不進來（CI run 50656811380）。
 */
const operatorContext = (browser: Browser): Promise<BrowserContext> => newUserContext(browser, { deviceScaleFactor: 2 });

test.beforeAll(async ({ browser }) => {
  for (const route of ['/settings/design-system', '/settings/design-system/tokens', '/settings/design-system/compositions/shell', '/settings/design-system/compositions/list']) {
    expect(ROUTE_REGISTRY.find((e) => e.route === route)?.status, route).toBe('migrated');
  }
  context = await operatorContext(browser);
  operator = await context.newPage();
  await signIn(operator, OPERATOR_EMAIL);
});

test.afterAll(async () => {
  await context?.close();
});

test('總覽：打開就是官方外觀的列表，只連到現行的示範與原型（#1633）', async () => {
  await operator.goto(BASE);
  await expect(operator.locator('[data-official] [data-slot="page-heading"] h1')).toHaveText('設計系統');
  const rows = operator.locator('[data-official] [data-slot="table-body"] [data-slot="table-row"]');
  // 官方表格一頁 10 筆：逐頁收集連結，不能漏、不能重複
  const expected = [...COMPOSITIONS, ...PROTOTYPES].map(({ href }) => href);
  const pages = Math.ceil(expected.length / 10);
  const seen: (string | null)[] = [];
  for (let i = 1; i <= pages; i += 1) {
    await expect(operator.getByText(`第 ${i} 頁，共 ${pages} 頁`)).toBeVisible();
    await expect(rows).toHaveCount(Math.min(10, expected.length - (i - 1) * 10));
    seen.push(...(await rows.evaluateAll((list) => list.map((row) => row.querySelector('a[href]')?.getAttribute('href') ?? null))));
    if (i < pages) await operator.locator('[data-step="next"]').click();
  }
  expect([...seen].sort()).toEqual([...expected].sort());
  // 品牌色設定只影響還沒換成官方外觀的頁，總覽沒有它的入口；舊版的展示頁已刪除
  for (const path of ['tokens', 'components', 'templates']) await expect(operator.locator(`a[href*="${BASE}/${path}"]`)).toHaveCount(0);
  // 畫面文字、量測與截圖在 design-system-reui.e2e.ts 的「總覽」
  expect(await axeCounts(operator)).toEqual({});
});

test('不是平台營運者：展示站每一頁只顯示原因', async ({ page }) => {
  // page 是 flows 專案預設登入的使用者（e2e/setup），不是平台營運者
  for (const path of [BASE, `${BASE}/tokens`, `${BASE}/compositions/shell`, `${BASE}/compositions/list`]) {
    await page.goto(path);
    await expect(page.getByText('只有平台營運者身分能開啟設計系統')).toBeVisible();
  }
});
