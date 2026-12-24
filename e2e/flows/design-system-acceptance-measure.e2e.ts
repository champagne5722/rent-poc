import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { pathToFileURL } from 'node:url';

// 部署後驗收的量測，合併前先跑一遍（#1354）。
// 部署後驗收（scripts/ci/demo-acceptance-design-system.mjs）只對部署後的示範站跑；本機與 CI 的 E2E 沒有對同一份頁面清單跑同一支量測，
// 所以量測量錯元素時（登錄物件頁的內文量到工作區容器的 16px），合併前沒有任何檢查擋下，部署後驗收才失敗（執行 51522092073）。
// 這支測試對驗收清單 PAGES 裡 official 的每一頁，在本機伺服器上跑驗收腳本的 visitPage（頁面判定加 measureInBrowser 與 measureProblems），
// 預期值取自 loadOfficialExpected()。清單、量測與預期值都匯入正式那一份，不另抄；沒有登入的步驟以外，操作也和驗收相同：先按頁首的「ReUI 預設」，再逐頁開。
// 這支測試由 CI 的 usability 工作跑（design-system-*.e2e.ts）；開發機不跑（#1006）。

// 驗收腳本用 import.meta.url 讀樣式檔，Playwright 把 .ts 轉成 CommonJS 時載不進來（SyntaxError: Cannot use 'import.meta' outside a module）。
// 改用原生的動態 import 載入同一個檔，不抄一份、不改驗收腳本的載入方式。
type PageSpec = { key: string; label: string; path: string; official?: boolean };
type Acceptance = {
  PAGES: PageSpec[];
  loadOfficialExpected: () => unknown;
  openOverview: (page: Page) => Promise<void>;
  switchTheme: (page: Page, theme: 'reui' | 'linear') => Promise<void>;
  visitPage: (page: Page, spec: PageSpec, options: { expected: unknown }) => Promise<{ detail: string }>;
};
const nativeImport = new Function('url', 'return import(url)') as (url: string) => Promise<Acceptance>;
const loadAcceptance = () => nativeImport(pathToFileURL(`${process.cwd()}/scripts/ci/demo-acceptance-design-system.mjs`).href);

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';

let acceptance: Acceptance;
let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  acceptance = await loadAcceptance();
  const { openOverview, switchTheme } = acceptance;
  context = await newUserContext(browser);
  page = await context.newPage();
  await signIn(page, OPERATOR_EMAIL);
  // 和部署後驗收相同：先開總覽、切到 ReUI 預設（切換記在 cookie），之後逐頁開時網址不帶參數
  await openOverview(page);
  await switchTheme(page, 'reui');
});

test.afterAll(async () => {
  await context?.close();
});

// 驗收腳本是原生 ESM，載入是非同步的，所以頁面清單到測試執行時才拿得到：用一個測試逐頁跑，全部頁都跑完再一起報，不在第一個失敗就停。
test('驗收清單裡官方外框的每一頁，驗收腳本的量測都沒有問題', async () => {
  test.setTimeout(240_000);
  const { PAGES, loadOfficialExpected, visitPage } = acceptance;
  const officialPages = PAGES.filter((p) => p.official);
  expect(officialPages.length, '清單裡沒有官方外框的頁，下面的逐頁檢查會空轉').toBeGreaterThan(0);
  const expected = loadOfficialExpected();
  const failures: string[] = [];
  for (const spec of officialPages) {
    await visitPage(page, spec, { expected }).catch((error: Error) => void failures.push(`${spec.label}：${error.message}`));
  }
  expect(failures, '驗收腳本的量測有不符的頁').toEqual([]);
});
