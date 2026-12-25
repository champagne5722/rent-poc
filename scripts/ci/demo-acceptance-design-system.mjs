import { readFileSync } from 'node:fs';
import { isKnownColor, sameColor } from './demo-acceptance-color.mjs';

export { sameColor };

// 部署後驗收：設計系統展示站（#1132）。展示站只開給平台營運者，所以用示範站的平台營運者 admin@example.com 登入（登入與其他帳號相同：email 驗證碼，
// 見 demo-acceptance.mjs 的 login）。每次展示站更新後都要確認：16 頁都開得起來、有 ReUI 主題、不是沒有權限的畫面。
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
// 型別（#1387）：合併前的量測（e2e/flows/design-system-acceptance-measure.e2e.ts）用 typeof import 取這支腳本的匯出。
// 下面的 JSDoc 寫明 E2E 會用到的匯出的參數與回傳型別，參數改了形狀時型別檢查失敗（沒寫時參數被推斷成 any，型別檢查抓不到）。
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {'reui' | 'linear'} Theme */
/** @typedef {{ key: string, label: string, path: string, official?: boolean, standalone?: boolean }} PageSpec */
/** @typedef {{ headerHeight: number, titleSize: number, titleWeight: number, bodySize: number, buttonHeight: number, color: string }} Expected */
/** 要開的 17 頁。key 是截圖檔名的一部分。official：整頁是 shadcn/ui 官方外框（#1222），尺寸照官方，預期值另外讀 theme-official.css。
 * standalone：沒有後台外框的整頁（簽署人用手機看的頁，#1537），沒有頁首與側欄，不量頁首與標題的尺寸；改量它有的東西（standaloneProblems）。 */
/** @type {readonly PageSpec[]} */
export const PAGES = [
  { key: 'overview', label: '總覽', path: BASE, official: true },
  { key: 'tokens', label: '設計變數', path: `${BASE}/tokens` },
  { key: 'components-button', label: '元件頁（按鈕）', path: `${BASE}/components/button` },
  { key: 'components-input', label: '元件頁（輸入框）', path: `${BASE}/components/input` },
  { key: 'templates-single', label: '單欄版型', path: `${BASE}/templates/single` },
  { key: 'templates-list', label: '列表版型', path: `${BASE}/templates/list` },
  { key: 'templates-info', label: '資訊頁版型（詳情）', path: `${BASE}/templates/info` },
  { key: 'templates-info-guided', label: '資訊頁版型（引導式建立）', path: `${BASE}/templates/info?mode=guided` },
  { key: 'compositions-shell', label: '應用組合（外框）', path: `${BASE}/compositions/shell`, official: true },
  { key: 'compositions-list', label: '應用組合（資料列表）', path: `${BASE}/compositions/list`, official: true },
  { key: 'prototypes-cases', label: '原型（案件列表）', path: `${BASE}/prototypes/cases`, official: true },
  { key: 'prototypes-case-detail', label: '原型（案件詳情）', path: `${BASE}/prototypes/cases/case-1`, official: true },
  { key: 'prototypes-case-owner-view', label: '原型（屋主看包租案件）', path: `${BASE}/prototypes/case-owner-view`, official: true },
  { key: 'prototypes-property-new', label: '原型（登錄物件）', path: `${BASE}/prototypes/properties/new`, official: true },
  { key: 'prototypes-case-new', label: '原型（新增案件對話框）', path: `${BASE}/prototypes/cases/new`, official: true },
  { key: 'prototypes-paper-confirm', label: '原型（紙本簽署確認頁）', path: `${BASE}/prototypes/paper-confirm`, standalone: true },
  { key: 'prototypes-signature-editor', label: '原型（簽名框編輯器）', path: `${BASE}/prototypes/signature-editor`, official: true },
];

const THEME_SELECTOR = '[data-theme="reui"]';
/**
 * 頁首的頁面名稱（h1）或麵包屑。必須限定在版型的頁首（page-header）裡：後台外框（AppShell.tsx）在二級以下的頁面另有一條麵包屑，
 * 用版型的頁面把它藏起來，而它排在前面。不限定時會等那條藏起來的，逾時後判失敗（部署 run 50766463035 的 7 頁）。
 * 官方外框的頁（#1222）沒有 page-header，頁面標題在根節點 data-official 底下的 page-heading。
 */
export const HEADING_SELECTOR = '[data-slot="page-header"] h1, [data-slot="page-header"] [data-slot="breadcrumb"], [data-official] [data-slot="page-heading"] h1';
/** 沒有後台外框的整頁（PAGES 的 standalone）：頁面標題在簽署人看到的內容裡，不在頁首。 */
export const STANDALONE_HEADING = '[data-slot="prototype-standalone"] main h1';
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

/** 有頁首尺寸切換的頁：設計變數（舊版的展示頁）。總覽是官方外框，沒有切換（#1633）。 */
export const SWITCH_PATH = `${BASE}/tokens`;

/**
 * 不帶任何參數開有尺寸切換的頁（切換前的狀態）。被導向登入頁或回應失敗時丟出說明。
 * @param {Page} page
 * @returns {Promise<void>}
 */
export async function openSwitchPage(page) {
  const response = await page.goto(SWITCH_PATH);
  if (!response || !response.ok()) throw new Error(`${SWITCH_PATH} 回應 ${response?.status() ?? '無'}`);
  if (new URL(page.url()).pathname.startsWith('/login')) throw new Error(`${SWITCH_PATH} 被導向登入頁`);
  await page.locator(HEADING_SELECTOR).first().waitFor({ timeout: 20_000 });
}

/**
 * 在瀏覽器裡判斷頁首的切換連結能不能互動（交給 page.waitForFunction）。cookie 是連結的 onClick 寫的（ThemeSwitch.tsx），
 * 頁面還沒 hydrate 時連結只有 href，點下去只換網址、不寫 cookie。React 在 hydrate 時把元件的 props 掛在 DOM 節點的 __reactProps$ 開頭的屬性上，
 * 有 onClick 才代表點下去會寫 cookie。
 */
export function switchLinkInteractive({ nav, label }) {
  const link = Array.from(document.querySelectorAll(`nav[aria-label="${nav}"] a`)).find((a) => a.textContent === label);
  if (!link) return false;
  const key = Object.keys(link).find((k) => k.startsWith('__reactProps$'));
  return Boolean(key) && typeof link[key]?.onClick === 'function';
}

/**
 * 按頁首的尺寸切換，等網址帶上 theme，再確認 [data-theme="reui"] 的有無。這是唯一會按的東西，只改這個瀏覽器的 cookie，不寫入伺服器。
 * @param {Page} page
 * @param {Theme} theme
 * @returns {Promise<void>}
 */
export async function switchTheme(page, theme) {
  const label = theme === 'reui' ? UI.reui : UI.linear;
  // 點之前先等連結可以互動（#1387，本機 E2E 的開發伺服器剛編譯完時，點擊發生在 hydrate 之前）。只點一次：
  // 點完 cookie 不是要的值就失敗，不重試，部署後驗收才看得到「點一次沒有切成功」的情況（審查留言 8027658747）。
  await page.waitForFunction(switchLinkInteractive, { nav: UI.switchNav, label }, { timeout: 20_000 });
  await page.getByRole('navigation', { name: UI.switchNav }).getByRole('link', { name: label }).click();
  await page.waitForURL((url) => url.searchParams.get('theme') === theme, { timeout: 20_000 });
  const cookie = (await page.context().cookies()).find((c) => c.name === COOKIE_NAME)?.value;
  if (cookie !== theme) throw new Error(`按了一次「${label}」，cookie ${COOKIE_NAME} 是「${cookie ?? '（沒有）'}」，應為 ${theme}`);
  const has = (await page.locator(THEME_SELECTOR).count()) > 0;
  if (theme === 'reui' && !has) throw new Error(`切到「${UI.reui}」後，頁面沒有 ${THEME_SELECTOR}`);
  if (theme === 'linear' && has) throw new Error(`切回「${UI.linear}」後，頁面還有 ${THEME_SELECTOR}`);
}

/**
 * 逐頁開完之後切回 Linear 尺寸。官方外框的頁（PAGES 的 official）沒有頁首的尺寸切換，清單最後一頁就是官方外框的頁，
 * 所以先開設計變數（有切換導覽的頁；cookie 仍是 reui，帶 ReUI 主題）再按。部署 run 51440125495 在官方外框的頁上找不到連結而逾時。
 * @param {Page} page
 * @returns {Promise<void>}
 */
export async function switchBackToLinear(page) {
  await openSwitchPage(page);
  // 先確認回到設計變數時還是 ReUI 主題，切換才有意義；沒有時代表前面的步驟沒有切成功，不按（#1364）
  if ((await page.locator(THEME_SELECTOR).count()) === 0) throw new Error(`回到設計變數後沒有 ReUI 主題（找不到 ${THEME_SELECTOR}），無法確認切回「${UI.linear}」`);
  await switchTheme(page, 'linear');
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

/** @returns {Expected} */
export function loadExpected() {
  return expectedFromCss(readFileSync(REUI_CSS, 'utf8'));
}

/**
 * 官方外框的頁（PAGES 的 official）的預期值。
 * @returns {Expected}
 */
export function loadOfficialExpected() {
  return expectedFromCss(readFileSync(REUI_CSS, 'utf8'), readFileSync(OFFICIAL_CSS, 'utf8'));
}

const TOLERANCE = 1;
const near = (a, b) => Math.abs(a - b) <= TOLERANCE;
/** 字級取小數的計算值，差 0.1px 內才算相同（不套用高度的 1px 容差）。 */
const sameSize = (a, b) => Math.abs(a - b) < 0.1;

/**
 * 在瀏覽器裡量這一頁（交給 page.evaluate）。回傳可序列化的量測值。
 * 標題：頁首的 h1 優先；官方外框的頁取內容區 page-heading 的 h1（和頁首的 h1 一樣比相等）；頁首是麵包屑時取內容欄的 h1；都沒有就是 null（麵包屑頁沒有可比對的頁面標題）。
 * 頁首：版型的 page-header；官方外框的頁是 data-official 底下的 shell-header。
 * 內文：第一個可見的卡片內容，沒有就用官方表單的第一個可見的欄位標籤（#1354），再沒有用官方資料表的分頁內容（tabs-content，只看官方外框的頁），
 * 再沒有用詳情版型的分區容器（detail-body，只有一個頁籤時不畫頁籤列，#1379），最後才用工作區。按鈕：可見的預設按鈕，不含頁首、密度區塊與 inert 預覽。
 */
export function measureInBrowser() {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const header = document.querySelector('[data-slot="page-header"], [data-official] [data-slot="shell-header"]');
  const headerH1 = header ? Array.from(header.querySelectorAll('h1')).find(visible) : null;
  // 官方外框的頁：頁面標題在內容區的 page-heading（#1222），和頁首的 h1 一樣比相等
  const headingH1 = headerH1 ? null : Array.from(document.querySelectorAll('[data-official] [data-slot="page-heading"] h1')).find((el) => visible(el) && !el.closest('[inert]'));
  const contentH1 = Array.from(document.querySelectorAll('h1')).find((el) => visible(el) && !el.closest('[inert]') && !(header && header.contains(el)));
  const title = headerH1 ?? headingH1 ?? contentH1 ?? null;
  const titleStyle = title ? getComputedStyle(title) : null;
  // 表單頁（登錄物件，#1354）沒有卡片也沒有分頁內容：量欄位標籤（field-label）。使用者在表單頁讀的字是欄位標籤與輸入框，標籤是 text-sm（src/components/reui/official/ui/label.tsx 的 Label，FieldLabel 包住 Label）；
  // 輸入框是 text-base md:text-sm（official/ui/input.tsx），桌面寬度同為 14px，但輸入框的字級隨視窗寬度變，標籤不會，所以量標籤，文字色也量同一個元素。
  // 不能退到工作區容器：它的 16px 是瀏覽器的根字級，不是使用者讀的字（部署後驗收 run 51522092073 因此誤判失敗）。
  const body = Array.from(document.querySelectorAll('[data-slot="card-content"]')).find((el) => visible(el) && !el.closest('[inert]'))
    ?? Array.from(document.querySelectorAll('[data-official] form [data-slot="field-label"]')).find((el) => visible(el) && !el.closest('[inert]'))
    ?? document.querySelector('[data-official] [data-slot="tabs-content"]')
    ?? document.querySelector('[data-official] [data-slot="detail-body"]')
    ?? document.querySelector('[data-scroll-region="workspace"]');
  const bodyStyle = body ? getComputedStyle(body) : null;
  const buttons = Array.from(document.querySelectorAll('.cn-button-size-default, [data-official] :is(a, button)[data-size="default"]'))
    .filter((el) => visible(el) && el.dataset.slot !== 'sidebar-menu-button' && !el.closest('[inert], nextjs-portal, [data-density]') && !(header && header.contains(el)))
    .map((el) => el.offsetHeight);
  return {
    headerHeight: header ? header.offsetHeight : null,
    title: titleStyle ? { inHeader: Boolean(headerH1), inHeading: Boolean(headingH1), size: Number.parseFloat(titleStyle.fontSize), weight: Number(titleStyle.fontWeight) } : null,
    bodySize: bodyStyle ? Number.parseFloat(bodyStyle.fontSize) : null,
    bodyColor: bodyStyle ? bodyStyle.color : null,
    buttons,
  };
}

/** 點擊目標的下限（像素）：簽署人用手機。 */
const TOUCH_MIN = 44;

/**
 * 沒有後台外框的整頁（PAGES 的 standalone）在瀏覽器裡的量測（交給 page.evaluate）。只量這一頁有的東西：
 * 固定的原型標示、有沒有後台的側欄與頁首、橫向捲動、簽署人內容裡每個可以點的元素的高度（核取方塊看包住它的整列標籤）。
 */
export function measureStandaloneInBrowser() {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const main = document.querySelector('[data-slot="prototype-standalone"] main');
  const targets = main
    ? Array.from(main.querySelectorAll('button, a[href], [role="checkbox"], textarea'))
        .filter(visible)
        .map((el) => {
          const box = el.getAttribute('role') === 'checkbox' ? (el.closest('label') ?? el) : el;
          return { name: (box.textContent ?? '').trim().slice(0, 20) || el.tagName.toLowerCase(), height: Math.round(box.getBoundingClientRect().height) };
        })
    : [];
  // 內文：簽署人內容的第一個可見的卡片內容，和其他官方頁量同一種東西（字級與文字色）
  const body = main ? Array.from(main.querySelectorAll('[data-slot="card-content"]')).find(visible) : null;
  const bodyStyle = body ? getComputedStyle(body) : null;
  return {
    bodySize: bodyStyle ? Number.parseFloat(bodyStyle.fontSize) : null,
    bodyColor: bodyStyle ? bodyStyle.color : null,
    banner: document.querySelector('[data-slot="prototype-banner"]') !== null,
    backoffice: document.querySelector('[data-sidebar], [data-slot="shell-header"], [data-slot="page-header"]') !== null,
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    h1: main ? main.querySelectorAll('h1').length : 0,
    targets,
  };
}

/**
 * 沒有後台外框的整頁的量測判定。回傳不符的說明（空陣列代表通過）。純函式。
 * expected 是官方外框的預期值（theme-official.css），內文字級與文字色和其他官方頁同一個標準；沒有頁首，所以不比頁首高與標題。
 */
export function standaloneProblems(m, expected) {
  const out = [];
  if (m.bodySize === null) out.push('量不到內文');
  else if (!sameSize(m.bodySize, expected.bodySize)) out.push(`內文字級 ${m.bodySize}px，應為 ${expected.bodySize}px`);
  if (m.bodyColor !== null && !sameColor(m.bodyColor, expected.color)) out.push(`文字主色 ${m.bodyColor}，應為 ${expected.color}`);
  if (!m.banner) out.push('沒有「原型，假資料」標示');
  if (m.backoffice) out.push('出現後台的側欄或頁首');
  if (m.overflow) out.push('出現橫向捲動');
  if (m.h1 !== 1) out.push(`簽署人內容的 h1 有 ${m.h1} 個，應為 1 個`);
  for (const t of m.targets) if (t.height < TOUCH_MIN) out.push(`「${t.name}」高 ${t.height}px，不足 ${TOUCH_MIN}px`);
  return out;
}

/** 量到的值和預期值比對。回傳不符的說明（空陣列代表通過）。純函式。 */
export function measureProblems(m, expected) {
  const out = [];
  if (m.headerHeight === null) out.push('量不到頁首');
  else if (!near(m.headerHeight, expected.headerHeight)) out.push(`頁首高 ${m.headerHeight}px，應為 ${expected.headerHeight}px`);
  if (m.title) {
    if (m.title.inHeader || m.title.inHeading) {
      if (!sameSize(m.title.size, expected.titleSize)) out.push(`頁面標題字級 ${m.title.size}px，應為 ${expected.titleSize}px`);
    } else if (!(m.title.size >= expected.titleSize)) out.push(`內容欄的 h1 字級 ${m.title.size}px，不得小於頁面標題 ${expected.titleSize}px`);
    if (m.title.weight !== expected.titleWeight) out.push(`標題字重 ${m.title.weight}，應為 ${expected.titleWeight}`);
  }
  if (m.bodySize === null) out.push('量不到內文');
  else if (!sameSize(m.bodySize, expected.bodySize)) out.push(`內文字級 ${m.bodySize}px，應為 ${expected.bodySize}px`);
  // 瀏覽器可能把 oklch() 換算成 lab() 回報（#1330），所以比的是顏色，不是字串：兩邊換算成同一種表示法，差在容許範圍內才相同
  if (m.bodyColor !== null && !sameColor(m.bodyColor, expected.color)) {
    out.push(isKnownColor(m.bodyColor) && isKnownColor(expected.color) ? `文字主色 ${m.bodyColor}，應為 ${expected.color}` : `文字主色 ${m.bodyColor}，應為 ${expected.color}：顏色寫法認不得，無法比對`);
  }
  for (const h of new Set(m.buttons)) if (!near(h, expected.buttonHeight)) out.push(`預設按鈕高 ${h}px，應為 ${expected.buttonHeight}px`);
  return out;
}

/** 寫進步驟摘要那一列的量測值。只有數字與色值，不含帳密與網址參數。 */
export function measureDetail(m) {
  const heights = [...new Set(m.buttons)];
  return [
    `頁首 ${m.headerHeight ?? '無'}px`,
    m.title ? `標題 ${m.title.size}px／${m.title.weight}${m.title.inHeader || m.title.inHeading ? '' : '（內容欄）'}` : '標題 無（麵包屑）',
    `內文 ${m.bodySize ?? '無'}px`,
    heights.length > 0 ? `按鈕 ${heights.join('、')}px（${m.buttons.length} 個）` : '按鈕 無',
    `文字色 ${m.bodyColor ?? '無'}`,
  ].join('；');
}

/**
 * 開一頁（網址不帶 theme，靠 cookie），逐條判定並量測。不通過時丟出所有原因；通過時回傳 { detail }，寫進步驟摘要。
 * @param {Page} page
 * @param {PageSpec} spec
 * @param {{ expected?: Expected }} [options]
 * @returns {Promise<{ detail: string }>}
 */
export async function visitPage(page, spec, { expected } = {}) {
  const response = await page.goto(spec.path);
  const finalPath = new URL(page.url()).pathname;
  const redirected = NOT_SHOWCASE(finalPath);
  let hasHeading = false;
  if (!redirected) hasHeading = await page.locator(spec.standalone ? STANDALONE_HEADING : HEADING_SELECTOR).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  const hasTheme = (await page.locator(THEME_SELECTOR).count()) > 0;
  const bodyText = redirected ? '' : await page.locator('body').innerText();
  const problems = pageProblems({ path: spec.path, status: response?.status(), finalPath, hasTheme, hasHeading, bodyText });
  let measured = null;
  if (!redirected && spec.standalone) {
    if (!expected) throw new Error(`${spec.path} 是沒有後台外框的整頁，必須傳官方外框的預期值（expected）`);
    // 沒有頁首與標題的官方尺寸可比，只量這一頁有的東西（#1537）
    const standalone = await page.evaluate(measureStandaloneInBrowser);
    problems.push(...standaloneProblems(standalone, expected).map((p) => `${spec.path} ${p}`));
  } else if (!redirected && expected) {
    measured = await page.evaluate(measureInBrowser);
    problems.push(...measureProblems(measured, expected).map((p) => `${spec.path} ${p}`));
  }
  // 失敗時也寫出量到的值，不必重跑才知道
  if (problems.length > 0) throw new Error([...problems, ...(measured ? [`量到：${measureDetail(measured)}`] : [])].join('；'));
  return { detail: measured ? measureDetail(measured) : '' };
}
