// 部署後驗收示範站（#1009），含點點簽沙盒的簽署連結與重寄（#1026）與簽完到合約生效（#1059）。用「驗證用」的第二組 Basic Auth 帳密通過第一層保護，以三個示範帳號登入並檢查主要畫面。
// 結果寫在 $GITHUB_STEP_SUMMARY，有任何一項失敗時結束碼是 1。不回滾部署。
//
// 環境變數：DEMO_ORIGIN（示範站網址）、DEMO_VERIFY_USER、DEMO_VERIFY_PASSWORD。密碼只存在這個行程的記憶體：
// 不印出、不寫檔，失敗原因寫進摘要前會遮掉密碼。
// 登入走系統的 email 驗證碼流程（ADR-0022）：到登入頁輸入 email，從 /demo/otp 取碼。應用程式碼沒有為驗收開後門。
// 驗證用標頭只送給示範站自己（同 scheme、host、port）。不用 Playwright 的 httpCredentials：1.65 設了它之後任何導覽都卡到逾時；
// 瀏覽器請求經 context.route 補標頭，page.request 與 Node fetch 經 authHeadersFor 補標頭。
// 本機試跑：DEMO_ORIGIN=http://127.0.0.1:<port> 並且不設密碼（本機沒有 Basic Auth）。
import { appendFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { mapCoverageFlow } from './demo-acceptance-map.mjs';
import { photosFlow } from './demo-acceptance-photos.mjs';
import { FIXTURE_HINT, ownerRepairFlow, terminateFlow } from './demo-acceptance-mandate.mjs';
import { ACCEPTANCE_NO_CASE, moveInFlow, moveOutFlow, receiptFlow, repairFlow, taipeiToday } from './demo-acceptance-lifecycle.mjs';
import { OPERATOR_EMAIL, PAGES as DESIGN_SYSTEM_PAGES, loadExpected, loadOfficialExpected, openSwitchPage, switchBackToLinear, switchTheme, visitPage } from './demo-acceptance-design-system.mjs';
import { collectDetailLinks as collectDetailLinksIn } from './demo-acceptance-links.mjs';
import { homeContentFlow, landingCheckName, landingOutcome, loadLandingPaths, settledPath } from './demo-acceptance-landing.mjs';
import { acceptanceOutcome, authHeadersFor, basicAuthHeader, contractToEffectFlow, failedItems, failureReason, installOriginAuth, isPdf, parseOtpCode, parseSignLink, quickSign, refillLines, renderSummary, runCheck, sandboxSigningFlow, unverifiedItems } from './demo-acceptance-core.mjs';

const ORIGIN = (process.env.DEMO_ORIGIN ?? '').replace(/\/$/, '');
const USER = process.env.DEMO_VERIFY_USER ?? '';
const PASSWORD = process.env.DEMO_VERIFY_PASSWORD ?? '';
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(ORIGIN);

if (!ORIGIN || (!LOCAL && (!USER || !PASSWORD))) {
  console.error('缺少 DEMO_ORIGIN、DEMO_VERIFY_USER 或 DEMO_VERIFY_PASSWORD');
  process.exit(2);
}

const ACCOUNTS = {
  admin: 'a.admin@example.com',
  haoju: 'haoju.admin@example.com',
  lin: 'lin@example.com',
  // 驗收專用組織的管理員（#1059）：種子在清空重建時建的一般屋主組織，示範帳號看不到它。登入方式與上面三個相同
  acceptance: 'chou@example.com',
  // 示範站的平台營運者（#1132）：只用來看設計系統展示站
  operator: OPERATOR_EMAIL,
  // 委託終止與屋主推進修繕用的驗收專用組織（#1188）：代管業者的管理員與委託人（屋主）。種子在補示範資料或清空重建時建
  mandateHost: 'xu.manager@example.com',
  mandateOwner: 'su@example.com',
};
const AUTH = { origin: ORIGIN, user: USER, password: PASSWORD };
// 密碼、帳密組合與完整的標頭值都不得印出或寫檔；redact 另外會遮掉每一項的 base64。
const SECRETS = PASSWORD ? [PASSWORD, `${USER}:${PASSWORD}`, basicAuthHeader(USER, PASSWORD)] : [];
const FIRST_LAYER = '第一層保護';
const ULID = /^\/properties\/[0-9A-HJKMNP-TV-Z]{26}$/i;

const browser = await chromium.launch();
const results = [];
const sessions = {}; // 登入成功的帳號 -> { context, page }
const landings = {}; // 登入成功的帳號 -> 登入後停留的頁 { path, settled }（只有路徑，#1547）
// signLink：簽署連結只在記憶體，給「讀得到任務編號」那一項解析，不印出
// leaseCase：「簽完到合約生效」那一項剛生效的案件編號，給後面的生命週期項目走入住點交到結案（#1045）
const state = { caseLinks: [], propertyLinks: [], signLink: null, leaseCase: null };
// 驗收用的消耗品，驗收前剩幾份（#1340）：contracts、terminations、repairs。用完時也會記 0，所以合約用完而判失敗時仍能啟動補資料。
// 只有數字進輸出。DEMO_REFILL_ALLOWED 只有 ci-deploy 的驗收是 true；補資料之後接著跑的驗收與密碼輪換之後的驗收不啟動補資料，所以不會循環。
const remaining = {};
const REFILL_ALLOWED = process.env.DEMO_REFILL_ALLOWED === 'true';

const newContext = async () => {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-TW',
    timezoneId: 'Asia/Taipei',
  });
  await installOriginAuth(context, AUTH);
  return context;
};

/** page.request 不經 context.route，所以呼叫同一個 helper 補標頭。 */
const apiGet = (page, path) => page.request.get(path, { headers: authHeadersFor(new URL(path, ORIGIN).href, AUTH) });
// 送簽要產 PDF 並呼叫點點簽，可能超過 Playwright 預設的 30 秒
const apiPost = (page, path) => page.request.post(path, { headers: authHeadersFor(new URL(path, ORIGIN).href, AUTH), timeout: 120_000 });
const apiPostJson = (page, path, data) => page.request.post(path, { headers: authHeadersFor(new URL(path, ORIGIN).href, AUTH), data, timeout: 30_000 });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 回 { status, body }。body 不是 JSON 時是 null。 */
const asJson = async (response) => ({ status: response.status(), body: await response.json().catch(() => null) });

async function fetchLogin(withAuth) {
  const url = `${ORIGIN}/login`;
  return fetch(url, { headers: withAuth ? authHeadersFor(url, AUTH) : {}, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
}

/** 驗證碼存在各實例自己的記憶體，/demo/otp 可能打到另一個實例，所以整段登入能重做。 */
async function login(key) {
  const email = ACCOUNTS[key];
  const context = await newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      await page.goto('/login');
      await page.getByLabel('email').fill(email);
      await page.getByRole('button', { name: '寄送驗證碼' }).click();
      await page.getByText('驗證碼已寄出').waitFor({ timeout: 10_000 });
      let code = null;
      for (let i = 0; i < 10 && !code; i++) {
        code = parseOtpCode(await (await apiGet(page, '/demo/otp')).text(), email);
        if (!code) await page.waitForTimeout(1_000);
      }
      if (!code) throw new Error('/demo/otp 找不到這個帳號的驗證碼');
      // 輸入框自動聚焦，填滿 6 碼會自動送出
      await page.keyboard.type(code);
      await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20_000 });
      // 離開登入頁的當下可能還在轉址：等路徑停下來，才記為「登入後停留的頁」
      landings[key] = await settledPath(async () => new URL(page.url()).pathname, sleep);
      sessions[key] = { context, page };
      return;
    } catch (error) {
      lastError = error;
    }
  }
  await context.close();
  throw lastError;
}

const collectDetailLinks = (page, listPath, accept, limit) => collectDetailLinksIn(page, listPath, accept, limit, ORIGIN);

async function expectPage(page, href, { h1 = true } = {}) {
  const response = await page.goto(href);
  if (!response || !response.ok()) throw new Error(`${new URL(href, ORIGIN).pathname} 回應 ${response?.status() ?? '無'}`);
  if (new URL(page.url()).pathname.startsWith('/login')) throw new Error(`${href} 被導向登入頁`);
  if (h1) await page.locator('h1').first().waitFor({ timeout: 20_000 });
}

const check = (name, fn, requires = []) => runCheck(results, name, fn, { requires, secrets: SECRETS });

// #1547：每個帳號登入後停留的頁，必須是落點規則指定的頁。預期的頁執行時從規則檔讀，不在這裡抄。
// 落點項目只看登入時記下的路徑；其他項目的前置條件仍是「登入」，所以落點失敗不影響它們。
const LANDING_PATHS = loadLandingPaths();
const landingCheck = (key, requires = [], extra) =>
  check(landingCheckName(key), async () => {
    const outcome = landingOutcome(key, landings[key], LANDING_PATHS);
    if (extra) await extra();
    return outcome;
  }, requires);

await check(FIRST_LAYER, async () => {
  const withAuth = await fetchLogin(true);
  if (withAuth.status !== 200) throw new Error(`帶驗證用帳密打 /login 回應 ${withAuth.status}，必須是 200`);
  if (!PASSWORD) return; // 本機沒有 Basic Auth，不測 401
  const without = await fetchLogin(false);
  if (without.status !== 401) throw new Error(`不帶帳密打 /login 回應 ${without.status}，必須是 401`);
});

for (const [key, label] of [['admin', 'a.admin'], ['haoju', 'haoju.admin'], ['lin', 'lin']]) {
  await check(`${label} 登入`, () => login(key), [FIRST_LAYER]);
  await landingCheck(key, [`${label} 登入`]);
}

await check('a.admin 案件列表', async () => {
  state.caseLinks = await collectDetailLinks(sessions.admin.page, '/cases', (p) => /^\/cases\/[^/]+$/.test(p), 12);
}, ['a.admin 登入']);

await check('a.admin 案件詳情', async () => {
  await expectPage(sessions.admin.page, state.caseLinks[0]);
}, ['a.admin 案件列表']);

await check('haoju.admin 不動產詳情', async () => {
  state.propertyLinks = await collectDetailLinks(sessions.haoju.page, '/properties', (p) => ULID.test(p), 8);
  await expectPage(sessions.haoju.page, state.propertyLinks[0]);
}, ['haoju.admin 登入']);

await check('haoju.admin 刊登區', async () => {
  const { page } = sessions.haoju;
  for (const href of state.propertyLinks) {
    await expectPage(page, href);
    // 刊登區是帶 aria-label="刊登" 的區塊（資料庫的資產才有）
    if (await page.locator('[aria-label="刊登"]').first().isVisible().catch(() => false)) return;
  }
  throw new Error(`檢查了 ${state.propertyLinks.length} 件不動產，都沒有刊登區`);
}, ['haoju.admin 不動產詳情']);

// #1091：屋主示範帳號登入後，物件列表看得到自己名下的示範物件（補示範資料之後仍要看得到）
await check('lin 物件列表', async () => {
  const links = await collectDetailLinks(sessions.lin.page, '/properties', (p) => ULID.test(p), 8);
  await expectPage(sessions.lin.page, links[0]);
}, ['lin 登入']);

await check('下載已簽 PDF', async () => {
  const tried = [];
  for (const key of ['admin', 'lin', 'haoju']) {
    const session = sessions[key];
    if (!session) continue;
    const { page } = session;
    const caseLinks = key === 'admin' && state.caseLinks.length > 0 ? state.caseLinks : await collectDetailLinks(page, '/cases', (p) => /^\/cases\/[^/]+$/.test(p), 12).catch(() => []);
    const contracts = [];
    for (const href of caseLinks) {
      await page.goto(href);
      for (const a of await page.locator('a[href^="/contracts/"]').all()) {
        const link = await a.getAttribute('href');
        const path = link ? new URL(link, ORIGIN).pathname : '';
        if (/^\/contracts\/[^/]+$/.test(path) && !contracts.includes(path)) contracts.push(path);
      }
    }
    for (const path of contracts.slice(0, 20)) {
      await page.goto(path);
      const pdf = page.locator('a[href$="/signed-pdf"]').first();
      if ((await pdf.count()) === 0) continue;
      const response = await apiGet(page, new URL(await pdf.getAttribute('href'), ORIGIN).pathname);
      tried.push(response.status());
      if (response.ok() && isPdf(await response.body())) return;
    }
  }
  throw new Error(tried.length > 0 ? `已簽 PDF 的下載回應 ${tried.join('、')}，內容不是 PDF` : '三個帳號的案件裡都找不到已簽 PDF 的下載連結');
}, ['a.admin 登入', 'haoju.admin 登入', 'lin 登入']);

// #1132：設計系統展示站。平台營運者 admin@example.com 登入後只看展示站：不帶參數開設計變數，按頁首的「ReUI 預設」，逐頁開 16 頁，最後切回「Linear 尺寸」。
// 除了切換尺寸不按任何會寫入的動作（品牌色不儲存）。不存截圖、不上傳成品；每頁量到的值（頁首高、標題、內文、按鈕高、文字色）和 theme-reui.css 比對，寫進摘要那一列。
// 排在點點簽等長時間項目之前。
const DS_EXPECTED = loadExpected();
const DS_OFFICIAL_EXPECTED = loadOfficialExpected();
const DS_LOGIN = '設計系統展示站：平台營運者登入';
const DS_SWITCH = `設計系統展示站：切到「ReUI 預設」`;
await check(DS_LOGIN, () => login('operator'), [FIRST_LAYER]);
// 平台營運者的落點是簡單落點頁：頁面上要有目前身分與登出。登入後還沒離開那一頁，所以在這裡立刻看
await landingCheck('operator', [DS_LOGIN], async () => {
  await homeContentFlow(sessions.operator.page);
});
await check(DS_SWITCH, async () => {
  const { page } = sessions.operator;
  await openSwitchPage(page);
  await switchTheme(page, 'reui');
}, [DS_LOGIN]);
for (const spec of DESIGN_SYSTEM_PAGES) {
  await check(`設計系統展示站：${spec.label}`, () => visitPage(sessions.operator.page, spec, { expected: spec.official || spec.standalone ? DS_OFFICIAL_EXPECTED : DS_EXPECTED }), [DS_SWITCH]);
}
await check('設計系統展示站：切回「Linear 尺寸」', () => switchBackToLinear(sessions.operator.page), [DS_SWITCH]);

// #1026：示範站必須連到點點簽沙盒。找一份簽署中的合約，取得簽署連結（任務真的建在沙盒），再重寄簽署通知。
// 三個帳號各試一遍，因為簽署中的合約分屬不同組織。「簽完到合約生效」不在這裡：見 docs/deployment.md 的「部署後驗收」。
const SANDBOX_CHECK = '點點簽沙盒：簽署連結與重寄';
await check(SANDBOX_CHECK, async () => {
  const errors = [];
  for (const key of ['admin', 'haoju', 'lin']) {
    const { page } = sessions[key];
    try {
      const outcome = await sandboxSigningFlow({
        meta: async () => asJson(await apiGet(page, '/api/meta')),
        listContracts: async () => {
          const { status, body } = await asJson(await apiGet(page, '/api/contracts'));
          if (status !== 200) throw new Error(`合約列表回應 ${status}`);
          return body?.data ?? [];
        },
        getSignLink: async (id) => asJson(await apiGet(page, `/api/contracts/${id}/sign-link`)),
        resend: async (id) => asJson(await apiPost(page, `/api/contracts/${id}/resend`)),
        // 連結一取得就保留：重寄略過或失敗都不丟掉，後面的「簽署連結讀得到任務編號」才照常執行（#1104）
        onLink: (url) => {
          state.signLink = url;
        },
      });
      return outcome.skip ? { skip: outcome.skip } : undefined;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  // 「沒有簽署中的合約」只代表這個帳號沒有，不蓋過其他帳號的真正原因
  throw new Error(errors.find((m) => !m.startsWith('沒有簽署中的合約')) ?? errors[0]);
}, ['a.admin 登入', 'haoju.admin 登入', 'lin 登入']);

// #1059：簽署連結讀得到任務編號。「簽完到合約生效」靠它讀任務編號（官方文件沒載明連結內容，是假設，見 docs/dottedsign-integration.md），
// 所以先確認：只解析上一項拿到的連結，不呼叫點點簽、不同意 Quick Sign。失敗時下一項不執行，不會送簽、不會用掉驗收合約。
// 前置條件是「已取得連結」，不是「上一項通過」：重寄略過或失敗時，連結仍已取得，這一項與下一項照常執行（#1104）。
const LINK_CHECK = '簽署連結讀得到任務編號';
await check(LINK_CHECK, async () => {
  if (!state.signLink) throw new Error('上一項沒有取得簽署連結');
  parseSignLink(state.signLink);
});

// 審閱期要滿三日才能線上送簽，所以不在這一次執行內新建合約：用種子在驗收專用組織備好的合約，先接著簽簽署中的，沒有才取待送簽的草稿，
// 用完時判失敗，訊息寫出補法。簽署連結只在記憶體裡，不印出。驗收帳號還沒建立（示範站還沒補驗收組織）時同樣判失敗。
await check('點點簽沙盒：簽完到合約生效', async () => {
  await login('acceptance');
  const { page } = sessions.acceptance;
  const outcome = await contractToEffectFlow({
    now: Date.now,
    sleep,
    // 沒有驗收組織的帳號（還沒重建）登入後沒有組織身分，列表回 401 或 403
    accountPresent: async () => ![401, 403].includes((await apiGet(page, '/api/contracts')).status()),
    meta: async () => asJson(await apiGet(page, '/api/meta')),
    // #1445：要建新任務時先查額度。往回 24 小時已建立的任務達到自動流程的門檻、或查不到時，不送簽，這次沒驗
    quota: async () => asJson(await apiGet(page, '/api/signing-quota')),
    listContracts: async () => {
      const { status, body } = await asJson(await apiGet(page, '/api/contracts'));
      if (status !== 200) throw new Error(`合約列表回應 ${status}`);
      return body?.data ?? [];
    },
    send: async (id) => asJson(await apiPost(page, `/api/contracts/${id}/send`)),
    getSignLink: async (id) => asJson(await apiGet(page, `/api/contracts/${id}/sign-link`)),
    quickSign,
    onRemaining: (n) => {
      remaining.contracts = n;
    },
    getContract: async (id) => asJson(await apiGet(page, `/api/contracts/${id}`)),
    caseOfContract: async (id) => {
      const list = await asJson(await apiGet(page, '/api/cases'));
      for (const row of (list.body?.data ?? []).filter((c) => c.contractStatus && c.contractStatus !== 'draft')) {
        const detail = await asJson(await apiGet(page, `/api/cases/${row.id}`));
        if ((detail.body?.data?.contracts ?? []).some((c) => c.id === id)) return { id: row.id, state: detail.body.data.case?.state };
      }
      return null;
    },
  });
  state.leaseCase = outcome.caseId ?? null;
  return outcome;
}, [LINK_CHECK, FIRST_LAYER]);
// 驗收專用屋主組織的帳號在上一項裡登入；上一項沒有執行或登入失敗時，這一項判失敗，訊息寫「這次沒有登入成功，沒有驗到落點」
await landingCheck('acceptance');

// #1045：租期中與結束的每一步經畫面走一遍。案件是上一項剛生效的驗收案件（租賃自管，驗收專用組織），每次驗收用一份新的，所以重跑不衝突，
// 也不碰示範資料與使用者自己建立的資料。上一項失敗（驗收合約用完、驗收帳號還沒建立）時，這四項判失敗，不算通過。
const LIFECYCLE_REQUIRES = ['點點簽沙盒：簽完到合約生效'];
const lifecycle = (name, flow, extra = []) =>
  check(name, async () => {
    if (!state.leaseCase) throw new Error(ACCEPTANCE_NO_CASE);
    const { page } = sessions.acceptance;
    const caseId = state.leaseCase;
    const get = async (path) => asJson(await apiGet(page, path));
    return flow({
      page,
      caseId,
      today: taipeiToday(),
      api: {
        inspections: (id) => get(`/api/cases/${id}/inspections`),
        repairs: (id) => get(`/api/cases/${id}/repairs`),
        ledger: (id) => get(`/api/cases/${id}/ledger`),
        caseDetail: (id) => get(`/api/cases/${id}`),
        // 驗收組織沒有可用的收款帳戶時，備一個現金收取的帳戶。有就不再建，所以只建一次
        ensureAccount: async () => {
          const list = await get('/api/payment-accounts');
          if (list.status !== 200) throw new Error(`收款帳戶列表回應 ${list.status}`);
          if ((list.body?.data ?? []).some((a) => a.active)) return;
          const created = await asJson(await apiPostJson(page, '/api/payment-accounts', { name: '收款帳戶', holderKind: 'lessor', holderName: '周○生', method: 'cash' }));
          if (created.status !== 201) throw new Error(`備收款帳戶回應 ${created.status} ${String(created.body?.error ?? '').slice(0, 120)}`.trim());
        },
      },
    });
  }, [...LIFECYCLE_REQUIRES, ...extra]);

const MOVE_IN_CHECK = '案件生命週期：入住點交';
await lifecycle(MOVE_IN_CHECK, moveInFlow);
await lifecycle('案件生命週期：報修處理', repairFlow);
await lifecycle('案件生命週期：收租登錄', receiptFlow);
// 退租點交對照入住點交，所以入住點交沒有通過時不走
await lifecycle('案件生命週期：退租到結案', moveOutFlow, [MOVE_IN_CHECK]);

// 委託終止與「業者不能代為處理修繕時，屋主推進同一筆修繕」（#1083）用種子備好的驗收專用組織（#1188）：
// 代管業者名下一批生效中的委託管理案件（每次終止一件），以及一件已終止委託之下的代管租賃案件與數筆報修（每次由屋主推進一筆）。
// 備好的資料用完或驗收帳號還沒建時判失敗，不略過：訊息寫出補資料的做法。示範代號的案件與使用者自己建立的資料不碰。
async function loginForMandate(key) {
  if (sessions[key]) return;
  try {
    await login(key);
  } catch (error) {
    // 等的元件一起帶出去（#1355）：這裡包成新的錯誤後，runCheck 讀不到原本的 Call log
    const { first, waiting } = failureReason(error instanceof Error ? error.message : error);
    const reason = `${first}${waiting ? `（等的是 ${waiting}）` : ''}`;
    throw new Error(`驗收專用的帳號登入失敗：${reason}。如果原因是示範站還沒補驗收專用的委託案件（帳號沒建）：${FIXTURE_HINT}`);
  }
}
const getJson = (page) => async (path) => asJson(await apiGet(page, path));

await check('案件生命週期：委託終止', async () => {
  await loginForMandate('mandateHost');
  const { page } = sessions.mandateHost;
  const get = getJson(page);
  return terminateFlow({
    page,
    api: { cases: () => get('/api/cases'), caseDetail: (id) => get(`/api/cases/${id}`) },
    onRemaining: (n) => {
      remaining.terminations = n;
    },
  });
}, [FIRST_LAYER]);

await check('案件生命週期：業者不能代為處理修繕時，屋主推進同一筆修繕', async () => {
  await loginForMandate('mandateHost');
  await loginForMandate('mandateOwner');
  const host = getJson(sessions.mandateHost.page);
  const owner = getJson(sessions.mandateOwner.page);
  return ownerRepairFlow({
    ownerPage: sessions.mandateOwner.page,
    api: { cases: () => host('/api/cases'), hostRepairs: (id) => host(`/api/cases/${id}/repairs`), ownerRepairs: (id) => owner(`/api/cases/${id}/repairs`) },
    onRemaining: (n) => {
      remaining.repairs = n;
    },
  });
}, [FIRST_LAYER]);
// 兩個委託驗收帳號在上面兩項裡登入
await landingCheck('mandateHost');
await landingCheck('mandateOwner');

await check('前台租屋頁的地圖載入完成', async () => {
  const context = await newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await expectPage(page, '/rent/search');
    // 沒有任何標了位置的已發布租屋時，頁面只有列表，不放地圖
    const zoom = page.getByRole('button', { name: '放大地圖' });
    if ((await zoom.count()) === 0) await zoom.waitFor({ timeout: 20_000 }).catch(() => { throw new Error('頁面沒有地圖：可能沒有標了位置的已發布租屋'); });
    await page.locator('.maplibregl-canvas').first().waitFor({ timeout: 20_000 });
    await page.getByText('地圖載入中').waitFor({ state: 'detached', timeout: 30_000 });
    if (await page.getByText('地圖暫時無法顯示').count()) throw new Error('地圖暫時無法顯示');
  } finally {
    await context.close();
  }
}, [FIRST_LAYER]);

// #1303：找租屋頁的每一間公開租屋都標在地圖上。沒登入，只讀前台公開頁與公開的 /api/rent/listings。
await check('前台租屋頁：公開租屋都標在地圖上', async () => {
  const context = await newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    return await mapCoverageFlow({
      page,
      api: {
        listings: async () => {
          const { status, body } = await asJson(await apiGet(page, '/api/rent/listings'));
          if (status !== 200) throw new Error(`/api/rent/listings 回應 ${status}`);
          return body?.data ?? [];
        },
      },
    });
  } finally {
    await context.close();
  }
}, ['前台租屋頁的地圖載入完成']);

// #1327：列表與租屋頁的示範照片都載得到（瀏覽器真的解碼出圖）。沒登入，只讀，不上傳、不改刊登。換照片前後都要通過
await check('前台租屋頁：示範照片都載得到', async () => {
  const context = await newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    return await photosFlow({
      page,
      api: {
        listings: async () => {
          const { status, body } = await asJson(await apiGet(page, '/api/rent/listings'));
          if (status !== 200) throw new Error(`/api/rent/listings 回應 ${status}`);
          return body?.data ?? [];
        },
      },
    });
  } finally {
    await context.close();
  }
}, [FIRST_LAYER]);

for (const { context } of Object.values(sessions)) await context.close();
await browser.close();

const summary = `${renderSummary(results, ORIGIN)}${refillLines(remaining, { allowed: REFILL_ALLOWED }).join('\n')}\n`;
// 低於下限時通知 ci-deploy 的 refill 工作啟動一次補資料。這裡只寫一個 true 或 false，啟動的動作不在這支腳本裡（沒有 GitHub 權限）。
// 「這次沒驗」不算失敗，結束碼 0（#1445）
const { exitCode, refill } = acceptanceOutcome(results, remaining, { allowed: REFILL_ALLOWED });
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `refill=${refill}\n`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
console.log(summary);
for (const name of failedItems(results)) console.error(`::error::示範站驗收失敗：${name}`);
for (const name of unverifiedItems(results)) console.error(`::warning::示範站驗收這次沒驗：${name}`);
process.exit(exitCode);
