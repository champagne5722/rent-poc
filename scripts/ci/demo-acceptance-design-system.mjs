import { readFileSync } from 'node:fs';

// 部署後驗收：設計系統展示站（#1132）。展示站只開給平台營運者，所以用示範站的平台營運者 admin@example.com 登入（登入與其他帳號相同：email 驗證碼，
// 見 demo-acceptance.mjs 的 login）。每次展示站更新後都要確認：10 頁都開得起來、有 ReUI 主題、不是沒有權限的畫面。
// 只看展示站：除了頁首的尺寸切換（「Linear 尺寸」「ReUI 預設」），不按任何會寫入的動作；品牌色不儲存。
// 不存截圖、不上傳成品（這個 repo 是公開的，驗收流程不得上傳成品，#1020）。證據改成上線後真的量到的值：每頁量頁首高、標題字級與字重、
// 內文字級、預設按鈕高與文字主色，和 src/components/reui/theme-reui.css 的值比對，寫進步驟摘要那一列。預期值從那個檔讀，不另抄數字。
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
/** 要開的 10 頁。key 是截圖檔名的一部分。official：整頁是 shadcn/ui 官方外框（#1222），尺寸照官方，預期值另外讀 theme-official.css。 */
export const PAGES = [
  { key: 'overview', label: '總覽', path: BASE },
  { key: 'tokens', label: '設計變數', path: `${BASE}/tokens` },
  { key: 'components-button', label: '元件頁（按鈕）', path: `${BASE}/components/button` },
  { key: 'components-input', label: '元件頁（輸入框）', path: `${BASE}/components/input` },
  { key: 'templates-single', label: '單欄版型', path: `${BASE}/templates/single` },
  { key: 'templates-list', label: '列表版型', path: `${BASE}/templates/list` },
  { key: 'templates-info', label: '資訊頁版型（詳情）', path: `${BASE}/templates/info` },
  { key: 'templates-info-guided', label: '資訊頁版型（引導式建立）', path: `${BASE}/templates/info?mode=guided` },
  { key: 'compositions-shell', label: '應用組合（外框）', path: `${BASE}/compositions/shell`, official: true },
  { key: 'compositions-list', label: '應用組合（資料列表）', path: `${BASE}/compositions/list`, official: true },
];

const THEME_SELECTOR = '[data-theme="reui"]';
/**
 * 頁首的頁面名稱（h1）或麵包屑。必須限定在版型的頁首（page-header）裡：後台外框（AppShell.tsx）在二級以下的頁面另有一條麵包屑，
 * 用版型的頁面把它藏起來，而它排在前面。不限定時會等那條藏起來的，逾時後判失敗（部署 run 50766463035 的 7 頁）。
 * 官方外框的頁（#1222）沒有 page-header，頁面標題在根節點 data-official 底下的 page-heading。
 */
export const HEADING_SELECTOR = '[data-slot="page-header"] h1, [data-slot="page-header"] [data-slot="breadcrumb"], [data-official] [data-slot="page-heading"] h1';
/** 被導向登入頁或 /demo/otp 時，不量也不當成展示站的內容。 */
const NOT_SHOWCASE = (pathname) => pathname.startsWith('/login') || pathname.startsWith('/demo/otp');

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

const REUI_CSS = new URL('../../src/components/reui/theme-reui.css', import.meta.url);
const OFFICIAL_CSS = new URL('../../src/components/reui/theme-official.css', import.meta.url);
const REUI_BLOCK = ":root:has([data-theme='reui']) {";
const OFFICIAL_BLOCK = ':root:has([data-official]) {';
/** 官方外框的頁的根字級（瀏覽器預設），rem 換算用。 */
const OFFICIAL_ROOT_PX = 16;

/** 第一個 opener 區塊的代號，不解參照。 */
function rawTokens(css, opener, file) {
  const text = String(css).replace(/\/\*[\s\S]*?\*\//g, '');
  const start = text.indexOf(opener);
  if (start < 0) throw new Error(`${file} 找不到 ${opener.replace(/ \{$/, '')} 區塊`);
  const block = text.slice(text.indexOf('{', start) + 1, text.indexOf('\n}', start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** 讀 theme-reui.css 第一個 :root:has([data-theme='reui']) 區塊的代號，解開 var() 的參照。回傳 { 代號: 值 }。有 officialCss 時疊上 theme-official.css 的值。 */
export function readThemeTokens(css, officialCss) {
  const raw = { ...rawTokens(css, REUI_BLOCK, 'theme-reui.css'), ...(officialCss === undefined ? {} : rawTokens(officialCss, OFFICIAL_BLOCK, 'theme-official.css')) };
  const resolve = (value, depth = 0) => (depth > 5 ? value : value.replace(/var\((--[\w-]+)\)/g, (_m, name) => (raw[name] === undefined ? _m : resolve(raw[name], depth + 1))));
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, resolve(v)]));
}

const px = (value, name) => {
  const m = /^([\d.]+)(px|rem)$/.exec(String(value ?? ''));
  if (!m || Number.isNaN(Number(m[1]))) throw new Error(`主題檔的 ${name} 不是 px 或 rem 值：${value}`);
  return Number(m[1]) * (m[2] === 'rem' ? OFFICIAL_ROOT_PX : 1);
};

/** 預期值，全部從主題檔的代號來：頁首高、標題字級與字重、內文字級、預設按鈕高、文字主色。官方外框的頁傳第二個參數（theme-official.css）。 */
export function expectedFromCss(css, officialCss) {
  const t = readThemeTokens(css, officialCss);
  const color = String(t['--foreground'] ?? '').toLowerCase();
  if (!/^(#[0-9a-f]{6}|oklch\([\d. ]+\))$/.test(color)) throw new Error(`主題檔的 --foreground 不是色碼：${t['--foreground']}`);
  return {
    headerHeight: px(t['--shell-header-height'], '--shell-header-height'),
    titleSize: px(t['--type-page-size'], '--type-page-size'),
    titleWeight: Number(t['--type-page-weight']),
    bodySize: px(t['--type-body-size'], '--type-body-size'),
    buttonHeight: px(t['--control-height'], '--control-height'),
    color,
  };
}

export function loadExpected() {
  return expectedFromCss(readFileSync(REUI_CSS, 'utf8'));
}

/** 官方外框的頁（PAGES 的 official）的預期值。 */
export function loadOfficialExpected() {
  return expectedFromCss(readFileSync(REUI_CSS, 'utf8'), readFileSync(OFFICIAL_CSS, 'utf8'));
}

const mul = (m, v) => m.map((row) => row.reduce((sum, x, i) => sum + x * v[i], 0));
/**
 * 顏色換成 OKLab。同一個顏色，瀏覽器會依建置後的樣式回報成 rgb()、lab() 或 oklch()，比字串會誤判，所以換到同一個色彩空間再比。
 * 認得 #rrggbb、rgb()、lab()（CIE，D50）、oklab()、oklch()，不透明的才認；其他寫法回傳 null。係數取自 CSS Color 4。
 */
export function toOklab(color) {
  const text = String(color).trim().toLowerCase();
  const hex = /^#([0-9a-f]{6})$/.exec(text);
  const fn = /^(rgb|rgba|lab|oklab|oklch)\(([^)]*)\)$/.exec(text);
  if (!hex && !fn) return null;
  const parts = hex ? [0, 2, 4].map((i) => Number.parseInt(hex[1].slice(i, i + 2), 16)) : fn[2].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.length > 4 || parts.some(Number.isNaN) || (parts.length === 4 && parts[3] !== 1)) return null;
  const [x, y, z] = parts;
  const kind = hex ? 'rgb' : fn[1];
  if (kind === 'oklab') return [x, y, z];
  if (kind === 'oklch') return [x, y * Math.cos((z * Math.PI) / 180), y * Math.sin((z * Math.PI) / 180)];
  let xyz;
  if (kind === 'lab') {
    const fy = (x + 16) / 116;
    const inv = (t) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
    const d50 = [0.9642956764295677 * inv(fy + y / 500), inv(fy), 0.8251046025104602 * inv(fy - z / 200)];
    xyz = mul([[0.955473421488075, -0.02309845494876471, 0.06325924320057072], [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323], [0.012314014864481998, -0.020507649298898964, 1.330365926242124]], d50);
  } else {
    const linear = parts.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    xyz = mul([[0.41239079926595934, 0.357584339383878, 0.1804807884018343], [0.21263900587151027, 0.715168678767756, 0.07219231536073371], [0.01933081871559182, 0.11919477979462598, 0.9505321522496607]], linear);
  }
  const lms = mul([[0.819022437996703, 0.3619062600528904, -0.1288737815209879], [0.0329836539323885, 0.9292868615863434, 0.0361446663506424], [0.0481771893596242, 0.2642395317527308, 0.6335478284694309]], xyz).map(Math.cbrt);
  return mul([[0.210454268309314, 0.7936177747023054, -0.0040720430116193], [1.9779985324311684, -2.42859224204858, 0.450593709617411], [0.0259040424655478, 0.7827717124575296, -0.8086757549230774]], lms);
}
/** 兩個顏色在 OKLab 的距離不超過這個值才算相同。只容許 8 位元色值的進位；肉眼剛分得出的差約是 0.02。 */
const COLOR_TOLERANCE = 0.005;
export const sameColor = (a, b) => {
  const [p, q] = [toOklab(a), toOklab(b)];
  return p !== null && q !== null && Math.hypot(...p.map((v, i) => v - q[i])) <= COLOR_TOLERANCE;
};
const TOLERANCE = 1;
const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
/** 字級取小數的計算值，差 0.1px 內才算相同（不套用高度的 1px 容差）。 */
const sameSize = (a, b) => Math.abs(a - b) < 0.1;

/**
 * 在瀏覽器裡量這一頁（交給 page.evaluate）。回傳可序列化的量測值。
 * 標題：頁首的 h1 優先；頁首是麵包屑時取內容欄的 h1；都沒有就是 null（麵包屑頁沒有可比對的頁面標題）。
 * 頁首：版型的 page-header；官方外框的頁是 data-official 底下的 shell-header。
 * 內文：第一個可見的卡片內容，沒有就用官方資料表的分頁內容（tabs-content，只看官方外框的頁），再沒有用工作區。按鈕：可見的預設按鈕，不含頁首、密度區塊與 inert 預覽。
 */
export function measureInBrowser() {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const header = document.querySelector('[data-slot="page-header"], [data-official] [data-slot="shell-header"]');
  const headerH1 = header ? Array.from(header.querySelectorAll('h1')).find(visible) : null;
  const contentH1 = Array.from(document.querySelectorAll('h1')).find((el) => visible(el) && !el.closest('[inert]') && !(header && header.contains(el)));
  const title = headerH1 ?? contentH1 ?? null;
  const titleStyle = title ? getComputedStyle(title) : null;
  const body = Array.from(document.querySelectorAll('[data-slot="card-content"]')).find((el) => visible(el) && !el.closest('[inert]')) ?? document.querySelector('[data-official] [data-slot="tabs-content"]') ?? document.querySelector('[data-scroll-region="workspace"]');
  const bodyStyle = body ? getComputedStyle(body) : null;
  const buttons = Array.from(document.querySelectorAll('.cn-button-size-default, [data-official] :is(a, button)[data-size="default"]'))
    .filter((el) => visible(el) && el.dataset.slot !== 'sidebar-menu-button' && !el.closest('[inert], nextjs-portal, [data-density]') && !(header && header.contains(el)))
    .map((el) => el.offsetHeight);
  return {
    headerHeight: header ? header.offsetHeight : null,
    title: titleStyle ? { inHeader: Boolean(headerH1), size: Number.parseFloat(titleStyle.fontSize), weight: Number(titleStyle.fontWeight) } : null,
    bodySize: bodyStyle ? Number.parseFloat(bodyStyle.fontSize) : null,
    bodyColor: bodyStyle ? bodyStyle.color : null,
    buttons,
  };
}

/** 量到的值和預期值比對。回傳不符的說明（空陣列代表通過）。純函式。 */
export function measureProblems(m, expected) {
  const out = [];
  if (m.headerHeight === null) out.push('量不到頁首');
  else if (!near(m.headerHeight, expected.headerHeight)) out.push(`頁首高 ${m.headerHeight}px，應為 ${expected.headerHeight}px`);
  if (m.title) {
    if (m.title.inHeader) {
      if (!sameSize(m.title.size, expected.titleSize)) out.push(`頁面標題字級 ${m.title.size}px，應為 ${expected.titleSize}px`);
    } else if (!(m.title.size >= expected.titleSize)) out.push(`內容欄的 h1 字級 ${m.title.size}px，不得小於頁面標題 ${expected.titleSize}px`);
    if (m.title.weight !== expected.titleWeight) out.push(`標題字重 ${m.title.weight}，應為 ${expected.titleWeight}`);
  }
  if (m.bodySize === null) out.push('量不到內文');
  else if (!sameSize(m.bodySize, expected.bodySize)) out.push(`內文字級 ${m.bodySize}px，應為 ${expected.bodySize}px`);
  if (m.bodyColor !== null && !sameColor(m.bodyColor, expected.color)) out.push(`文字主色 ${m.bodyColor}，應為 ${expected.color}`);
  for (const h of new Set(m.buttons)) if (!near(h, expected.buttonHeight)) out.push(`預設按鈕高 ${h}px，應為 ${expected.buttonHeight}px`);
  return out;
}

/** 寫進步驟摘要那一列的量測值。只有數字與色值，不含帳密與網址參數。 */
export function measureDetail(m) {
  const heights = [...new Set(m.buttons)];
  return [
    `頁首 ${m.headerHeight ?? '無'}px`,
    m.title ? `標題 ${m.title.size}px／${m.title.weight}${m.title.inHeader ? '' : '（內容欄）'}` : '標題 無（麵包屑）',
    `內文 ${m.bodySize ?? '無'}px`,
    heights.length > 0 ? `按鈕 ${heights.join('、')}px（${m.buttons.length} 個）` : '按鈕 無',
    `文字色 ${m.bodyColor ?? '無'}`,
  ].join('；');
}

/** 開一頁（網址不帶 theme，靠 cookie），逐條判定並量測。不通過時丟出所有原因；通過時回傳 { detail }，寫進步驟摘要。 */
export async function visitPage(page, spec, { expected } = {}) {
  const response = await page.goto(spec.path);
  const finalPath = new URL(page.url()).pathname;
  const redirected = NOT_SHOWCASE(finalPath);
  let hasHeading = false;
  if (!redirected) hasHeading = await page.locator(HEADING_SELECTOR).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  const hasTheme = (await page.locator(THEME_SELECTOR).count()) > 0;
  const bodyText = redirected ? '' : await page.locator('body').innerText();
  const problems = pageProblems({ path: spec.path, status: response?.status(), finalPath, hasTheme, hasHeading, bodyText });
  let measured = null;
  if (!redirected && expected) {
    measured = await page.evaluate(measureInBrowser);
    problems.push(...measureProblems(measured, expected).map((p) => `${spec.path} ${p}`));
  }
  // 失敗時也寫出量到的值，不必重跑才知道
  if (problems.length > 0) throw new Error([...problems, ...(measured ? [`量到：${measureDetail(measured)}`] : [])].join('；'));
  return { detail: measured ? measureDetail(measured) : '' };
}
