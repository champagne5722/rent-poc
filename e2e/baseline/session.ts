import fs from 'node:fs';
import path from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// 現況基準（MIL-170）的登入與多身分工具。
// 一個瀏覽器開多個 context，每個 context 是一位使用者。登入走 email 驗證碼流程，與 e2e/helpers/login.ts 相同，
// 但這裡的使用者可能已經有身分（營運者），也可能要等一下才有身分，所以登入後只等「離開登入頁」或「進入無身分提示」。

const OTP_LENGTH = 6;
const FIXED_NOW = new Date('2026-11-10T10:00:00+08:00');

export const FIXED_ENVIRONMENT = {
  baseURL: process.env.BASE_URL ?? 'http://localhost:3410',
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  timezoneId: 'Asia/Taipei',
  locale: 'zh-TW',
  colorScheme: 'light' as const,
};

async function readOtpFor(page: Page, email: string): Promise<string> {
  let code: string | undefined;
  await expect(async () => {
    const html = await (await page.request.get('/demo/otp')).text();
    const rows = html.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
    const row = rows.find((r) => r.includes(email));
    code = row?.match(new RegExp(`>(\\d{${OTP_LENGTH}})<`))?.[1];
    expect(code).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return code as string;
}

/** 開一個新的 context，瀏覽器端時間固定在 2026-11-10 10:00（台北），與 E2E 截圖基準一致。 */
export async function newUserContext(
  browser: Browser,
  options: { storageState?: string; viewport?: { width: number; height: number }; deviceScaleFactor?: number } = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({
    ...FIXED_ENVIRONMENT,
    viewport: options.viewport ?? FIXED_ENVIRONMENT.viewport,
    // 截圖用 2 倍時傳 2（設計系統的截圖，#1132）
    deviceScaleFactor: options.deviceScaleFactor ?? FIXED_ENVIRONMENT.deviceScaleFactor,
    storageState: options.storageState,
  });
  await context.clock.setFixedTime(FIXED_NOW);
  await muteDevServerReload(context);
  return context;
}

// next dev 送給頁面、會讓頁面整頁重載或重新讀取畫面的熱更新訊息（#940）。
// 任一頁第一次打到還沒編譯的路由時，next dev 重新編譯，並把編譯雜湊（sync）送給所有已連線的頁面。
// 頁面收到和上一次 sync 不同的雜湊時當成伺服器重啟而整頁重載，打斷正在進行的換頁與點擊。
// 測試期間程式碼不變，所以這些訊息不轉給頁面。其他訊息照常轉送，因為頁面要靠它們運作：
// - building、built：頁面內換到新路由前，要先套用新路由的 webpack 執行環境，擋掉的話換頁會卡住。
// - 二進位訊息：React 的除錯資料，擋掉的話頁面不會完成 hydration。
const RELOADING_HMR_MESSAGES = new Set([
  'sync',
  'serverComponentChanges',
  'reloadPage',
  'addedPage',
  'removedPage',
  'middlewareChanges',
  'clientChanges',
  'serverOnlyChanges',
  'turbopack-connected',
  'turbopack-message',
]);

/** 不讓 next dev 的熱更新重載測試中的頁面。頁面送給 dev server 的訊息（例如告訴它哪些路由還在用）照常轉送。 */
export async function muteDevServerReload(context: BrowserContext): Promise<void> {
  await context.routeWebSocket(/\/_next\/webpack-hmr/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((message) => {
      if (typeof message === 'string' && RELOADING_HMR_MESSAGES.has(hmrMessageType(message))) return;
      ws.send(message);
    });
  });
}

function hmrMessageType(message: string): string {
  try {
    const parsed: unknown = JSON.parse(message);
    if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) return String(parsed.type);
  } catch {
    // 不是 JSON 的文字訊息照常轉送
  }
  return '';
}

/** 開登入頁，等到「登入表單出現」或「已登入而被導走」其中一個（各最多 10 秒）。登入頁對已登入的人用 redirect()，goto 先回來、網址還是 /login，之後才轉走（#1222）。 */
async function openLogin(page: Page): Promise<'form' | 'away'> {
  await page.goto('/login');
  if (!new URL(page.url()).pathname.startsWith('/login')) return 'away';
  return Promise.race([
    page.getByLabel('email').waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'form' as const),
    page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 10_000, waitUntil: 'commit' }).then(() => 'away' as const),
  ]);
}

/** 用 email 驗證碼登入。回傳登入後的網址。第一次登入的 email 會停在 /login?notice=no-identity。 */
export async function signIn(page: Page, email: string): Promise<string> {
  await expect(async () => {
    // 已經登入的 context 會被導走
    if ((await openLogin(page)) === 'away') return;
    // 每一步都有短逾時：表單在填寫途中被導走時丟出錯誤，讓 toPass 重試，不等到整個測試逾時
    await page.getByLabel('email').fill(email, { timeout: 5_000 });
    await page.getByRole('button', { name: '寄送驗證碼' }).click({ timeout: 5_000 });
    await expect(page.getByText('驗證碼已寄出')).toBeVisible({ timeout: 5_000 });
    const code = await readOtpFor(page, email);
    await page.keyboard.type(code);
    // 網址換掉就算登入完成，不等落地頁載入：落地頁第一次編譯時 load 事件會超過 15 秒（例如承租人端 /tenant）
    await page.waitForURL((url) => !url.pathname.startsWith('/login') || url.search.includes('notice=no-identity'), { timeout: 15_000, waitUntil: 'commit' });
  }).toPass({ timeout: 150_000 });
  return page.url();
}

/** 登入狀態的快取目錄。Playwright 只在整次執行開始時清空 e2e-results，所以同一次執行的各個 worker 共用。 */
const SIGNIN_CACHE_DIR = path.join('e2e-results', '.auth');

/**
 * 同 signIn，但同一次執行內只走一次驗證碼流程（#1222）。
 * 原因：Playwright 在測試失敗後會換掉整個 worker，新 worker 重跑 beforeAll；每次都重新登入，一個失敗的測試後面就多一段登入時間，
 * 失敗多時整個工作被逾時中止。第一次登入後把 cookie 存起來，之後的 worker 直接載入並確認還在登入狀態，失效才重新登入。
 */
export async function signInCached(page: Page, email: string): Promise<string> {
  const file = path.join(SIGNIN_CACHE_DIR, `signin-${email.replace(/[^a-z0-9]/gi, '_')}.json`);
  if (fs.existsSync(file)) {
    try {
      const state = JSON.parse(fs.readFileSync(file, 'utf8')) as { cookies: Parameters<BrowserContext['addCookies']>[0] };
      await page.context().addCookies(state.cookies);
      // 帶著 cookie 開登入頁：被導走就是真的已登入，直接回來；還看得到登入表單就是 cookie 失效，清掉再走完整登入
      if ((await openLogin(page)) === 'away') return page.url();
    } catch {
      // 檔案壞掉或登入頁沒有反應：當作沒有快取
    }
    await page.context().clearCookies();
  }
  const url = await signIn(page, email);
  fs.mkdirSync(SIGNIN_CACHE_DIR, { recursive: true });
  await page.context().storageState({ path: file });
  return url;
}

/** 第一次登入的帳號建屋主組織。 */
export async function createOwnerOrg(page: Page, orgName: string): Promise<void> {
  const response = await page.request.post('/api/onboarding/owner', { data: { name: orgName } });
  if (!response.ok()) throw new Error(`建立屋主組織失敗：${response.status()} ${await response.text()}`);
}

/** 第一次登入的帳號建執業主體組織。統編 8 碼數字，業別至少一個。 */
export async function createPracticeOrg(
  page: Page,
  options: { name: string; taxId: string; entityType: 'company' | 'firm'; kinds: Array<'management' | 'master_lease' | 'brokerage'> },
): Promise<void> {
  const response = await page.request.post('/api/onboarding/practice', { data: options });
  if (!response.ok()) throw new Error(`建立執業主體失敗：${response.status()} ${await response.text()}`);
}
