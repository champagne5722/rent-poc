import { readFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { newUserContext, signInCached } from '../baseline/session';
import { seedProperty, uniqueSuffix, verifyPropertyViaApi } from '../helpers/api';
import { copyHitsIn, glossaryAvoidEntries, registeredTermOf, visibleCopyOf } from '../../src/lib/ui-copy/check';
import { ROUTE_REGISTRY } from '../../src/lib/ui-structure/route-registry.mjs';

// 畫面文字的渲染後檢查（#1133、#1128 的 G12）。單元測試（src/lib/ui-copy/registry.guard.test.ts）用示範資料渲染；
// 這支測試在真實瀏覽器裡開頁面，檢查使用者真的會看到的字：
//   1. 每一段字都沒有禁用的詞與句型（banned.json）、程式用語、檢查代號與詞彙表 GLOSSARY.md _Avoid_ 欄的詞，登記的例外照單全收（terms.json 的 exceptions）。
//      與單元測試讀同一份。使用者自己的資料也掃，所以種子資料不得用禁用詞。
//   2. 列以外的每一段字（頁首、檢視分頁、空狀態、給報讀器的名稱）都在用詞登記表（terms.json）。列裡是使用者的資料與狀態，由單元測試用固定資料逐一檢查。
//      展示站（/settings/design-system 底下）的字寫在資料檔，由單元測試對照資料檔，這裡只檢查第 1、3 項（展示站是設計規範的示範，只看畫面上的字）。
//   3. 瀏覽器分頁標題沒有禁用的詞（系統名稱的舊名是登記的例外）。
// 路由清單從路由登記表（src/lib/ui-structure/route-registry.mjs）讀：status 是 migrated、網址沒有參數的路由。以後每個遷移的路由加進來，不用改這支測試。
// 登入沿用 e2e/helpers/api.ts 的做法，不開後門：審核台只有平台營運者能開，營運者的 email 取自 BASELINE_OPERATOR_EMAIL，
// PLATFORM_OPERATOR_EMAILS 由 scripts/e2e/run-e2e.sh 設定。測試開始前用屋主登記一個物件並送出謄本，讓審核台至少有一筆待核對。
// 開到「只有平台營運者身分能開啟」的畫面（沒登入成營運者、權限壞掉）必須失敗，不能把那個提示畫面當成頁面檢查過。
// /desk 必須真的有一列資料；切換檢視分頁後必須確認已切過去。這兩項不成立時，檢查看到的是空畫面，會讓檢查空轉。
// 整個檔只登入營運者一次：同一個 email 60 秒只能寄一次驗證碼（src/lib/auth/config.ts 的 otpResendIntervalMs），每條路由各登入一次會被擋。
// 這支測試由 CI 的 usability 工作跑（design-system-*.e2e.ts）；開發機不跑（#1006）。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const OWNER_STATE = 'e2e-results/.auth/state.json';
/** 沒有營運者身分時，審核台與展示站顯示的提示。出現這句，代表這次登入沒有營運者身分，檢查看到的不是頁面本身。 */
const FORBIDDEN_NOTICE = '只有平台營運者身分能開啟';

/** 只有平台營運者開得了的路由：審核台與設計系統展示站。新增營運端的已遷移路由時加在這裡；其餘用屋主身分。 */
const isOperatorRoute = (route: string) => route === '/desk' || route.startsWith('/desk/') || route.startsWith('/settings/design-system');
/** 展示站的字寫在資料檔，登記的比對由單元測試做。 */
const isShowcase = (route: string) => route.startsWith('/settings/design-system');
/** 網址有參數的路由，用一個真的代號開（只有展示站的元件頁：代號是固定的）。其餘有參數的路由要有資料才開得了，由單元測試渲染。 */
const SAMPLE_ID: Record<string, string> = { '/settings/design-system/components/[id]': 'button' };

const AVOID = glossaryAvoidEntries(readFileSync('GLOSSARY.md', 'utf8'));

const routes = ROUTE_REGISTRY.filter((e) => e.status === 'migrated' && (!e.route.includes('[') || e.route in SAMPLE_ID)).map((e) => ({ ...e, url: e.route in SAMPLE_ID ? e.route.replace('[id]', SAMPLE_ID[e.route]) : e.route }));

// 整個檔共用兩個登入狀態：營運者登入一次（每條路由各登入會撞到寄信間隔），屋主只用來種資料與開屋主端的路由
let operator: BrowserContext;
let owner: BrowserContext;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  owner = await newUserContext(browser, { storageState: OWNER_STATE });
  // 審核台要有一筆待核對的項目；展示站的資料是固定的，不用種資料
  if (routes.some((r) => r.route === '/desk')) {
    const ownerPage = await owner.newPage();
    // 地址不用預設值：usability.e2e.ts 與 design-system-list.e2e.ts 的種子各用自己的地址，同址會讓 getByRole 比對到多個元素
    const property = await seedProperty(ownerPage, `文字檢查物件 ${uniqueSuffix()}`, '台北市大安區復興南路一段 9 號 4 樓');
    await verifyPropertyViaApi(ownerPage, browser, property, { submitOnly: true });
    await ownerPage.close();
  }
  operator = await newUserContext(browser);
  const login = await operator.newPage();
  await signInCached(login, OPERATOR_EMAIL);
  await login.close();
});

test.afterAll(async () => {
  await owner?.close();
  await operator?.close();
});

/** 開頁並確認是真的頁面：只有一個版型根元素，而且不是「只有平台營運者身分能開啟」的提示畫面。 */
async function openRoute(page: Page, url: string): Promise<Locator> {
  await page.goto(url);
  const root = page.locator('[data-template]');
  await expect(root).toHaveCount(1);
  await expect(page.getByText(FORBIDDEN_NOTICE), `${url} 顯示「${FORBIDDEN_NOTICE}…」：這次登入沒有營運者身分，檢查看到的不是頁面本身`).toHaveCount(0);
  return root;
}

for (const entry of routes) {
  test.describe(`畫面文字 ${entry.url}`, () => {
    let page: Page;

    test.beforeEach(async () => {
      page = await (isOperatorRoute(entry.route) ? operator : owner).newPage();
    });

    test.afterEach(async () => {
      await page?.close();
    });

    /** 把頁面的每個檢視分頁各看一次，回傳「整頁 HTML」與「去掉列之後的 HTML」。沒有分頁時只看一次。 */
    async function snapshots(): Promise<{ all: string; chrome: string }[]> {
      const root = await openRoute(page, entry.url);
      // 審核台必須真的有一列資料：沒有列，列以外的檢查看到的是空畫面
      if (entry.route === '/desk') await expect(root.locator('[data-slot="item"]').first(), '審核台沒有任何一列資料，種子資料沒有進佇列').toBeVisible();
      // 元件預覽放在 inert 的容器裡，裡面的分頁點不到（點擊會等到逾時，#1222）。預覽的字照樣在整頁 HTML 裡檢查，只是不去點它
      const tabs = root.locator('[role="tab"]:not([inert] *)');
      const count = await tabs.count();
      const out: { all: string; chrome: string }[] = [];
      for (let i = 0; i < Math.max(count, 1); i++) {
        if (count > 0) {
          await tabs.nth(i).click();
          // 點了不等於切過去：確認這個分頁真的被選取，下面取到的才是這個檢視的畫面
          await expect(tabs.nth(i), `第 ${i + 1} 個檢視分頁點了之後沒有被選取`).toHaveAttribute('aria-selected', 'true');
        }
        out.push(
          await root.evaluate((el) => {
            const clone = el.cloneNode(true) as HTMLElement;
            clone.querySelectorAll('[data-slot="item"]').forEach((row) => row.remove());
            return { all: el.outerHTML, chrome: clone.outerHTML };
          }),
        );
      }
      return out;
    }

    test('沒有禁用的詞與句型，分頁標題也是', async () => {
      const shots = await snapshots();
      const hits = [
        ...shots.flatMap((s) => visibleCopyOf(s.all).flatMap((text) => copyHitsIn(text, AVOID).map((h) => `「${text}」用了「${h.match}」。${h.reason}改法：${h.rewrite}`))),
        // 分頁標題的系統名稱是舊名（全站的格式，登記的例外）：標題只查 banned.json 的詞與句型，不查詞彙表 _Avoid_ 欄
        ...copyHitsIn(await page.title(), []).map((h) => `分頁標題用了「${h.match}」。${h.reason}改法：${h.rewrite}`),
      ];
      expect([...new Set(hits)], [...new Set(hits)].join('\n')).toEqual([]);
    });

    test('列以外的每一段字都在用詞登記表', async () => {
      test.skip(isShowcase(entry.route), '展示站的字寫在資料檔，登記的比對由單元測試做');
      const shots = await snapshots();
      const copy = shots.flatMap((s) => visibleCopyOf(s.chrome));
      expect(copy.length, '取不到任何字，檢查頁面有沒有載入').toBeGreaterThan(0);
      const missing = [...new Set(copy.filter((text) => !registeredTermOf(text)))];
      expect(missing, `畫面上有沒登記的字。在 src/lib/ui-copy/terms.json 登記並寫來源，或改用已登記的詞：\n${missing.join('\n')}`).toEqual([]);
    });

    // 故意寫錯：在真實畫面塞進三類不得出現的字與一段沒登記的字，上面兩項檢查必須抓得到
    test('自我檢查：塞進程式用語、檢查代號、詞彙表 _Avoid_ 欄的詞與沒登記的字，抓得到', async () => {
      const root = await openRoute(page, entry.url);
      const html = await root.evaluate((el) => {
        const p = document.createElement('p');
        p.textContent = '見 src/lib/x.ts｜由 G5 守住｜租約到期｜ListRow｜隨便寫的新字';
        el.append(p);
        return el.outerHTML;
      });
      const texts = visibleCopyOf(html);
      const rules = texts.flatMap((text) => copyHitsIn(text, AVOID).map((h) => h.rule));
      expect(rules).toEqual(expect.arrayContaining(['code-path', 'check-code', 'avoid:租約', 'code-name']));
      expect(texts.filter((text) => !registeredTermOf(text)), '沒登記的字沒被抓到').toContain('見 src/lib/x.ts｜由 G5 守住｜租約到期｜ListRow｜隨便寫的新字');
    });
  });
}
