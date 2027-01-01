import { readFileSync } from 'node:fs';
import { isKnownColor, sameColor } from './demo-acceptance-color.mjs';

export { sameColor };

// 部署後驗收：設計系統展示站（#1132）。展示站只開給平台營運者，所以用示範站的平台營運者 admin@example.com 登入（登入與其他帳號相同：email 驗證碼，
// 見 demo-acceptance.mjs 的 login）。每次展示站更新後都要確認：PAGES 的每一頁都開得起來、不是沒有權限的畫面，官方外觀的頁有主題而且尺寸照官方。
// 只看展示站：只開頁面，不按任何東西；品牌色不儲存。
// 不存截圖、不上傳成品（這個 repo 是公開的，驗收流程不得上傳成品，#1020）。證據改成上線後真的量到的值：官方外框的頁量頁首高、標題字級與字重、
// 內文字級、預設按鈕高與文字主色，和樣式檔的值比對（theme-reui.css 疊上 theme-official.css，見 readThemeTokens），寫進步驟摘要那一列。預期值從那兩個檔讀，不另抄數字。
// 沒有外框的整頁（standalone）只量它有的東西，品牌色設定（legacy）不量。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。page 由呼叫端傳入，所以單元測試能用假的。
// 畫面字串由 demo-acceptance-design-system.test.mjs 對照 src 的原始檔：畫面改字時測試先失敗，同步改 FORBIDDEN_TEXTS。

/** 示範站的平台營運者。 */
export const OPERATOR_EMAIL = 'admin@example.com';

/** 沒有權限的畫面上會出現的字：展示站的提示（src/lib/design-system/view.ts 的 FORBIDDEN_NOTICE）與 API 的 401 訊息（src/proxy.ts）。 */
export const FORBIDDEN_TEXTS = ['只有平台營運者身分能開啟設計系統', '尚未登入或沒有存取權'];

const BASE = '/settings/design-system';
// 型別（#1387）：合併前的量測（e2e/flows/design-system-acceptance-measure.e2e.ts）用 typeof import 取這支腳本的匯出。
// 下面的 JSDoc 寫明 E2E 會用到的匯出的參數與回傳型別，參數改了形狀時型別檢查失敗（沒寫時參數被推斷成 any，型別檢查抓不到）。
/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {{ key: string, label: string, path: string, official?: boolean, standalone?: boolean, legacy?: boolean }} PageSpec */
/** @typedef {{ headerHeight: number, titleSize: number, titleWeight: number, bodySize: number, buttonHeight: number, color: string }} Expected */
/** 要開的頁。official：整頁是 shadcn/ui 官方外框（#1222），尺寸照官方，預期值另外讀 theme-official.css。
 * standalone：沒有後台外框的整頁（簽署人用手機看的頁，#1537），沒有頁首與側欄，不量頁首與標題的尺寸；改量它有的東西（standaloneProblems）。
 * legacy：還沒換成官方外觀的設定頁（品牌色，#1516）。沒有官方主題，只確認開得起來、有頁面名稱、不是沒有權限的畫面。舊後台頁刪完時跟著刪（ADR-0121）。 */
/** @type {readonly PageSpec[]} */
export const PAGES = [
  { key: 'overview', label: '總覽', path: BASE, official: true },
  { key: 'tokens', label: '品牌色設定', path: `${BASE}/tokens`, legacy: true },
  { key: 'compositions-shell', label: '應用組合（外框）', path: `${BASE}/compositions/shell`, official: true },
  { key: 'compositions-list', label: '應用組合（資料列表）', path: `${BASE}/compositions/list`, official: true },
  { key: 'prototypes-cases', label: '原型（案件列表）', path: `${BASE}/prototypes/cases`, official: true },
  { key: 'prototypes-case-detail', label: '原型（案件詳情）', path: `${BASE}/prototypes/cases/case-1`, official: true },
  { key: 'prototypes-case-owner-view', label: '原型（屋主看包租案件）', path: `${BASE}/prototypes/case-owner-view`, official: true },
  { key: 'prototypes-asset-home', label: '原型（資產主頁）', path: `${BASE}/prototypes/asset-home`, official: true },
  { key: 'prototypes-asset-sale', label: '原型（賣掉這棟）', path: `${BASE}/prototypes/asset-sale`, official: true },
  { key: 'prototypes-asset-money', label: '原型（現金帳）', path: `${BASE}/prototypes/asset-money`, official: true },
  { key: 'prototypes-asset-entry', label: '原型（記一筆）', path: `${BASE}/prototypes/asset-entry`, official: true },
  { key: 'prototypes-asset-docs', label: '原型（文件）', path: `${BASE}/prototypes/asset-docs`, official: true },
  { key: 'prototypes-asset-matters', label: '原型（正在辦的事）', path: `${BASE}/prototypes/asset-matters`, official: true },
  { key: 'prototypes-property-new', label: '原型（登錄物件）', path: `${BASE}/prototypes/properties/new`, official: true },
  { key: 'prototypes-case-new', label: '原型（新增案件對話框）', path: `${BASE}/prototypes/cases/new`, official: true },
  { key: 'prototypes-second-admin', label: '原型（只有一位管理員的提醒）', path: `${BASE}/prototypes/second-admin`, official: true },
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
export function pageProblems({ path, status, finalPath, hasTheme, hasHeading, bodyText, legacy = false }) {
  const problems = [];
  if (!(typeof status === 'number' && status < 400)) problems.push(`${path} 回應 ${status ?? '無'}`);
  if (String(finalPath).startsWith('/login')) problems.push(`${path} 被導向登入頁`);
  if (!legacy && !hasTheme) problems.push(`${path} 沒有官方外觀的主題（找不到 ${THEME_SELECTOR}）`);
  if (!hasHeading) problems.push(`${path} 沒有 h1 或麵包屑`);
  const hit = FORBIDDEN_TEXTS.find((text) => String(bodyText).includes(text));
  if (hit) problems.push(`${path} 顯示沒有權限的畫面：「${hit}」`);
  return problems;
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

/** 讀 theme-reui.css 第一個 :root:has([data-theme='reui']) 區塊的代號，疊上 theme-official.css 的值，解開 var() 的參照。回傳 { 代號: 值 }。 */
export function readThemeTokens(css, officialCss) {
  const raw = { ...rawTokens(css, REUI_BLOCK, 'theme-reui.css'), ...rawTokens(officialCss, OFFICIAL_BLOCK, 'theme-official.css') };
  const resolve = (value, depth = 0) => (depth > 5 ? value : value.replace(/var\((--[\w-]+)\)/g, (_m, name) => (raw[name] === undefined ? _m : resolve(raw[name], depth + 1))));
  return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, resolve(v)]));
}

const px = (value, name) => {
  const m = /^([\d.]+)(px|rem)$/.exec(String(value ?? ''));
  if (!m || Number.isNaN(Number(m[1]))) throw new Error(`主題檔的 ${name} 不是 px 或 rem 值：${value}`);
  return Number(m[1]) * (m[2] === 'rem' ? OFFICIAL_ROOT_PX : 1);
};

/** 預期值，全部從主題檔的代號來：頁首高、標題字級與字重、內文字級、預設按鈕高、文字主色。 */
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
 * 開一頁，逐條判定並量測。不通過時丟出所有原因；通過時回傳 { detail }，寫進步驟摘要。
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
  const problems = pageProblems({ path: spec.path, status: response?.status(), finalPath, hasTheme, hasHeading, bodyText, legacy: spec.legacy });
  let measured = null;
  if (!redirected && spec.standalone) {
    if (!expected) throw new Error(`${spec.path} 是沒有後台外框的整頁，必須傳官方外框的預期值（expected）`);
    // 沒有頁首與標題的官方尺寸可比，只量這一頁有的東西（#1537）
    const standalone = await page.evaluate(measureStandaloneInBrowser);
    problems.push(...standaloneProblems(standalone, expected).map((p) => `${spec.path} ${p}`));
  } else if (!redirected && !spec.legacy && expected) {
    measured = await page.evaluate(measureInBrowser);
    problems.push(...measureProblems(measured, expected).map((p) => `${spec.path} ${p}`));
  }
  // 失敗時也寫出量到的值，不必重跑才知道
  if (problems.length > 0) throw new Error([...problems, ...(measured ? [`量到：${measureDetail(measured)}`] : [])].join('；'));
  return { detail: measured ? measureDetail(measured) : '' };
}
