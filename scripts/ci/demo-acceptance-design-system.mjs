// 部署後驗收：設計系統展示站（#1132）。展示站只開給平台營運者，所以用示範站的平台營運者 admin@example.com 登入（登入與其他帳號相同：email 驗證碼，
// 見 demo-acceptance.mjs 的 login）。每次展示站更新後都要確認：8 頁都開得起來、有 ReUI 主題、不是沒有權限的畫面，並存整頁截圖給人看。
// 只看展示站：除了頁首的尺寸切換（「Linear 尺寸」「ReUI 預設」），不按任何會寫入的動作；品牌色不儲存。
// 切換記在 cookie（ds-theme）與網址參數 theme（src/components/reui/templates/ThemeSwitch.tsx、src/lib/design-system/ds-theme.ts）：
// 點一次「ReUI 預設」之後，換到其他頁不必再帶參數，所以下面逐頁開啟時網址都不帶 theme。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。page 由呼叫端傳入，所以單元測試能用假的。
// 畫面字串由 demo-acceptance-design-system.test.mjs 對照 src 的原始檔：畫面改字時測試先失敗，同步改 UI。

/** 示範站的平台營運者。 */
export const OPERATOR_EMAIL = 'admin@example.com';

/** 畫面上的字與 cookie 名稱。 */
export const UI = {
  switchNav: '尺寸主題',
  reui: 'ReUI 預設',
  linear: 'Linear 尺寸',
};
export const COOKIE_NAME = 'ds-theme';

/** 沒有權限的畫面上會出現的字：展示站的提示（src/lib/design-system/view.ts 的 FORBIDDEN_NOTICE）與 API 的 401 訊息（src/proxy.ts）。 */
export const FORBIDDEN_TEXTS = ['只有平台營運者身分能開啟設計系統', '尚未登入或沒有存取權'];

const BASE = '/settings/design-system';
/** 要開的 8 頁。key 是截圖檔名的一部分。 */
export const PAGES = [
  { key: 'overview', label: '總覽', path: BASE },
  { key: 'tokens', label: '代號', path: `${BASE}/tokens` },
  { key: 'components-button', label: '元件頁（按鈕）', path: `${BASE}/components/button` },
  { key: 'components-input', label: '元件頁（輸入框）', path: `${BASE}/components/input` },
  { key: 'templates-single', label: '單欄版型', path: `${BASE}/templates/single` },
  { key: 'templates-list', label: '列表版型', path: `${BASE}/templates/list` },
  { key: 'templates-info', label: '資訊頁版型（詳情）', path: `${BASE}/templates/info` },
  { key: 'templates-info-guided', label: '資訊頁版型（引導式建立）', path: `${BASE}/templates/info?mode=guided` },
];

const THEME_SELECTOR = '[data-theme="reui"]';
const HEADING_SELECTOR = 'h1, [data-slot="breadcrumb"]';
const SHOT_HEIGHT_MAX = 16_000;
/** 登入頁與 /demo/otp 不得截圖（登入頁、驗證碼頁不是展示站的內容）。 */
const NO_SHOT = (pathname) => pathname.startsWith('/login') || pathname.startsWith('/demo/otp');

/** 截圖的檔案路徑。沒設資料夾（DEMO_SCREENSHOT_DIR）就不截，回 null。 */
export function shotPath(dir, spec) {
  return dir ? `${String(dir).replace(/\/$/, '')}/demo-design-system-${spec.key}.png` : null;
}

/** 一頁的判定。回傳不通過的原因（空陣列代表通過）。純函式。 */
export function pageProblems({ path, status, finalPath, hasTheme, hasHeading, bodyText }) {
  const problems = [];
  if (!(typeof status === 'number' && status < 400)) problems.push(`${path} 回應 ${status ?? '無'}`);
  if (String(finalPath).startsWith('/login')) problems.push(`${path} 被導向登入頁`);
  if (!hasTheme) problems.push(`${path} 沒有 ReUI 主題（找不到 ${THEME_SELECTOR}）`);
  if (!hasHeading) problems.push(`${path} 沒有 h1 或麵包屑`);
  const hit = FORBIDDEN_TEXTS.find((text) => String(bodyText).includes(text));
  if (hit) problems.push(`${path} 顯示沒有權限的畫面：「${hit}」`);
  return problems;
}

/** 整頁截圖：外殼只有工作區會捲動，所以先把視窗拉到內容那麼高再拍，拍完還原（做法同 e2e/flows/design-system-reui.e2e.ts 的 fullPageShot）。 */
export async function fullPageShot(page, path) {
  const original = page.viewportSize();
  const total = await page.evaluate(() => {
    const scrollers = Array.from(document.querySelectorAll('*')).filter((el) => el.scrollHeight > el.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY));
    const extra = scrollers.reduce((max, el) => Math.max(max, el.scrollHeight - el.clientHeight), 0);
    return Math.max(document.documentElement.scrollHeight, window.innerHeight + extra);
  });
  if (original) await page.setViewportSize({ width: original.width, height: Math.min(total, SHOT_HEIGHT_MAX) });
  try {
    await page.screenshot({ path, fullPage: true });
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

/** 不帶任何參數開總覽（切換前的狀態）。被導向登入頁或回應失敗時丟出說明。 */
export async function openOverview(page) {
  const response = await page.goto(PAGES[0].path);
  if (!response || !response.ok()) throw new Error(`${PAGES[0].path} 回應 ${response?.status() ?? '無'}`);
  if (new URL(page.url()).pathname.startsWith('/login')) throw new Error(`${PAGES[0].path} 被導向登入頁`);
  await page.locator(HEADING_SELECTOR).first().waitFor({ timeout: 20_000 });
}

/** 按頁首的尺寸切換，等網址帶上 theme，再確認 [data-theme="reui"] 的有無。這是唯一會按的東西，只改這個瀏覽器的 cookie，不寫入伺服器。 */
export async function switchTheme(page, theme) {
  const label = theme === 'reui' ? UI.reui : UI.linear;
  await page.getByRole('navigation', { name: UI.switchNav }).getByRole('link', { name: label }).click();
  await page.waitForURL((url) => url.searchParams.get('theme') === theme, { timeout: 20_000 });
  const has = (await page.locator(THEME_SELECTOR).count()) > 0;
  if (theme === 'reui' && !has) throw new Error(`切到「${UI.reui}」後，頁面沒有 ${THEME_SELECTOR}`);
  if (theme === 'linear' && has) throw new Error(`切回「${UI.linear}」後，頁面還有 ${THEME_SELECTOR}`);
}

/** 開一頁（網址不帶 theme，靠 cookie），逐條判定，並在有設資料夾時存整頁截圖。不通過時丟出所有原因。 */
export async function visitPage(page, spec, { shotDir } = {}) {
  const response = await page.goto(spec.path);
  const finalPath = new URL(page.url()).pathname;
  const redirected = NO_SHOT(finalPath);
  let hasHeading = false;
  if (!redirected) hasHeading = await page.locator(HEADING_SELECTOR).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  const hasTheme = (await page.locator(THEME_SELECTOR).count()) > 0;
  const bodyText = redirected ? '' : await page.locator('body').innerText();
  const out = shotPath(shotDir, spec);
  // 登入頁與 /demo/otp 不截；其他頁即使判定不通過也截，給人看是什麼畫面
  if (out && !redirected) await fullPageShot(page, out);
  const problems = pageProblems({ path: spec.path, status: response?.status(), finalPath, hasTheme, hasHeading, bodyText });
  if (problems.length > 0) throw new Error(problems.join('；'));
}
