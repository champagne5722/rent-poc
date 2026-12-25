import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { pathToFileURL } from 'node:url';

// 部署後驗收的設計系統項目，合併前先對本機伺服器整個跑一遍（#1354、#1387）。
// 部署後驗收（scripts/ci/demo-acceptance-design-system.mjs）只對部署後的示範站跑；本機與 CI 的 E2E 沒有對同一份頁面清單跑同一支量測，
// 所以驗收腳本自己量錯或找錯時，合併前沒有任何檢查擋下，部署後驗收才失敗。同一類的錯已發生三次：
//   - 找頁面名稱的選擇器抓到被藏起來的麵包屑（執行 50766463035，docs/agents/error-log.md 2026-12-21）
//   - 最後一步「切回 Linear 尺寸」在沒有切換連結的官方外框頁找不到連結（執行 51437698252，error-log 2026-12-24）
//   - 登錄物件頁的內文量到工作區容器的 16px（執行 51522092073，#1354）
// 這支測試和部署後驗收（scripts/ci/demo-acceptance.mjs 的設計系統段）照同一個順序做：登入、開設計變數、切到「ReUI 預設」、
// 清單 PAGES 的每一頁（官方外框的頁用 loadOfficialExpected()，其餘的頁用 loadExpected()）、最後一步「切回 Linear 尺寸」。
// 清單、量測、預期值與每一步的操作都匯入正式那一份，不另抄，也不篩掉任何一頁。只有登入不同：本機用 e2e 的營運者帳號。
// 這支測試由 CI 的 usability 工作跑（design-system-*.e2e.ts）；開發機不跑（#1006）。

// 驗收腳本用 import.meta.url 讀樣式檔，Playwright 把 .ts 轉成 CommonJS 時載不進來（SyntaxError: Cannot use 'import.meta' outside a module）。
// 改用原生的動態 import 載入同一個檔，不抄一份、不改驗收腳本的載入方式。
// 型別取自驗收腳本本身（typeof import）：匯出改名或改形狀時，型別檢查在合併前失敗，不必等部署後驗收。
type Acceptance = typeof import('../../scripts/ci/demo-acceptance-design-system.mjs');
const nativeImport = new Function('url', 'return import(url)') as (url: string) => Promise<Acceptance>;
const loadAcceptance = () => nativeImport(pathToFileURL(`${process.cwd()}/scripts/ci/demo-acceptance-design-system.mjs`).href);

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';

let acceptance: Acceptance;
let context: BrowserContext;
let page: Page;

test.beforeAll(async ({ browser }) => {
  acceptance = await loadAcceptance();
  const { openSwitchPage, switchTheme } = acceptance;
  context = await newUserContext(browser);
  page = await context.newPage();
  await signIn(page, OPERATOR_EMAIL);
  // 和部署後驗收相同：先開設計變數、切到 ReUI 預設（切換記在 cookie），之後逐頁開時網址不帶參數
  await openSwitchPage(page);
  await switchTheme(page, 'reui');
});

test.afterAll(async () => {
  await context?.close();
});

// 驗收腳本是原生 ESM，載入是非同步的，所以頁面清單到測試執行時才拿得到：用一個測試依序跑完全部步驟，全部都跑完再一起報，不在第一個失敗就停。
// 每一步都由驗收腳本的函式自己等頁面（waitFor、waitForURL）；這裡不按鍵、不用固定等待，所以沒有「操作後立刻讀」的競速。
test('驗收清單的每一頁量測都沒有問題，最後一步「切回 Linear 尺寸」也做得到', async () => {
  test.setTimeout(300_000);
  const { PAGES, loadExpected, loadOfficialExpected, switchBackToLinear, visitPage } = acceptance;
  expect(PAGES.some((p) => p.official), '清單裡沒有官方外框的頁，下面的逐頁檢查會空轉').toBe(true);
  expect(PAGES.some((p) => !p.official), '清單裡沒有其餘的頁，下面的逐頁檢查會空轉').toBe(true);
  const expected = loadExpected();
  const officialExpected = loadOfficialExpected();
  const failures: string[] = [];
  for (const spec of PAGES) {
    await visitPage(page, spec, { expected: spec.official || spec.standalone ? officialExpected : expected }).catch((error: Error) => void failures.push(`${spec.label}：${error.message}`));
  }
  // 最後一步：官方外框的頁沒有尺寸切換，要回設計變數再按。部署後驗收在這一步失敗過（error-log 2026-12-24）
  await switchBackToLinear(page).catch((error: Error) => void failures.push(`切回「Linear 尺寸」：${error.message}`));
  expect(failures, '驗收腳本的設計系統項目有不符的步驟').toEqual([]);
});
