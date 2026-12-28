import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// 現況基準（MIL-170）的登入與多身分工具。
// 一個瀏覽器開多個 context，每個 context 是一位使用者。登入走 email 驗證碼流程，與 e2e/helpers/login.ts 相同，
// 但這裡的使用者可能已經有身分（營運者），也可能要等一下才有身分，所以登入後只等「離開登入頁」或「進入無身分提示」。

// 平常 6 碼；同一個 email 累計猜錯多次之後是 8 碼（src/lib/auth/config.ts）
const OTP_DIGITS = '6,8';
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
    code = row?.match(new RegExp(`>(\\d{${OTP_DIGITS}})<`))?.[1];
    expect(code).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return code as string;
}

/**
 * 每個新 context 開好後要做的事。走查對示範站執行時，在這裡補第一層保護的標頭（e2e/walkthrough/target-demo.ts）。
 * 預設是空的，其他測試不受影響。
 */
export const contextInitializers: Array<(context: BrowserContext) => Promise<void>> = [];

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
  // 走查（WALK_REAL_TIME=1，由 run-e2e.sh 的 walkthrough 設定；對示範站執行時 WALK_TARGET=demo）一律用真實時間：伺服器與資料都以今天計算
  if (process.env.WALK_TARGET !== 'demo' && process.env.WALK_REAL_TIME !== '1') await context.clock.setFixedTime(FIXED_NOW);
  await muteDevServerReload(context);
  for (const init of contextInitializers) await init(context);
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

// 登入過的 email 記住 session（#1239）。同一個 email 60 秒內不能重寄驗證碼（src/lib/auth/otp-rules.ts），
// 每個測試檔各自用營運者登入時，每次都要空等約 60 秒，CI 一輪合計約 6 分鐘。
// 放在 Playwright 的輸出目錄：每次執行開始時會清空，不會帶到下一次的資料庫。
const SESSION_DIR = 'e2e-results/.auth/sessions';
const sessionFile = (email: string) => `${SESSION_DIR}/${encodeURIComponent(email)}.json`;
type Cookies = Awaited<ReturnType<BrowserContext['cookies']>>;

/**
 * 登入。這次執行登入過同一個 email 時沿用它的 session，否則用 email 驗證碼登入。
 * 回傳登入後的網址。第一次登入的 email 會停在 /login?notice=no-identity，這種 session 不記，因為之後會建立身分。
 */
export async function signIn(page: Page, email: string): Promise<string> {
  if (existsSync(sessionFile(email))) await page.context().addCookies(JSON.parse(readFileSync(sessionFile(email), 'utf8')) as Cookies);
  await expect(async () => {
    await page.goto('/login');
    // 已經登入的 context 會被導走。登入頁用串流回應，goto 完成時可能還停在 /login，之後才導走，
    // 所以等「email 欄位出現」或「離開登入頁」其中一個，才判斷有沒有登入（run 50790326866）
    const field = page.getByLabel('email');
    await Promise.race([
      field.waitFor({ timeout: 15_000 }),
      page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15_000, waitUntil: 'commit' }),
    ]);
    if (!new URL(page.url()).pathname.startsWith('/login')) return;
    await field.fill(email);
    await page.getByRole('button', { name: '寄送驗證碼' }).click();
    await expect(page.getByText('驗證碼已寄出')).toBeVisible({ timeout: 5_000 });
    const code = await readOtpFor(page, email);
    await page.keyboard.type(code);
    // 網址換掉就算登入完成，不等落地頁載入：落地頁第一次編譯時 load 事件會超過 15 秒（例如承租人端 /tenant）
    await page.waitForURL((url) => !url.pathname.startsWith('/login') || url.search.includes('notice=no-identity'), { timeout: 15_000, waitUntil: 'commit' });
  }).toPass({ timeout: 150_000 });
  if (!page.url().includes('notice=no-identity')) {
    mkdirSync(SESSION_DIR, { recursive: true });
    writeFileSync(sessionFile(email), JSON.stringify(await page.context().cookies()));
  }
  return page.url();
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
