import { existsSync, mkdirSync, readdirSync, readFileSync, appendFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type BrowserContext, type Page, type Request, type Response } from '@playwright/test';
import { INQUIRY_NOTICE_VERSION } from '../../src/lib/inquiries/notice';
import {
  breakMode,
  CLEANUP_FILES,
  CLEANUP_TIMEOUT_MS,
  createRecorder,
  DEMO_OPERATOR_EMAIL,
  DEMO_SIGN_STEP_TIMEOUT_MS,
  deskMissingMessage,
  exampleResults,
  fromSnapshots,
  missingShots,
  renderWalkthroughSummary,
  SANDBOX_QUOTA_NOTE,
  sandboxQuotaExhausted,
  SELF_RENTAL_EXAMPLES,
  SEND_RESPONSE_TIMEOUT_MS,
  SEND_SETTLE_MS,
  SEND_STEP_TIMEOUT_MS,
  scrubWalkthroughText,
  selfRentalTimeoutMs,
  SELF_RENTAL_RULES_TIMEOUT_MS,
  sharedListPage,
  walkScope,
} from '../../scripts/ci/demo-walkthrough-core.mjs';
import { isTileUrl } from '../../scripts/ci/map-shots-core.mjs';
import { newUserContext, signIn } from '../baseline/session';
import { seedProperty, uniqueBuildingNo, uniqueSuffix } from '../helpers/api';
import { must, startOwner, taipeiDate, type Actor } from '../helpers/business';
import { clickUntil } from '../helpers/ui';
import { chooseOnline, expectSendable, fillFields, finishDraft, openEditor, openLink, placeSignatureBoxes, recordReviewDate, visit, type FieldEntry } from './draft-ui';
import { walkRules } from './self-rental-rules';
import { CLAIMED_OWNER, expectInAssets, expectInRegistrations, failFirst, fillRegistration, fillTranscript, fillViewing, HOLDER_MASKED, inquiryRow, TRANSCRIPT, verify, type Example, type StepOptions, type Walk } from './self-rental-ui';
import { loadTarget, type WalkTarget } from './target';

// 屋主自租走查（#1278 第一段，使用者 2026-12-24：「從自租開始」）：屋主自己出租，從登錄物件走到雙方簽完，每一步留截圖。
// 和 five-businesses.walk.ts 的「租賃」不同：那一條用 API 登錄並核對物件，從資產的「發起流動」直接建案件；
// 這一條照屋主實際會走的路：登錄物件、平台營運者核對、刊登並發布、承租人在前台詢問、屋主從詢問擬約、填草稿、送簽、簽署、生效。
// 規則（派工單的完成條件）：
// - 九步裡除了簽署，全部走畫面，只用角色、文字與 label 找元素（草稿四步沿用 draft-ui.ts）。登入、建屋主組織、讀回編號這些不是被驗收的步驟。
// - 簽署在 local 對象走 mock，標成 api，摘要的「用 API 代替」寫明。送簽後另外確認畫面上有「取得簽署連結」並照實記錄按下去的結果。
// - 某一步走不通：這一步仍記成失敗，再用標明「用 API 接續」的步驟往下走，看得到後面的畫面。接續的步驟不讓這一步變成通過。
// - 現況確認附件只有轉租案件的租賃合約才有（src/lib/types.ts 的 statusAnnex 說明），屋主自租的住宅租賃契約書沒有這個欄位，所以不填。
// - 資產列表的列點下去是右側摘要，不是連結，所以第 3 段開頭直接開 /properties/<id>；第 9 段則從合約文件頁的「所屬案件」連結進案件頁。
// 不在 npm run e2e 裡（playwright.config.ts 的 walkthrough 專案），由 scripts/e2e/run-e2e.sh walkthrough 與 .github/workflows/walkthrough.yml 啟動。
// 對示範站（WALK_TARGET=demo，只由 .github/workflows/demo-walkthrough.yml 在 demo 分支啟動）的差異，本機的走法不變：
// - 平台營運者用示範資料的審核部帳號（DEMO_OPERATOR_EMAIL）。
// - 地圖用真的圖資：第 3 步等圖磚載到，再按「標在地圖中心」，驗證地圖能標位置並發布。本機照舊把圖資換成空的。
// - 第 8 步在畫面上按「取得簽署連結」，到點點簽沙盒簽完兩位簽署人，等網站收到完成通知（target-demo.ts 的 signContractOnScreen）。
// #1767（示範站照屋主的操作走完，每件事都有證據）：
// - 主線多驗中間結果：成立通知、前台地址只到路段、詢問清單與通知、記看屋時間、審閱期沒滿不能送簽、下架、簽署順序。
// - 第二條走查（self-rental-rules.ts）走擋得住的規則、加單位與紙本簽，不用點點簽的額度。
// - 步驟標例子編號；改壞模式（WALK_BREAK=1，只准本機與 CI）先在條件還沒具備時跑同一組檢查，留下「先失敗」的執行編號。
// - 每一步記下示範站的版本；失敗的步驟記下畫面原文。結束前（含中途失敗）把自己那筆刊登下架。

test.use({
  storageState: { cookies: [], origins: [] },
  // 刊登要在地圖上標位置，前台找租屋頁也有地圖：執行機沒有顯示卡，地圖要用軟體繪圖才有 WebGL（同 playwright.config.ts 的 map-shots）
  launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
});
test.describe.configure({ mode: 'default' });

const OUT = path.join(process.env.WALK_OUT ?? 'walkthrough-out', 'self-rental');
const SCREENS = path.join(process.env.WALK_OUT ?? 'walkthrough-out', 'screens');
const RESULTS_DIR = path.join(OUT, 'results');
const OBSERVED = path.join(OUT, 'observed.jsonl');
const DEMO = process.env.WALK_TARGET === 'demo';
/**
 * 這次走到哪裡（示範站 workflow 的手動輸入 until，經 WALK_UNTIL 傳入）。沒有設定時九步全走（本機照舊）。
 * 走到送簽前：第 1 到 6 步。示範站只在送簽時建立點點簽的任務，所以這一種不對點點簽發任何請求。
 */
const SCOPE = walkScope(process.env.WALK_UNTIL);
const BEFORE_SEND_REASON = '這次選「走到送簽前」：第 7 步送簽會在點點簽沙盒建立任務、用掉 1 份額度，第 7 到 9 步這次沒有執行';
/** 送簽之後才拍得到的必備截圖：走到送簽前時不要求。九步全走時照舊全部要求。 */
const AFTER_SEND_SHOTS = ['self-sent', 'self-sign-link-entry', 'self-active'];
const OPERATOR_EMAIL = DEMO ? DEMO_OPERATOR_EMAIL : (process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com');
const MAIN_TEST = '屋主自租：從登錄物件到雙方簽完';
const RULES_TEST = '屋主自租：擋得住的規則、加單位與紙本簽';
/** 改壞模式：每個新檢查先在條件還沒具備時跑一次，必須失敗。這種執行一定是紅的。 */
const BREAK = breakMode(process.env.WALK_BREAK, DEMO ? 'demo' : 'local');
/** 結束前的收拾（示範站）：兩條走查各自寫獨立紀錄檔，少任何一份 workflow 都要印出對應的刊登名稱請人工確認。 */
const CLEANUP_MAIN = path.join(OUT, CLEANUP_FILES.main);
const CLEANUP_RULES = path.join(OUT, CLEANUP_FILES.rules);
/** 這次實際建的名稱（示範站）：兩條走查開跑時寫進 run.json，彙整測試與 workflow 讀它（主測試失敗時後續測試在另一個 worker 跑，尾碼會重新產生）。 */
const RUN_FILE = path.join(OUT, 'run.json');

function updateRunFile(patch: Record<string, string>): void {
  mkdirSync(OUT, { recursive: true });
  const current = existsSync(RUN_FILE) ? (JSON.parse(readFileSync(RUN_FILE, 'utf8')) as Record<string, string>) : {};
  writeFileSync(RUN_FILE, JSON.stringify({ ...current, ...patch }));
}
/**
 * 示範站的畫面原文只取標題與回饋訊息，不取整頁：共用清單頁有別人的資料。看得出卡在哪一頁、畫面說了什麼。
 */
const FEEDBACK_SELECTOR = 'h1, [role="alert"], [role="status"], [role="alertdialog"], .ant-form-item-explain-error';
const sfx = uniqueSuffix();

const BUSINESS = { key: 'self_rental', label: '屋主自租' };
const RULES = { key: 'self_rental_rules', label: '規則與紙本簽' };
/** 這條走查的必備截圖：九步各一張代表畫面。 */
const REQUIRED = [
  { id: 'self-register-form', business: BUSINESS.key, description: '1. 登錄物件頁填好資料' },
  { id: 'self-transcript-sent', business: BUSINESS.key, description: '1. 同意個資告知、上傳謄本之後' },
  { id: 'self-desk-confirm', business: BUSINESS.key, description: '2. 審核台的判定確認視窗' },
  { id: 'self-listing-published', business: BUSINESS.key, description: '3. 刊登已發布' },
  { id: 'self-inquiry-done', business: BUSINESS.key, description: '4. 承租人送出詢問' },
  { id: 'self-draft-created', business: BUSINESS.key, description: '5. 從詢問擬約' },
  { id: 'self-draft-review-date', business: BUSINESS.key, description: '6. 最後記錄交付契約全文的日期' },
  { id: 'self-sent', business: BUSINESS.key, description: '7. 確認送簽後的畫面' },
  { id: 'self-sign-link-entry', business: BUSINESS.key, description: '8. 送簽後的「取得簽署連結」入口' },
  { id: 'self-active', business: BUSINESS.key, description: '9. 案件頁生效中' },
];

// 假資料：名稱與地址帶「測試」，email 用保留網域，姓名不用真人
const PROPERTY_NAME = `測試 自租套房 ${sfx}`;
const ADDRESS = `台北市大安區和平東路二段 151 號 3 樓（測試 ${sfx}）`;
const LISTING_TITLE = `測試 大安區自租套房 ${sfx}`;
/** 第二條走查的刊登標題。前半和 LISTING_TITLE 不同，兩筆不會互相對到。 */
const RULES_LISTING_TITLE = `測試 紙本簽整層住家 ${sfx}`;
const VIEWING = { at: '2030-12-20T14:00', shown: /2030\/12\/20（五）\s*14:00/, place: '捷運大安站 2 號出口' };
const TENANT = { name: `測試承租人${sfx}`, phone: '0912-345-678', email: `walk-self-tenant-${sfx}@example.com` };
const BUILDING_NO = uniqueBuildingNo();
/** 交付契約全文的日期：線上送簽要滿三個曆日，所以填 4 天前（只限這次執行自己建的假資料）。 */
const REVIEW_DATE = () => taipeiDate(-4);

const SHOT_HEIGHT = 2600;
const NORMAL_VIEWPORT = { width: 1440, height: 900 };
const SECRETS: string[] = [process.env.DEMO_VERIFY_PASSWORD ?? '', OPERATOR_EMAIL, TENANT.email];

let target: WalkTarget;
let owner: Actor;
/** 第二條走查的另一位屋主：只填同一個建號，不交謄本。 */
let other: Actor | undefined;
let operator: { context: BrowserContext; page: Page } | undefined;
let tenant: { context: BrowserContext; page: Page } | undefined;
/** 屋主、營運者、承租人目前用的頁面。步驟逾時時 onTimeout 會換新頁，所以放在模組層，每一步都讀當下的值。 */
let ownerPage: Page;
let deskPage: Page;
let tenantPage: Page;
/** 截圖用的頁面：每個步驟開頭指定。 */
let screen: Page;
/** 這次登錄的物件：結束前下架刊登用（示範站）。title 是這條走查的刊登標題，截圖與收拾的提醒用。 */
const created = { propertyId: '', others: [] as string[], title: LISTING_TITLE };
/** 不會出現在畫面上的字串：屋主帳號還沒建好時，「自己那一列」一列都不對到。 */
const NO_MATCH = `\u0000沒有這一列${Math.random()}`;
/**
 * 示範站的共用清單頁（scripts/ci/demo-walkthrough-core.mjs 的 sharedListPage）上，自己那一列或那張卡。
 * 截圖只拍它；找不到（例如判定後已不在待核對）時整個內容區遮住。本機不用。
 */
const OWN_ON_SHARED = {
  desk: (page: Page) => page.getByRole('listitem').filter({ hasText: owner?.orgName ?? NO_MATCH }).first(),
  rent: (page: Page) => page.getByRole('link', { name: new RegExp(created.title) }).first(),
};

/** 等到載入中的骨架與忙碌標示都消失，再拍（同 five-businesses.walk.ts）。 */
async function waitContentReady(page: Page): Promise<void> {
  await page.locator('h1').first().waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.locator('.animate-pulse, [data-slot="skeleton"], [aria-busy="true"]').first().waitFor({ state: 'hidden', timeout: 20_000 }).catch(() => {
    throw new Error('載入中的骨架 20 秒內沒有消失，不拍截圖');
  });
}

const recorder = createRecorder({
  businesses: [BUSINESS, RULES],
  secrets: SECRETS,
  // 示範站：每一步記版本，失敗的步驟記畫面原文。本機不傳，紀錄與摘要照舊
  ...(DEMO
    ? {
        version: () => target?.version?.() ?? Promise.resolve('讀不到'),
        screenText: async () => (await screen.locator(FEEDBACK_SELECTOR).allInnerTexts()).filter((t) => t.trim()).join(' ／ '),
      }
    : {}),
  // 步驟逾時時，逾時的操作還在原來的頁面上跑。三個帳號的頁面都換成新頁（舊頁面關掉，操作隨之失敗），後面的步驟才不受干擾（同 five-businesses.walk.ts）
  onTimeout: async () => {
    for (const actor of [owner, other, operator, tenant]) {
      if (!actor) continue;
      const stale = actor.page;
      actor.page = await actor.context.newPage();
      await stale.close().catch(() => undefined);
    }
    if (owner) ownerPage = owner.page;
    if (operator) deskPage = operator.page;
    if (tenant) tenantPage = tenant.page;
  },
  onUpdate: (key: string, snapshot: unknown) => {
    mkdirSync(RESULTS_DIR, { recursive: true });
    writeFileSync(path.join(RESULTS_DIR, `${key}.json`), JSON.stringify(snapshot));
  },
  shoot: async (file: string) => {
    const full = path.join(SCREENS, file);
    mkdirSync(path.dirname(full), { recursive: true });
    await waitContentReady(screen);
    await screen.setViewportSize({ width: NORMAL_VIEWPORT.width, height: SHOT_HEIGHT });
    try {
      await waitContentReady(screen);
      // 示範站的成品放在公開的 repo：共用清單頁只拍自己那一列或那張卡，找不到時遮住內容區與每一列。本機照舊拍整頁
      if (DEMO) {
        const kind = sharedListPage(screen.url());
        if (kind) {
          const own = OWN_ON_SHARED[kind as keyof typeof OWN_ON_SHARED](screen);
          if (await own.isVisible().catch(() => false)) await own.screenshot({ path: full });
          else await screen.screenshot({ path: full, mask: [screen.locator('main'), screen.getByRole('listitem'), screen.getByRole('link')] });
          return;
        }
      }
      await screen.screenshot({ path: full });
    } finally {
      await screen.setViewportSize(NORMAL_VIEWPORT).catch(() => undefined);
    }
  },
});

/** 畫面上看到的回饋文字（例如按「取得簽署連結」後的結果），寫進摘要的「畫面觀察」。先遮掉 email、連結與驗證碼。 */
function observe(step: string, text: string): void {
  mkdirSync(OUT, { recursive: true });
  appendFileSync(OBSERVED, `${JSON.stringify({ step, text: scrubWalkthroughText(text.replace(/\s+/g, ' ').trim()).slice(0, 300) })}\n`);
}

/** 地圖圖資改成空的，結果不受外部服務影響（做法同 e2e/flows/listing-photos.e2e.ts）。 */
async function stubMapTiles(context: BrowserContext): Promise<void> {
  await context.route('https://tiles.openfreemap.org/**', (route) =>
    route.request().url().endsWith('/planet')
      ? route.fulfill({ json: { tilejson: '3.0.0', tiles: ['https://tiles.openfreemap.org/empty/{z}/{x}/{y}.pbf'], minzoom: 0, maxzoom: 14, attribution: '' } })
      : route.fulfill({ body: '' }),
  );
}

/** 記下頁面發出的圖磚請求與結果（示範站用真的地圖時）。status：HTTP 狀態，連線失敗是 null。 */
function watchTiles(page: Page): { events: Array<{ url: string; status?: number | null }>; stop: () => void } {
  const events: Array<{ url: string; status?: number | null }> = [];
  const onResponse = (r: Response) => {
    if (isTileUrl(r.url())) events.push({ url: r.url(), status: r.status() });
  };
  const onFailed = (r: Request) => {
    if (isTileUrl(r.url())) events.push({ url: r.url(), status: null });
  };
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  return {
    events,
    stop: () => {
      page.off('response', onResponse);
      page.off('requestfailed', onFailed);
    },
  };
}

/** 示範站：把這次自己建的刊登下架，不留在公開的找租屋頁。只動這次登錄的物件的刊登。回傳一句結果。 */
async function unlistOwnListing(): Promise<string> {
  if (!owner) return '屋主帳號還沒建好，沒有刊登要下架';
  const ids = [created.propertyId, ...created.others].filter(Boolean);
  if (ids.length === 0) return '還沒登錄物件，沒有刊登要下架';
  const lines = [];
  for (const id of ids) lines.push(await unlistListingOf(id));
  // 每間房子一句，相同的合成一句
  return [...new Set(lines)].join('；');
}

async function unlistListingOf(propertyId: string): Promise<string> {
  // 用 context.request：頁面可能已被逾時處理關掉。第一層保護的標頭由 target-demo.ts 補在同一個物件上
  const request = owner.context.request;
  const read = await request.get(`/api/properties/${propertyId}/listing`, { timeout: 60_000 });
  const listing = ((await read.json().catch(() => null)) as { data?: { id: string; status: string } | null } | null)?.data;
  if (!read.ok()) return `讀不到刊登（${read.status()}），請人工確認找租屋頁有沒有「${created.title}」`;
  if (!listing) return '沒有建立刊登';
  if (listing.status !== 'published') return `刊登不在找租屋頁（狀態 ${listing.status}），不用下架`;
  const res = await request.post(`/api/listings/${listing.id}/unlist`, { timeout: 60_000 });
  return res.ok() ? '刊登還在找租屋頁，已手動下架' : `下架失敗（${res.status()}），請人工下架「${created.title}」`;
}

const on = (page: Page) => {
  screen = page;
  return page;
};

/** 一段畫面步驟：依序走，任一步失敗就記成失敗，接著用 API 補完這一段（標明「用 API 接續」，影響到的檢查一律記為 apiFallback），後面的段照走。 */
async function screenGroup(
  b: Walk,
  steps: Array<[label: string, run: () => Promise<void>, options?: StepOptions]>,
  fallback: { label: string; run: () => Promise<void> },
): Promise<boolean> {
  for (let i = 0; i < steps.length; i += 1) {
    const [label, run, options] = steps[i];
    // 改壞模式的那一次與已知缺口本來就會失敗，不擋後面的步驟，不接續
    if (!(await b.step(label, 'screen', run, { shot: true, keepGoing: true, ...options })) && !options?.broken && !options?.knownGap) {
      const affectedChecks = [...new Set(steps.slice(i).filter(([, , o]) => !o?.broken).flatMap(([, , o]) => o?.checks ?? []))];
      await b.step(`用 API 接續：${fallback.label}`, 'api', fallback.run, {
        gap: `「${label}」在畫面上走不通，用 API 接續（這一步仍記成失敗）`,
        apiFallback: true,
        checks: affectedChecks,
      });
      return false;
    }
  }
  return true;
}

async function caseState(page: Page, caseId: string): Promise<string> {
  return (await must<{ data: { case: { state: string } } }>(page, '讀案件', 'GET', `/api/cases/${caseId}`)).data.case.state;
}

/** 合約所屬的案件編號（讀回，不是被驗收的步驟）。 */
async function caseOfContract(page: Page, contractId: string): Promise<string> {
  const list = await must<{ data: Array<{ id: string }> }>(page, '案件列表', 'GET', '/api/cases');
  for (const row of list.data) {
    const detail = await must<{ data: { contracts?: Array<{ id: string }> } }>(page, '讀案件', 'GET', `/api/cases/${row.id}`);
    if ((detail.data.contracts ?? []).some((c) => c.id === contractId)) return row.id;
  }
  throw new Error(`找不到合約 ${contractId} 所屬的案件`);
}

// 示範站：兩條走查結束後（通過、失敗或逾時都跑），把自己那筆刊登下架，結果寫進摘要
test.afterEach(async () => {
  if (!DEMO || ![MAIN_TEST, RULES_TEST].includes(test.info().title)) return;
  let line: string;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // 測試逾時後 afterEach 最多能用到測試上限那麼久（CLEANUP_TIMEOUT_MS 的說明），收拾自己限 2 分鐘
    line = await Promise.race([
      unlistOwnListing(),
      new Promise<string>((resolve) => (timer = setTimeout(resolve, CLEANUP_TIMEOUT_MS, `收拾超過 ${CLEANUP_TIMEOUT_MS / 1000} 秒沒有完成，請人工確認找租屋頁有沒有「${created.title}」`))),
    ]);
  } catch (error) {
    // 提醒與刊登名稱放句首，只截錯誤訊息那一段，提醒不會被截掉
    line = `請人工到找租屋頁確認「${created.title}」已下架。下架時發生錯誤：${scrubWalkthroughText(String(error instanceof Error ? error.message : error).split('\n')[0]).slice(0, 200)}`;
  }
  clearTimeout(timer);
  mkdirSync(OUT, { recursive: true });
  // 兩條走查各自寫獨立的收拾紀錄檔（cleanup-main.txt、cleanup-rules.txt），少任何一份都能對應出刊登名稱提醒人工確認
  const cleanupFile = test.info().title === MAIN_TEST ? CLEANUP_MAIN : CLEANUP_RULES;
  writeFileSync(cleanupFile, scrubWalkthroughText(line));
});

test.afterAll(async () => {
  for (const actor of [owner, other, operator, tenant]) await actor?.context.close().catch(() => undefined);
});

// 900 秒：九步全走畫面，加上這個行程的帳號準備。workflows-walkthrough.test.mjs 檢查所有 .walk.ts 的逾時加總
test(MAIN_TEST, async ({ browser }) => {
  test.setTimeout(900_000);
  // 示範站多加簽署那一步的上限（DEMO_SIGN_STEP_TIMEOUT_MS），步驟上限不大於測試上限
  if (DEMO) {
    test.setTimeout(selfRentalTimeoutMs('demo'));
    // 同一個輸出資料夾跑第二次時，不讓上一次的收拾結果混進這一次的摘要
    rmSync(CLEANUP_MAIN, { force: true });
    rmSync(CLEANUP_RULES, { force: true });
    updateRunFile({ propertyName: PROPERTY_NAME, listingTitle: LISTING_TITLE, rulesListingTitle: RULES_LISTING_TITLE, tenantName: TENANT.name, reviewDate: REVIEW_DATE() });
  }
  target = await loadTarget();
  SECRETS.push(...(target.secrets ?? []));
  // 不是被驗收的步驟：屋主帳號（email 驗證碼登入、建屋主組織）。顯示名稱取自 email 前段
  owner = await startOwner(browser, '測試自租', `walk.self.owner.${sfx.toLowerCase()}`);
  SECRETS.push(owner.email);
  if (!DEMO) await stubMapTiles(owner.context);
  ownerPage = owner.page;

  await recorder.business(BUSINESS.key, async (b: Walk) => {
    let propertyId = '';
    /** 實際登錄的建號：畫面走通是 BUILDING_NO；改用 API 登錄時，seedProperty 自己產生新的建號。 */
    let buildingNo = BUILDING_NO;
    let listingId = '';
    let inquiryId = '';
    let contractId = '';
    let caseId = '';

    // ---- 1. 屋主登錄物件：填資料、同意個資告知、上傳謄本 ----
    await screenGroup(b, [
      ['1. 資產列表按「新增物件」：登錄物件頁', async () => {
        await visit(on(ownerPage), '/properties');
        await openLink(ownerPage.getByRole('link', { name: '新增物件' }).or(ownerPage.getByRole('button', { name: '新增物件' })).first());
        await expect(ownerPage.getByRole('heading', { name: '登錄物件' })).toBeVisible({ timeout: 40_000 });
        await expect(ownerPage).toHaveURL(/\/properties\/new/);
      }],
      ['1. 填基本資料與建號', async () => {
        await fillRegistration(ownerPage, { name: PROPERTY_NAME, address: ADDRESS, rent: 18000, buildingNo: BUILDING_NO });
      }, { shotId: 'self-register-form' }],
      ['1. 按「送出登錄申請」：登錄申請詳情', async () => {
        await ownerPage.getByRole('button', { name: '送出登錄申請' }).click();
        await ownerPage.waitForURL(/\/registrations\/[^/?#]+/, { timeout: 60_000 });
        propertyId = created.propertyId = new URL(ownerPage.url()).pathname.split('/')[2];
        await expect(ownerPage.getByText('這是一份登錄申請')).toBeVisible({ timeout: 60_000 });
      }],
      ['1. 個資告知按「同意並繼續」', async () => {
        await clickUntil(ownerPage.getByRole('button', { name: '同意並繼續' }), ownerPage.getByText(/你已同意「/));
      }],
      ['1. 選謄本檔、填所有權人與取得時間，按「送出謄本」：等待平台核對', async () => {
        await fillTranscript(ownerPage);
        await ownerPage.getByRole('button', { name: '送出謄本' }).click();
        await expect(ownerPage.getByText('文件已送出，等待平台核對').first()).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'self-transcript-sent' }],
    ], {
      label: '登錄物件並送出謄本',
      run: async () => {
        if (!propertyId) {
          const seeded = await seedProperty(ownerPage, PROPERTY_NAME, ADDRESS);
          propertyId = created.propertyId = seeded.id;
          buildingNo = seeded.buildingNo;
        }
        const own = await must<{ data: { consent: { version: number; agreed: boolean }; can_submit: boolean } }>(ownerPage, '讀出租權源', 'GET', `/api/properties/${propertyId}/ownership`);
        if (!own.data.consent.agreed) await must(ownerPage, '同意個資告知', 'POST', `/api/properties/${propertyId}/ownership/consent`, { data: { decision: 'agree', version: own.data.consent.version } });
        if (own.data.can_submit) await must(ownerPage, '上傳謄本', 'POST', `/api/properties/${propertyId}/ownership`, { multipart: { claimed_owner: CLAIMED_OWNER, acquired_at: taipeiDate(-3), file: TRANSCRIPT } });
      },
    });

    const establishedCheck: Example = {
      checks: ['main-established-notice'],
      label: '2. 屋主收到「物件已成立」通知，這間從登錄申請清單移到不動產清單',
      broken: '營運者還沒判定就檢查',
      because: /屋主收到「物件已成立」通知/,
      check: async () => {
        await visit(on(ownerPage), '/notifications');
        const row = ownerPage.getByRole('row').filter({ has: ownerPage.getByRole('link', { name: '物件已成立' }) });
        await expect(row, '屋主收到「物件已成立」通知').toHaveCount(1, { timeout: 10_000 });
        await expect(row.getByRole('link', { name: '物件已成立' }), '通知連到這一間').toHaveAttribute('href', `/properties/${propertyId}`);
        await expectInRegistrations(ownerPage, PROPERTY_NAME, null);
        await expectInAssets(ownerPage, ADDRESS, true);
      },
    };
    await failFirst(b, BREAK, establishedCheck);

    // ---- 2. 平台營運者在審核台判定通過 ----
    // 不是被驗收的步驟：營運者用 email 驗證碼登入
    const ctx = await newUserContext(browser);
    operator = { context: ctx, page: await ctx.newPage() };
    await signIn(operator.page, OPERATOR_EMAIL);
    deskPage = operator.page;
    await screenGroup(b, [
      ['2. 營運者的審核台：待核對有這一筆', async () => {
        await visit(on(deskPage), '/desk');
        // 待核對最多 200 筆、舊的在前，畫面沒有搜尋或篩選：找不到時寫明清單筆數，不讓人以為只是慢
        const mine = deskPage.getByRole('listitem').filter({ hasText: owner.orgName }).first();
        if (!(await mine.waitFor({ timeout: 60_000 }).then(() => true, () => false))) {
          const queue = await must<{ data: { items: unknown[] } }>(deskPage, '讀審核台佇列', 'GET', '/api/desk/queue?status=open');
          throw new Error(deskMissingMessage(owner.orgName, queue.data.items.length));
        }
      }],
      ['2. 開核對畫面，判定建號與名義人相符、填所有權部與理由，按「送出判定」：確認視窗', async () => {
        await openLink(deskPage.getByRole('listitem').filter({ hasText: owner.orgName }).first().getByRole('link').first());
        await deskPage.waitForURL(/\/desk\/ownership\//, { timeout: 60_000 });
        await expect(deskPage.getByRole('heading', { name: '出租權源核對' })).toBeVisible({ timeout: 60_000 });
        await deskPage.getByRole('radio', { name: '建號相符' }).check();
        await deskPage.getByRole('radio', { name: '名義人相符' }).check();
        await deskPage.getByLabel('謄本列印日期').fill(taipeiDate(-3));
        await deskPage.getByRole('radio', { name: '單獨所有' }).check();
        await deskPage.getByLabel('第 1 列的登記次序').fill('0001');
        await deskPage.getByLabel('第 1 列的遮罩姓名').fill(HOLDER_MASKED);
        await deskPage.getByLabel('判定理由').fill('測試資料：建號與名義人都和謄本相符');
        await deskPage.getByRole('button', { name: '送出判定' }).click();
        await expect(deskPage.getByRole('dialog', { name: '確認判定結果' }).getByRole('button', { name: '確認送出判定' })).toBeVisible({ timeout: 30_000 });
      }, { shotId: 'self-desk-confirm' }],
      ['2. 按「確認送出判定」：回到審核台', async () => {
        await deskPage.getByRole('dialog', { name: '確認判定結果' }).getByRole('button', { name: '確認送出判定' }).click();
        await deskPage.waitForURL(/\/desk$/, { timeout: 60_000 });
        await expect(deskPage.getByRole('listitem').filter({ hasText: owner.orgName })).toHaveCount(0, { timeout: 30_000 });
      }, { checks: ['main-desk-approve'] }],
    ], {
      label: '營運者判定通過',
      run: async () => {
        const queue = await must<{ data: { items: Array<{ id: string; type: string; summary: { claimedKey?: { buildingNo: string }; claimantOrgName?: string } }> } }>(deskPage, '讀審核台佇列', 'GET', '/api/desk/queue?status=open');
        // 只判定這次自己建的屋主組織送的項目：示範站的審核台有別人的待核對項目，建號可能相同
        const item = queue.data.items.find((i) => i.type === 'leasing_authority' && i.summary.claimantOrgName === owner.orgName && new RegExp(`^0*${buildingNo}$`).test(i.summary.claimedKey?.buildingNo ?? ''));
        if (!item) throw new Error(`${deskMissingMessage(owner.orgName, queue.data.items.length)}（建號 ${buildingNo}）`);
        await must(deskPage, '營運者判定', 'POST', `/api/desk/ownership/${item.id}/decision`, {
          data: { key_match: true, holder_match: true, holder_masked: HOLDER_MASKED, reason: '測試資料：文件相符', roster: { printed_on: taipeiDate(-3), ownership_type: 'sole', rows: [{ registration_seq: '0001', holder_masked: HOLDER_MASKED, share_num: null, share_den: null, is_applicant: true }] } },
        });
      },
    });

    await verify(b, establishedCheck);

    // ---- 3. 屋主刊登並發布 ----
    // 不是被驗收的步驟：承租人的瀏覽器，沒有登入
    const tctx = await newUserContext(browser);
    if (!DEMO) await stubMapTiles(tctx);
    tenant = { context: tctx, page: await tctx.newPage() };
    tenantPage = tenant.page;
    const publicListing: Example = {
      checks: ['main-public-listing'],
      label: '3. 前台搜得到這間，寫租金與押金，地址只到路段',
      broken: '還沒發布就檢查',
      because: /前台搜得到這間/,
      check: async () => {
        await visit(on(tenantPage), '/rent/search');
        const card = tenantPage.getByRole('link', { name: new RegExp(LISTING_TITLE) }).first();
        await expect(card, '前台搜得到這間').toBeVisible({ timeout: 15_000 });
        await openLink(card);
        await tenantPage.waitForURL(/\/rent\/listings\/[^/]+$/, { timeout: 60_000 });
        const main = tenantPage.getByRole('main');
        await expect(main.getByRole('heading', { level: 1, name: LISTING_TITLE })).toBeVisible({ timeout: 60_000 });
        const text = (await main.innerText()).replace(/\s+/g, '');
        expect(text, '租屋頁寫月租 18,000').toContain('18,000');
        expect(text, '租屋頁寫押金 36,000').toContain('36,000');
        expect(text, '租屋頁的地址寫到路段').toContain('和平東路二段');
        expect(text, '租屋頁的地址不寫門牌').not.toContain('151號');
        expect(await tenantPage.content(), '網頁原始碼也沒有門牌').not.toMatch(/151\s*號/);
      },
    };
    await failFirst(b, BREAK, publicListing);
    const listingRegion = () => ownerPage.getByRole('region', { name: '刊登', exact: true });
    await screenGroup(b, [
      ['3. 屋主開資產詳情：已成立為物件，刊登區可以建立刊登', async () => {
        await visit(on(ownerPage), `/properties/${propertyId}`);
        await expect(ownerPage).toHaveURL(new RegExp(`/properties/${propertyId}`), { timeout: 60_000 });
        await expect(listingRegion().getByRole('button', { name: '建立刊登' })).toBeVisible({ timeout: 60_000 });
      }],
      ['3. 按「建立刊登」，填標題、租金、押金，標位置', async () => {
        const tiles = DEMO ? watchTiles(ownerPage) : null;
        await clickUntil(listingRegion().getByRole('button', { name: '建立刊登' }), ownerPage.getByRole('dialog', { name: '建立刊登' }));
        const dialog = ownerPage.getByRole('dialog', { name: '建立刊登' });
        await dialog.getByLabel('標題', { exact: true }).fill(LISTING_TITLE);
        await dialog.getByLabel('租金', { exact: true }).fill('18000');
        await dialog.getByLabel('押金', { exact: true }).fill('36000');
        if (tiles) {
          // 示範站用真的地圖：等至少一張圖磚載到，再按「標在地圖中心」（地圖建好才按得下去），驗證地圖能標位置。
          // 個別圖磚失敗（超出範圍的 404、地圖重畫時中斷的請求）不讓這一步失敗，張數記在畫面觀察
          const loaded = () => tiles.events.filter((e) => typeof e.status === 'number' && e.status < 400).length;
          try {
            await expect.poll(loaded, { timeout: 60_000, message: '60 秒內沒有載到任何一張地圖的圖磚' }).toBeGreaterThan(0);
            await dialog.getByRole('button', { name: '標在地圖中心' }).click({ timeout: 60_000 });
            const failed = tiles.events.filter((e) => e.status === null || (typeof e.status === 'number' && e.status >= 400)).length;
            observe('3. 刊登的位置（真的地圖）', `載到 ${loaded()} 張圖磚${failed > 0 ? `，${failed} 張失敗` : ''}，按「標在地圖中心」標位置`);
          } finally {
            tiles.stop();
          }
        } else {
          const suggestion = dialog.getByRole('button', { name: '使用這個位置' });
          if (await suggestion.isVisible().catch(() => false)) await suggestion.click();
          else await dialog.getByRole('button', { name: '標在地圖中心' }).click({ timeout: 60_000 });
        }
        await expect(dialog.getByText('已標位置。再點一次地圖能改位置。')).toBeVisible({ timeout: 30_000 });
      }],
      ['3. 按「儲存」：刊登是草稿', async () => {
        await ownerPage.getByRole('dialog', { name: '建立刊登' }).getByRole('button', { name: '儲存', exact: true }).click();
        await expect(ownerPage.getByRole('dialog', { name: '建立刊登' })).toHaveCount(0, { timeout: 30_000 });
        await expect(listingRegion().getByText('草稿', { exact: true })).toBeVisible({ timeout: 30_000 });
      }],
      ['3. 按「發布」：確認視窗', async () => {
        await listingRegion().getByRole('button', { name: '發布', exact: true }).click();
        await expect(ownerPage.getByRole('alertdialog', { name: '確定發布這筆刊登？' })).toBeVisible({ timeout: 30_000 });
      }],
      ['3. 確認發布：刊登中', async () => {
        await ownerPage.getByRole('alertdialog', { name: '確定發布這筆刊登？' }).getByRole('button', { name: '發布', exact: true }).click();
        // 刊登區裡的照片區也有自己的狀態文字，所以用文字找
        await expect(listingRegion().getByRole('status').filter({ hasText: '已發布' })).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'self-listing-published', checks: ['main-publish-listing'] }],
    ], {
      label: '建立並發布刊登',
      run: async () => {
        const current = await must<{ data: { id: string; status: string } | null }>(ownerPage, '讀刊登', 'GET', `/api/properties/${propertyId}/listing`);
        let id = current.data?.id;
        if (!id) {
          const created = await must<{ data: { id: string } }>(ownerPage, '建立刊登', 'POST', `/api/properties/${propertyId}/listing`, { data: { title: LISTING_TITLE, rent: 18000, deposit: 36000, marked_lat: 25.0262, marked_lng: 121.5435 } });
          id = created.data.id;
        }
        if (current.data?.status !== 'published') await must(ownerPage, '發布刊登', 'POST', `/api/listings/${id}/publish`);
      },
    });
    listingId = (await must<{ data: { id: string } | null }>(ownerPage, '讀刊登', 'GET', `/api/properties/${propertyId}/listing`)).data?.id ?? '';

    await verify(b, publicListing);

    // ---- 4. 承租人在租屋前台送出詢問（沒有登入） ----
    const openInquiry = async () => {
      await visit(on(ownerPage), '/inquiries');
      await openLink(inquiryRow(ownerPage, TENANT.name).getByRole('link', { name: '查看' }));
      await ownerPage.waitForURL(/\/inquiries\/[^/?#]+/, { timeout: 60_000 });
      inquiryId = new URL(ownerPage.url()).pathname.split('/')[2];
      await expect(ownerPage.getByRole('heading', { level: 1, name: new RegExp(TENANT.name) })).toBeVisible({ timeout: 60_000 });
    };
    const inquiryArrived: Example = {
      checks: ['main-inquiry-arrived'],
      label: '4. 屋主收到站內通知，詢問清單有這筆，詳情寫姓名與 Email',
      broken: '承租人還沒送出就檢查',
      because: /詢問清單有這位承租人/,
      check: async () => {
        await visit(on(ownerPage), '/inquiries');
        await expect(inquiryRow(ownerPage, TENANT.name), '詢問清單有這位承租人').toHaveCount(1, { timeout: 10_000 });
        await openInquiry();
        await expect(ownerPage.getByRole('main').getByText(TENANT.email).first(), '詳情寫承租人的 Email').toBeVisible();
        await visit(ownerPage, '/notifications');
        await expect(ownerPage.locator(`a[href="/inquiries/${inquiryId}"]`).first(), '收到這筆詢問的站內通知').toBeVisible({ timeout: 30_000 });
      },
    };
    await failFirst(b, BREAK, inquiryArrived);
    await screenGroup(b, [
      ['4. 承租人在找租屋頁看到這間', async () => {
        await visit(on(tenantPage), '/rent/search');
        await expect(tenantPage.getByRole('link', { name: new RegExp(LISTING_TITLE) }).first()).toBeVisible({ timeout: 60_000 });
      }],
      ['4. 點進租屋頁，按「詢問刊登者」，填姓名、手機、Email、看屋時間、留言並勾同意', async () => {
        await openLink(tenantPage.getByRole('link', { name: new RegExp(LISTING_TITLE) }).first());
        await tenantPage.waitForURL(/\/rent\/listings\/[^/]+$/, { timeout: 60_000 });
        await openLink(tenantPage.getByRole('link', { name: '詢問刊登者' }).first());
        await tenantPage.waitForURL(/\/inquiry$/, { timeout: 60_000 });
        await tenantPage.getByLabel('姓名（必填）').fill(TENANT.name);
        await tenantPage.getByLabel('手機（必填）').fill(TENANT.phone);
        await tenantPage.getByLabel('Email（必填）').fill(TENANT.email);
        await tenantPage.getByLabel('方便看屋的時間（選填）').fill('平日晚上');
        await tenantPage.getByLabel('想問刊登者的事（選填）').fill('測試留言：想約看屋');
        await tenantPage.getByRole('checkbox', { name: /我已閱讀上方的個人資料告知/ }).check();
      }],
      ['4. 按「送出詢問」：送出完成', async () => {
        await tenantPage.getByRole('button', { name: '送出詢問' }).click();
        await tenantPage.waitForURL(/\/inquiry\/done$/, { timeout: 60_000 });
      }, { shotId: 'self-inquiry-done', checks: ['main-inquiry-submit'] }],
    ], {
      label: '送出詢問',
      run: async () => {
        await must(tenantPage, '送出詢問', 'POST', `/api/rent/listings/${listingId}/inquiries`, {
          data: { name: TENANT.name, phone: TENANT.phone, email: TENANT.email, viewing_note: '平日晚上', message: '測試留言', consent: true, notice_version: INQUIRY_NOTICE_VERSION },
        });
      },
    });

    await verify(b, inquiryArrived);
    await b.step('4. 剛收到的詢問，狀態寫「新詢問」', 'screen', async () => {
      await visit(on(ownerPage), '/inquiries');
      const status = (await inquiryRow(ownerPage, TENANT.name).getByRole('cell').nth(5).innerText()).trim();
      expect(status, `剛收到的詢問，畫面的狀態是「${status}」`).toBe('新詢問');
    }, {
      keepGoing: true,
      checks: ['main-inquiry-status-new'],
      knownGap: { issue: '#1767', what: '畫面的狀態寫「待聯絡」，例子寫「新詢問」，要定用哪一個詞', because: /畫面的狀態是「待聯絡」/ },
    });
    const viewingSaved: Example = {
      checks: ['main-viewing-saved'],
      label: '4. 記下看屋時間後，狀態變「已聯絡」，清單看得到時間，詳情看得到時間與地點',
      broken: '還沒記看屋時間就檢查',
      because: /狀態變成「已聯絡」/,
      check: async () => {
        await visit(on(ownerPage), '/inquiries');
        const row = inquiryRow(ownerPage, TENANT.name);
        await expect(row.getByText('已聯絡', { exact: true }), '狀態變成「已聯絡」').toBeVisible({ timeout: 10_000 });
        await expect(row.getByText(VIEWING.shown).first(), '清單看得到看屋時間').toBeVisible();
        await openInquiry();
        await expect(ownerPage.getByRole('main').getByText(VIEWING.shown).first(), '詳情看得到看屋時間').toBeVisible();
        await expect(ownerPage.getByRole('main').getByText(VIEWING.place).first(), '詳情看得到會合地點').toBeVisible();
      },
    };
    await failFirst(b, BREAK, viewingSaved);
    await b.step('4. 詢問詳情記看屋時間 2030/12/20 14:00、捷運大安站 2 號出口，按「記下並寄信給承租人」', 'screen', async () => {
      await openInquiry();
      await fillViewing(ownerPage, VIEWING.at, VIEWING.place);
      const done = ownerPage.getByText(/已記下看屋時間/).first();
      await expect(done).toBeVisible({ timeout: 30_000 });
      observe('4. 記下看屋時間後的回饋', await done.innerText());
    }, { shot: true, keepGoing: true, checks: ['main-viewing-record'] });
    await verify(b, viewingSaved);
    b.skip('4. 承租人真的收到寫著看屋時間與地點的信', '平台還沒有真的寄信（#218），現在只留寄信紀錄（#1739），所以收不到、也驗不到', { checks: ['main-viewing-email'] });

    // ---- 5. 屋主從那筆詢問擬約 ----
    const alreadyDrafted: Example = {
      checks: ['main-inquiry-already-drafted'],
      label: '5. 詢問變「已擬約」，不能再擬第二次，只能看合約',
      broken: '還沒擬約就檢查',
      because: /詢問的狀態是「已擬約」/,
      check: async () => {
        await openInquiry();
        await expect(ownerPage.getByRole('main').getByText('已擬約', { exact: true }).first(), '詢問的狀態是「已擬約」').toBeVisible({ timeout: 10_000 });
        await expect(ownerPage.getByRole('button', { name: '用這筆詢問擬約' }), '不能再擬第二次').toHaveCount(0);
        await expect(ownerPage.getByRole('link', { name: '查看合約' }), '能打開已擬的合約').toHaveAttribute('href', `/contracts/${contractId}`);
      },
    };
    await failFirst(b, BREAK, alreadyDrafted);
    await screenGroup(b, [
      ['5. 屋主的詢問列表有這筆', async () => {
        await visit(on(ownerPage), '/inquiries');
        await expect(ownerPage.getByRole('row').filter({ hasText: TENANT.name })).toHaveCount(1, { timeout: 60_000 });
      }],
      ['5. 按「查看」：詢問詳情', async () => {
        await openLink(ownerPage.getByRole('row').filter({ hasText: TENANT.name }).getByRole('link', { name: '查看' }));
        await ownerPage.waitForURL(/\/inquiries\/[^/?#]+/, { timeout: 60_000 });
        inquiryId = new URL(ownerPage.url()).pathname.split('/')[2];
        await expect(ownerPage.getByRole('button', { name: '用這筆詢問擬約' })).toBeVisible({ timeout: 60_000 });
      }],
      ['5. 按「用這筆詢問擬約」：合約文件頁', async () => {
        await ownerPage.getByRole('button', { name: '用這筆詢問擬約' }).click();
        await ownerPage.waitForURL(/\/contracts\/[^/?#]+$/, { timeout: 60_000 });
        contractId = new URL(ownerPage.url()).pathname.split('/')[2];
        await expect(ownerPage.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
      }, { shotId: 'self-draft-created', checks: ['main-draft-from-inquiry'] }],
    ], {
      label: '從詢問擬約',
      run: async () => {
        if (!inquiryId) {
          const list = await must<{ data: Array<{ id: string; listing_id: string }> }>(ownerPage, '詢問列表', 'GET', '/api/inquiries');
          inquiryId = list.data.find((i) => i.listing_id === listingId)?.id ?? '';
          if (!inquiryId) throw new Error('詢問列表找不到這筆刊登的詢問');
        }
        const created = await must<{ data: { id: string } }>(ownerPage, '擬約', 'POST', '/api/contracts', { data: { property_id: propertyId, case_kind: 'lease', inquiry_id: inquiryId } });
        contractId = created.data.id;
        await visit(ownerPage, `/contracts/${contractId}`);
      },
    });
    caseId = await caseOfContract(ownerPage, contractId);
    await verify(b, alreadyDrafted);

    // ---- 6. 填合約草稿，最後才記錄交付契約全文的日期 ----
    const leaseFields: FieldEntry[] = [
      { path: ['tenantName'], value: TENANT.name },
      { path: ['tenantEmail'], value: TENANT.email },
      { path: ['startDate'], value: taipeiDate(0) },
      { path: ['endDate'], value: taipeiDate(364) },
      { path: ['rent'], value: 18000 },
      { path: ['deposit'], value: 36000 },
      { path: ['payDay'], value: 5 },
    ];
    /** 帶入的承租人資料：填欄位之前檢查，才知道是詢問帶進來的，不是走查自己填的。 */
    const tenantPrefilled = async () => {
      await expect(ownerPage.getByLabel('承租人姓名'), '草稿帶入詢問人的姓名').toHaveValue(TENANT.name, { timeout: 30_000 });
      await expect(ownerPage.getByLabel('承租人 Email'), '草稿帶入詢問人的 Email').toHaveValue(TENANT.email);
    };
    /** 手機存進了草稿，但畫面沒有這個欄位（住宅租賃範本 v7 的畫面還沒做）。 */
    const phonePrefilled = async () => {
      const phone = ownerPage.getByLabel(/承租人.*(手機|電話)/);
      expect(await phone.count(), '草稿頁沒有承租人手機的欄位').toBeGreaterThan(0);
      await expect(phone.first(), '草稿帶入詢問人的手機').toHaveValue(/0912-?345-?678/, { timeout: 10_000 });
    };
    /** 交付日填 days 天，回文件頁看能不能送簽，再回續編頁。 */
    const reviewNotOver = (days: number) => async () => {
      await recordReviewDate(ownerPage, taipeiDate(days));
      await finishDraft(ownerPage, contractId);
      // 交付日加 4 天才可簽：交付日不算，之後滿三個曆日
      await expect(ownerPage.getByText(`最早可簽日是 ${taipeiDate(days + 4)}`).first(), '審閱期還沒滿時，文件頁寫明最早可簽日是交付日加 4 天').toBeVisible({ timeout: 10_000 });
      await expect(ownerPage.getByRole('button', { name: '送簽', exact: true }), '審閱期還沒滿時，沒有「送簽」按鈕').toHaveCount(0);
      await openEditor(ownerPage, contractId);
    };
    await screenGroup(b, [
      ['6. 文件頁按「繼續編輯」：續編頁', async () => {
        await visit(on(ownerPage), `/contracts/${contractId}`);
        await openEditor(ownerPage, contractId);
      }],
      ['6. 草稿帶入詢問人的姓名與 Email', tenantPrefilled, { checks: ['main-draft-prefill-name-email'] }],
      ['6. 草稿帶入詢問人的手機', phonePrefilled, {
        checks: ['main-draft-prefill-phone'],
        knownGap: { issue: '#1534', what: '手機存進了草稿，草稿頁卻沒有這個欄位：要等住宅租賃範本 v7 的簽約頁', because: /草稿頁沒有承租人手機的欄位/ },
      }],
      ['6. 草稿：選線上簽署', () => chooseOnline(ownerPage, { reviewRequired: true })],
      ['6. 草稿：填契約欄位', async () => {
        const left = await fillFields(ownerPage, leaseFields);
        if (left.length > 0) observe('6. 草稿：填契約欄位', `畫面上沒有的欄位（略過）：${left.join('、')}`);
      }, { timeoutMs: 240_000 }],
      ['6. 草稿：放簽名框', () => placeSignatureBoxes(ownerPage), { timeoutMs: 240_000 }],
      ...(BREAK
        ? ([['先失敗：6. 交付日是 3 天前，審閱期還沒滿，不能送簽', async () => {
            await reviewNotOver(-4)();
          }, { checks: ['main-review-3days-blocked'], broken: { what: '交付日改成 4 天前', because: /審閱期還沒滿時，文件頁寫明/ } }]] as Array<[string, () => Promise<void>, StepOptions]>)
        : []),
      ['6. 交付日是 3 天前：審閱期還沒滿，文件頁沒有「送簽」，寫明可簽日是明天', async () => {
        // 改壞的那一次停在文件頁，先回續編頁
        if (!ownerPage.url().includes('/edit')) await openEditor(ownerPage, contractId);
        await reviewNotOver(-3)();
      }, { checks: ['main-review-3days-blocked'] }],
      ['6. 草稿：最後記錄交付契約全文的日期（4 天前）', () => recordReviewDate(ownerPage, REVIEW_DATE()), { shotId: 'self-draft-review-date', checks: ['main-review-4days-recorded'] }],
      ['6. 草稿：沒有缺項，按「儲存並回到文件頁」', async () => {
        await expectSendable(ownerPage);
        await finishDraft(ownerPage, contractId);
        await expect(ownerPage.getByRole('button', { name: '送簽', exact: true }), '審閱期已滿，文件頁看得到「送簽」按鈕').toBeVisible({ timeout: 30_000 });
      }, { checks: ['main-review-4days-sendable'] }],
    ], {
      label: '補齊草稿（欄位、簽名框、交付日）',
      run: async () => {
        const box = { page: 0, w: 0.2, h: 0.06, x: 0.1 };
        await must(ownerPage, '補草稿欄位', 'PUT', `/api/contracts/${contractId}`, {
          data: {
            fields: { tenantName: TENANT.name, tenantEmail: TENANT.email, startDate: taipeiDate(0), endDate: taipeiDate(364), rent: 18000, deposit: 36000, payDay: 5 },
            signing_method: 'online',
            signature_fields: [{ id: 'a', signer: 'party_a', ...box, y: 0.1 }, { id: 'b', signer: 'party_b', ...box, y: 0.3 }],
          },
        });
        await must(ownerPage, '記錄交付日', 'POST', `/api/contracts/${contractId}/review-delivery`, { data: { delivered_on: REVIEW_DATE() } });
        await visit(ownerPage, `/contracts/${contractId}`);
      },
    });

    // ---- 6. 下架：在送簽前做，因為送簽會自動下架，那時就驗不到屋主自己按的下架 ----
    const unlisted: Example = {
      checks: ['main-unlisted-not-found'],
      label: '6. 下架後前台搜不到，舊網址和不存在的網址結果一樣',
      broken: '還沒下架就檢查',
      because: /前台搜不到已下架的這間/,
      check: async () => {
        await visit(on(tenantPage), '/rent/search');
        // 找租屋頁的標題出現才算載入好（沒有結果時也有），錯誤頁不得當成「搜不到」
        await expect(tenantPage.getByRole('heading', { level: 1, name: /^目前有 \d+ 間租屋可以詢問$/ })).toBeVisible({ timeout: 60_000 });
        await expect(tenantPage.getByRole('link', { name: new RegExp(LISTING_TITLE) }), '前台搜不到已下架的這間').toHaveCount(0, { timeout: 10_000 });
        const seen = [];
        for (const id of [listingId, `${listingId.slice(0, -6)}000000`]) {
          const res = await tenantPage.goto(`/rent/listings/${id}`);
          await expect(tenantPage.getByRole('heading', { name: '找不到這間租屋' }), '舊網址寫「找不到這間租屋」').toBeVisible({ timeout: 30_000 });
          seen.push({ status: res?.status(), text: await tenantPage.getByRole('main').innerText() });
        }
        expect(seen[0], '已下架的舊網址和不存在的網址，狀態與文字都一樣').toEqual(seen[1]);
      },
    };
    await failFirst(b, BREAK, unlisted);
    await screenGroup(b, [
      ['6. 屋主在刊登區按「下架」並確認', async () => {
        await visit(on(ownerPage), `/properties/${propertyId}`);
        await clickUntil(listingRegion().getByRole('button', { name: '下架', exact: true }), ownerPage.getByRole('alertdialog', { name: '確定下架這筆刊登？' }));
        await ownerPage.getByRole('alertdialog').getByRole('button', { name: '下架', exact: true }).click();
        await expect(listingRegion().getByRole('status').filter({ hasText: '已下架' })).toBeVisible({ timeout: 60_000 });
      }, { checks: ['main-unlist-listing'] }],
    ], {
      label: '下架刊登',
      run: async () => {
        await must(ownerPage, '下架刊登', 'POST', `/api/listings/${listingId}/unlist`);
      },
    });
    await verify(b, unlisted);

    // 走到送簽前：第 7 到 9 步會用到點點簽沙盒的額度，這次不執行，記成「這次沒有執行」
    if (SCOPE === 'before-send') {
      b.skip('7. 送簽', BEFORE_SEND_REASON, { checks: ['main-send-open', 'main-send-confirm', 'main-signing-order'] });
      b.skip('8. 簽署', BEFORE_SEND_REASON, { checks: ['main-sign-link-entry', 'main-sign-complete'] });
      b.skip('9. 案件頁：生效中', BEFORE_SEND_REASON, { checks: ['main-case-active'] });
      return;
    }
    const signingOrder: Example = {
      checks: ['main-signing-order'],
      label: '7. 送出後等承租人先簽，再輪到屋主',
      broken: '還沒送簽就檢查',
      because: /簽署進度列出兩位簽署人/,
      check: async () => {
        await visit(on(ownerPage), `/contracts/${contractId}`);
        const rows = ownerPage.getByRole('region', { name: '簽署進度' }).getByRole('listitem');
        await expect(rows, '簽署進度列出兩位簽署人').toHaveCount(2, { timeout: 10_000 });
        await expect(rows.nth(0), '第一位是承租人').toContainText(TENANT.name);
        await expect(rows.nth(0), '現在等承租人簽').toHaveAttribute('aria-current', 'step');
        await expect(rows.nth(1), '第二位是屋主').toContainText('出租人');
        await expect(rows.nth(1), '還沒輪到屋主').not.toHaveAttribute('aria-current', 'step');
      },
    };
    await failFirst(b, BREAK, signingOrder);

    // ---- 7. 確認送簽 ----
    /** 示範站的送簽回應是點點簽沙盒額度用完。 */
    let sandboxQuota = false;
    /** 示範站：等不到送簽的回應（讀不到時無法排除額度用完）。 */
    let sendResponseMissing = false;
    const sendSteps: Array<[label: string, run: () => Promise<void>, options?: StepOptions]> = [
      ['7. 文件頁按「送簽」：確認視窗', async () => {
        await visit(on(ownerPage), `/contracts/${contractId}`);
        await ownerPage.getByRole('button', { name: '送簽', exact: true }).click();
        await expect(ownerPage.getByRole('alertdialog').getByRole('button', { name: '確認送簽' })).toBeVisible({ timeout: 30_000 });
      }, { checks: ['main-send-open'] }],
      ['7. 按「確認送簽」：送出後的畫面', async () => {
        // 示範站：讀送簽的回應，分辨點點簽沙盒額度用完（不是產品的問題）
        const sendResponse = DEMO
          ? ownerPage.waitForResponse((r) => new URL(r.url()).pathname === `/api/contracts/${contractId}/send` && r.request().method() === 'POST', { timeout: SEND_RESPONSE_TIMEOUT_MS }).catch(() => null)
          : null;
        await ownerPage.getByRole('alertdialog').getByRole('button', { name: '確認送簽' }).click();
        if (sendResponse) {
          const res = await sendResponse;
          // 讀不到回應（產品建任務很慢而逾時）：不判定失敗，下面輪詢案件狀態看有沒有進入簽署中
          if (!res) sendResponseMissing = true;
          if (!res) observe('7. 送簽', `${SEND_RESPONSE_TIMEOUT_MS / 1000} 秒內沒有讀到送簽的回應，改看案件有沒有進入簽署中（不重送）`);
          if (res && sandboxQuotaExhausted(res.status(), await res.text().catch(() => ''))) {
            sandboxQuota = true;
            throw Object.assign(new Error(`送簽回應 ${res.status()}：點點簽沙盒的任務額度用完（新版回 429 task_quota_exceeded，舊版回 502 帶 over_task_usage）`), { blocked: SANDBOX_QUOTA_NOTE });
          }
        }
        await expect.poll(() => caseState(ownerPage, caseId), { timeout: DEMO ? SEND_SETTLE_MS : 60_000 }).toBe('signing');
        await expect(ownerPage.getByRole('alertdialog')).toHaveCount(0, { timeout: 30_000 });
        // 送簽成功後導到合約文件頁，頁面上的提示文字（src/app/contracts/[id]/(detail)/page.tsx 的 NOTICES.sent）
        await expect(ownerPage.getByRole('status').filter({ hasText: '已送簽，合約進入簽署流程，內容不能再修改' })).toBeVisible({ timeout: 30_000 });
      }, { shotId: 'self-sent', checks: ['main-send-confirm'], ...(DEMO ? { timeoutMs: SEND_STEP_TIMEOUT_MS } : {}) }],
    ];
    if (DEMO) {
      // 示範站：一次執行只送簽一次。失敗時不用 API 接續（那等於再送一次），也不重試
      let sendFailed = '';
      for (const [label, run, options] of sendSteps) {
        if (!(await b.step(label, 'screen', run, { shot: true, keepGoing: true, ...options }))) {
          sendFailed = label;
          break;
        }
      }
      // 畫面的檢查沒過、但送簽其實成功（案件已在簽署中）時，照常往下走；送簽沒成功時，後面的步驟不執行
      // 判定前先輪詢一段時間：步驟失敗時送簽可能還在產品端跑，晚一點才進入簽署中
      const settled = () => expect.poll(() => caseState(ownerPage, caseId), { timeout: SEND_SETTLE_MS }).toBe('signing').then(() => true, () => false);
      const signing = sendFailed && !sandboxQuota ? await settled() : !sendFailed;
      if (!signing) {
        const reason = sandboxQuota
          ? SANDBOX_QUOTA_NOTE
          : `第 7 步「${sendFailed}」沒有成功，一次執行只送簽一次，這次不重送${sendResponseMissing ? `；${SEND_RESPONSE_TIMEOUT_MS / 1000} 秒內沒有看到送簽的回應，無法排除點點簽沙盒額度用完（往回算 24 小時 20 份）` : ''}`;
        b.skip('7. 送出後等承租人先簽，再輪到屋主', reason, { checks: ['main-signing-order'] });
        b.skip('8. 簽署', reason, { checks: ['main-sign-link-entry', 'main-sign-complete'] });
        b.skip('9. 案件頁：生效中', reason, { checks: ['main-case-active'] });
        return;
      }
    } else {
      await screenGroup(b, sendSteps, {
        label: '送簽',
        run: async () => {
          await must(ownerPage, '合約送簽', 'POST', `/api/contracts/${contractId}/send`);
        },
      });
    }

    await verify(b, signingOrder);

    // ---- 8. 兩位簽署人簽完 ----
    const signLink = () => ownerPage.getByRole('button', { name: /^取得.+的簽署連結$/ });
    await b.step('8. 送簽後的文件頁：看得到「取得簽署連結」的入口', 'screen', async () => {
      await visit(on(ownerPage), `/contracts/${contractId}`);
      await expect(signLink().first()).toBeVisible({ timeout: 60_000 });
      observe('8. 取得簽署連結的入口', `按鈕文字：${await signLink().first().innerText()}`);
    }, { shot: true, shotId: 'self-sign-link-entry', keepGoing: true, checks: ['main-sign-link-entry'] });
    if (DEMO && target.signContractOnScreen) {
      // 示範站：畫面上按「取得簽署連結」取得連結，到點點簽沙盒替每一位簽，等網站收到完成通知。簽署人在沙盒的操作用 Quick Sign 代替，摘要的「用 API 代替」寫明
      const signOnScreen = target.signContractOnScreen.bind(target);
      await b.step('8. 按「取得簽署連結」，到點點簽沙盒簽完兩位簽署人，等網站收到完成通知', 'screen', async () => {
        const n = await signOnScreen(on(ownerPage), contractId, observe);
        observe('8. 簽署', `在點點簽沙盒簽了 ${n} 位，網站已收到完成通知`);
      }, { shot: true, gap: target.signingGap, timeoutMs: DEMO_SIGN_STEP_TIMEOUT_MS, checks: ['main-sign-complete'] });
    } else {
      await b.step('8. 按「取得簽署連結」：照實記錄畫面的回饋（local 沒有點點簽）', 'screen', async () => {
        await signLink().first().click();
        const feedback = ownerPage.getByRole('status').filter({ hasText: /簽署連結|複製/ }).or(ownerPage.getByRole('alert').filter({ hasText: /簽署連結|複製|失敗/ }));
        await expect(feedback.first()).toBeVisible({ timeout: 30_000 });
        observe('8. 按「取得簽署連結」後的回饋', await feedback.first().innerText());
      }, { shot: true, keepGoing: true, checks: ['main-sign-complete'] });
      await b.step('8. 簽署：兩位簽署人模擬簽署完成', 'api', () => target.completeContract(ownerPage, contractId), { gap: target.signingGap, checks: ['main-sign-complete'] });
    }

    // ---- 9. 案件頁顯示生效中 ----
    await b.step('9. 案件頁：生效中', 'screen', async () => {
      await expect.poll(() => caseState(ownerPage, caseId), { timeout: 60_000 }).toBe('active');
      // 從合約文件頁的「所屬案件」連結點進案件頁
      await visit(on(ownerPage), `/contracts/${contractId}`);
      await openLink(ownerPage.getByRole('listitem').filter({ hasText: '所屬案件' }).getByRole('link'));
      await ownerPage.waitForURL(new RegExp(`/cases/${caseId}(?:[?#].*)?$`), { timeout: 60_000 });
      await expect(ownerPage.getByText('文件項目').first()).toBeVisible({ timeout: 60_000 });
      const badge = ownerPage.getByText('生效中', { exact: true }).first();
      await expect(badge).toBeVisible();
      const [badgeBox, itemsBox] = [await badge.boundingBox(), await ownerPage.getByText('文件項目').first().boundingBox()];
      expect(badgeBox && itemsBox && badgeBox.y < itemsBox.y, '案件自己的狀態標示在「文件項目」之前').toBe(true);
    }, { shot: true, shotId: 'self-active', checks: ['main-case-active'] });
  });
});

// 900 秒：擋得住的規則、加單位與紙本簽（self-rental-rules.ts）。不送線上簽署，不用點點簽沙盒的額度
test(RULES_TEST, async ({ browser }) => {
  test.setTimeout(900_000);
  // 改壞模式的每一項都要等到檢查放棄才算失敗，CI 上約多 10 分鐘。只有手動執行時才有，正常執行的上限不變
  if (BREAK) test.setTimeout(2 * SELF_RENTAL_RULES_TIMEOUT_MS);
  created.propertyId = '';
  created.others = [];
  created.title = RULES_LISTING_TITLE;
  if (DEMO) {
    rmSync(CLEANUP_RULES, { force: true });
    updateRunFile({ rulesListingTitle: RULES_LISTING_TITLE });
  }
  target ??= await loadTarget();
  SECRETS.push(...(target.secrets ?? []));
  for (const actor of [owner, operator, tenant]) await actor?.context.close().catch(() => undefined);
  // 不是被驗收的步驟：兩位屋主、營運者的登入，承租人的瀏覽器（沒有登入）
  owner = await startOwner(browser, '測試規則', `walk.rules.owner.${sfx.toLowerCase()}`);
  other = await startOwner(browser, '測試只填建號', `walk.rules.other.${sfx.toLowerCase()}`);
  SECRETS.push(owner.email, other.email, `walk-rules-tenant-${sfx}@example.com`);
  const operatorContext = await newUserContext(browser);
  operator = { context: operatorContext, page: await operatorContext.newPage() };
  await signIn(operator.page, OPERATOR_EMAIL);
  const tenantContext = await newUserContext(browser);
  tenant = { context: tenantContext, page: await tenantContext.newPage() };
  if (!DEMO) for (const context of [owner.context, tenantContext]) await stubMapTiles(context);
  ownerPage = owner.page;
  deskPage = operator.page;
  tenantPage = tenant.page;
  const [wrong, shared, second, broken] = Array.from({ length: 4 }, uniqueBuildingNo);
  await recorder.business(RULES.key, (b: Walk) =>
    walkRules({
      b,
      broken: BREAK,
      owner,
      other: other as Actor,
      desk: () => deskPage,
      tenant: () => tenantPage,
      ownerPage: () => ownerPage,
      otherPage: () => (other as Actor).page,
      on,
      observe,
      sfx,
      listingTitle: RULES_LISTING_TITLE,
      realMap: DEMO,
      buildingNos: { wrong, shared, second, broken },
      onProperty: (id) => created.others.push(id),
    }),
  );
});

// 彙整：寫摘要與結果檔；任何一步失敗或缺必備截圖，這個測試失敗
test('屋主自租：彙整摘要，每一步都通過，截圖都在', async () => {
  test.setTimeout(60_000);
  mkdirSync(OUT, { recursive: true });
  const snapshots = existsSync(RESULTS_DIR)
    ? readdirSync(RESULTS_DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(path.join(RESULTS_DIR, f), 'utf8')))
    : [];
  const all = fromSnapshots(snapshots);
  const observed: Array<{ step: string; text: string }> = existsSync(OBSERVED)
    ? readFileSync(OBSERVED, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : [];
  // 示範站：寫明只限假資料的設定與結束前的收拾。本機不寫，摘要照舊
  // 這次實際建的名稱：主測試寫的 run.json；沒有時才用這個行程的名稱（主測試在建資料前就停了）
  const run = (existsSync(RUN_FILE) ? JSON.parse(readFileSync(RUN_FILE, 'utf8')) : {}) as Partial<Record<'propertyName' | 'listingTitle' | 'rulesListingTitle' | 'tenantName' | 'reviewDate', string>>;
  const names = {
    propertyName: run.propertyName ?? PROPERTY_NAME,
    listingTitle: run.listingTitle ?? LISTING_TITLE,
    rulesListingTitle: run.rulesListingTitle ?? RULES_LISTING_TITLE,
    tenantName: run.tenantName ?? TENANT.name,
    reviewDate: run.reviewDate ?? REVIEW_DATE(),
  };
  // 走到送簽前時，送簽之後的必備截圖不要求；九步全走時照舊全部要求
  const requiredShots = SCOPE === 'before-send' ? REQUIRED.filter((r) => !AFTER_SEND_SHOTS.includes(r.id)) : REQUIRED;
  const mainCleanup = existsSync(CLEANUP_MAIN) ? readFileSync(CLEANUP_MAIN, 'utf8') : `沒有紀錄（主測試沒有跑到收拾那一段），請到找租屋頁確認「${names.listingTitle}」已下架`;
  const rulesCleanup = existsSync(CLEANUP_RULES) ? readFileSync(CLEANUP_RULES, 'utf8') : `沒有紀錄（第二條走查沒有跑到收拾那一段），請到找租屋頁確認「${names.rulesListingTitle}」已下架`;
  const notes = DEMO
    ? [
        SCOPE === 'before-send' ? '這次選「走到送簽前」：沒有送簽，沒有對點點簽發任何請求，沒有用沙盒額度' : '這次選了「九步全走」：有沒有用到點點簽沙盒額度（往回算 24 小時 20 份）看第 7 步送簽的結果',
        `第 6 步交付契約全文的日期填 4 天前（${names.reviewDate}）：只限這次走查自己建的假資料，審閱期滿 3 日才能送簽的規則沒有修改也沒有繞過`,
        `資料：物件「${names.propertyName}」、主線刊登「${names.listingTitle}」、規則走查刊登「${names.rulesListingTitle}」與承租人「${names.tenantName}」都是這次新建的假資料，email 只用 example.com；沒有改動或刪除示範站既有的資料，也沒有用既有的草稿`,
        SCOPE === 'before-send' ? '地圖用示範站真的圖資' : '地圖用示範站真的圖資；簽署在點點簽沙盒，用 Quick Sign 代替簽署人操作點點簽的畫面',
        '截圖：審核台與找租屋頁是共用清單，只拍自己那一列或那張卡；找不到時內容區整塊遮住。失敗步驟的畫面原文只取頁面標題與回饋訊息',
        `結束前的收拾（主線）：${mainCleanup}`,
        `結束前的收拾（規則與紙本簽）：${rulesCleanup}`,
      ]
    : [];
  let summary = renderWalkthroughSummary(all, {
    target: process.env.WALK_TARGET === 'demo' ? 'demo' : 'local',
    commit: process.env.WALK_COMMIT?.slice(0, 9) ?? process.env.GITHUB_SHA?.slice(0, 9) ?? '',
    title: '屋主自租走查：從登錄物件到雙方簽完',
    businesses: [BUSINESS, RULES],
    requiredShots,
    notes,
    exampleManifest: SELF_RENTAL_EXAMPLES,
  });
  if (observed.length > 0) summary += `\n### 畫面觀察\n\n${observed.map((o) => `- ${o.step}：${o.text.replaceAll('|', '\\|')}`).join('\n')}\n`;
  writeFileSync(path.join(OUT, 'summary.md'), summary);
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ businesses: all.businesses(), steps: all.steps(), examples: exampleResults(all.steps(), SELF_RENTAL_EXAMPLES) }, null, 2));
  console.log(summary);
  const failed = all.steps().filter((s: { ok: boolean }) => !s.ok).map((s: { n: number; label: string }) => `第 ${s.n} 步「${s.label}」`);
  expect(all.businesses().length, '兩條走查都有執行').toBe(2);
  expect(failed, '失敗的步驟').toEqual([]);
  expect(missingShots(all.steps(), requiredShots, [BUSINESS, RULES]).map((m: { description: string }) => m.description), '缺少的截圖').toEqual([]);
});
