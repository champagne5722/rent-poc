// 兩頁樣本的畫面檢查：能用程式量的原則，一分鐘內跑完。
// 用法（在專案根目錄，先打包）：
//   node prototype/owner-first-version/原始碼/check.mjs            四套配色、四個畫面、兩種視窗，全部量一遍
//   node prototype/owner-first-version/原始碼/check.mjs --breaks   故意做壞 15 種，每一種都要被對應的那一項擋下
//   node prototype/owner-first-version/原始碼/check.mjs --table    另外印出每套配色的對比數字（Markdown）
// 環境變數：CHROMIUM=瀏覽器執行檔；HTML=要量的網頁檔；SCHEMES=bw,indigo 只量這幾套。
// 有任何一項不過，結束碼是 1。黑白（現行主題）有兩項已知不過，只列出、不擋，原因寫在 KNOWN。
//
// 判定盡量沿用 repo 已有的規則，不另外發明：
// - 主要按鈕至多一顆：同 walk.mjs 的 check 與 e2e/flows/design-system-reui.e2e.ts 的 primaryProblems（data-variant="default"）。
// - 文字對比：axe 的 color-contrast（docs/agents/usability.md：對比以 axe 為準）；另外自己算一次，為了交出數字。
// - 橫向捲動：同 walk.mjs 的 check 與 overflowProblems。
// - 頁籤 2 到 6 個字：backoffice-ui 的 K19；個數用任務單的上限 5。
// - 點擊目標 24px：docs/agents/usability.md（後台用 WCAG 2.5.8）。
// repo 沒有、這裡補的：字級種類、第一屏有沒有下一步、每列露出的按鈕、主色與狀態色用在哪、操作元件的邊界、模糊後最搶眼的是哪一塊。
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');
const { AxeBuilder } = require('@axe-core/playwright');
const here = dirname(fileURLToPath(import.meta.url));
const FILE = pathToFileURL(process.env.HTML ?? resolve(here, '../兩頁樣本.html')).href;
const ARGS = process.argv.slice(2);
const SCHEMES = (process.env.SCHEMES ?? 'bw,indigo,teal,plum').split(',');
const NAMES = { bw: '黑白（現行）', indigo: '靛藍', teal: '青藍', plum: '葡萄紫' };
/** 量哪幾個畫面：起點、網址、這一頁的主體在哪一塊。 */
const PAGES = [
  { name: '主頁（代管中）', start: 'managed', hash: '/properties/house', body: '單位' },
  { name: '主頁（等過戶）', start: 'waiting', hash: '/properties/house', body: '單位' },
  { name: '賣掉這棟（還沒簽約）', start: 'sale', hash: '/properties/house/sale', body: '走到哪一步' },
  { name: '賣掉這棟（等過戶）', start: 'waiting', hash: '/properties/house/sale', body: '走到哪一步' },
  // 極端的兩種：沒有待辦；10 件待辦加上 36 個字的名字（待辦不收起來，所以這時單位表在第一屏以下，不量它）
  { name: '主頁（沒有待辦）', start: 'none', hash: '/properties/house', body: '單位' },
  { name: '主頁（10 件待辦、名字很長）', start: 'many', hash: '/properties/house', body: null },
];
const SIZES = [
  [1440, 900],
  [1280, 800],
];
/** 現行主題的值本來就不過的項目：照實列出，不擋。換不換由使用者選（ADR-0119 決議 5）。 */
const KNOWN = {
  bw: {
    邊界: '現行主題白底按鈕的框是 --border，對白底 1.2:1 左右。可用性文件的已知缺口（docs/agents/usability.md 的 C1），三套配色用 --control-border 補到 3:1 以上',
  },
};

/* ---------- 在頁面裡量 ---------- */
/** 這一段整個丟進瀏覽器執行。回傳每一項的問題清單，與對比的數字。 */
function measure({ body, fold }) {
  const out = {};
  const add = (key, text) => (out[key] ??= []).push(text);
  const root = document.querySelector('[data-calm]');
  const shell = document.querySelector('[data-official]') ?? document.body;
  const bar = document.querySelector('aside[aria-label="原型"]');
  const bottom = innerHeight - (bar ? bar.getBoundingClientRect().height : 0);
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[hidden], [aria-hidden="true"], .sr-only');
  };
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    return seen(el) && r.top >= 0 && r.bottom <= bottom + 1 && r.left >= 0 && r.right <= innerWidth + 1;
  };
  const t = (el) => (el.innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  const product = (el) => !el.closest('aside[aria-label="原型"]');

  /* 顏色：用畫布把任何寫法（oklch、color-mix、半透明）換成實際看到的 RGB */
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const paint = (layers) => {
    canvas.clearRect(0, 0, 1, 1);
    for (const c of ['#fff', ...layers]) {
      canvas.fillStyle = c;
      canvas.fillRect(0, 0, 1, 1);
    }
    return Array.from(canvas.getImageData(0, 0, 1, 1).data).slice(0, 3);
  };
  const lum = ([r, g, b]) => {
    const f = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  /** 這個元素後面實際的底色：從最外層往內，一層一層疊。 */
  const bgLayers = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor);
    return layers.filter((c) => c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent');
  };
  const bgOf = (el) => paint(bgLayers(el));
  const token = (name) => paint([getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#fff']);
  const TOKENS = Object.fromEntries(['--foreground', '--muted-foreground', '--aux-foreground', '--primary', '--primary-text', '--primary-foreground', '--control-border', '--border', '--muted', '--sidebar'].map((k) => [k, token(k)]));
  const same = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) <= 3;

  /* 1 主要按鈕：整個畫面至多一顆 */
  const primaries = [...shell.querySelectorAll(':is(a, button)[data-slot="button"][data-variant="default"]')].filter((el) => seen(el) && product(el));
  if (primaries.length > 1) add('主要按鈕', `有 ${primaries.length} 顆：${primaries.map(t).join('、')}`);

  /* 2 文字對比：內文與次要文字 4.5，大字（24px 以上，或 18.66px 以上且加粗）3。停用的不算（WCAG 1.4.3 的例外） */
  const pairs = new Map();
  const texts = [];
  const walker = document.createTreeWalker(shell, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    const sample = n.textContent.trim();
    if (!sample || !el || !seen(el) || !product(el) || el.closest(':disabled, [aria-disabled="true"], [data-disabled]')) continue;
    const st = getComputedStyle(el);
    const bg = bgOf(el);
    const fg = paint([...bgLayers(el), st.color]);
    const size = parseFloat(st.fontSize);
    const big = size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700);
    const r = ratio(fg, bg);
    const key = `${hex(fg)} 在 ${hex(bg)}`;
    const was = pairs.get(key);
    if (!was || r < was.ratio) pairs.set(key, { fg: hex(fg), bg: hex(bg), ratio: Math.round(r * 100) / 100, sample: sample.slice(0, 14), size, big });
    if (r < (big ? 3 : 4.5)) add('對比', `${r.toFixed(2)}:1，至少 ${big ? 3 : 4.5}：「${sample.slice(0, 14)}」（${hex(fg)} 在 ${hex(bg)}，${size}px）`);
    texts.push({ el, size, weight: st.fontWeight, fg, sample });
  }

  /* 3 操作元件的邊界：有框或有底色的按鈕、輸入框，框或底對旁邊的底色至少 3:1；頁籤選到的那一條、只有圖示的按鈕也是 */
  const edges = [];
  for (const el of shell.querySelectorAll('[data-slot="button"], [data-slot="input"], [data-slot="select-trigger"], [data-slot="textarea"]')) {
    if (!seen(el) || !product(el) || el.matches(':disabled, [aria-disabled="true"]')) continue;
    const st = getComputedStyle(el);
    const variant = el.dataset.variant ?? el.dataset.slot;
    const outside = bgOf(el.parentElement);
    const fill = paint(bgLayers(el));
    const border = parseFloat(st.borderTopWidth) > 0 && st.borderTopColor !== 'rgba(0, 0, 0, 0)' ? paint([...bgLayers(el.parentElement), st.borderTopColor]) : null;
    const text = t(el);
    if (['link', 'ghost'].includes(variant)) {
      // 沒有框也沒有底的：有字的靠字認（上面已經量過 4.5），而且文字連結要有底線；只有圖示的，圖示對底色至少 3:1
      if (variant === 'link' && !st.textDecorationLine.includes('underline')) add('邊界', `文字連結沒有底線，只靠顏色認不出能按：「${text}」`);
      if (!text) {
        const r = ratio(paint([...bgLayers(el), st.color]), fill);
        edges.push({ kind: '只有圖示的按鈕（⋯）', ratio: r });
        if (r < 3) add('邊界', `只有圖示的按鈕，圖示對底色 ${r.toFixed(2)}:1，至少 3`);
      }
      continue;
    }
    const r = Math.max(border ? ratio(border, outside) : 0, ratio(fill, outside));
    edges.push({ kind: { default: '主要按鈕（底色）', outline: '白底按鈕（框）', secondary: '淡底按鈕' }[variant] ?? variant, ratio: r });
    if (r < 3) add('邊界', `${r.toFixed(2)}:1，至少 3：${variant}「${text || el.getAttribute('aria-label') || ''}」`);
  }
  for (const el of shell.querySelectorAll('[data-slot="tabs-trigger"][data-state="active"]')) {
    if (!seen(el)) continue;
    const r = ratio(paint([...bgLayers(el), getComputedStyle(el, '::after').backgroundColor]), bgOf(el));
    edges.push({ kind: '選到的頁籤（底線）', ratio: r });
    if (r < 3) add('邊界', `選到的頁籤底線 ${r.toFixed(2)}:1，至少 3`);
  }

  if (root) {
    const inside = texts.filter((x) => root.contains(x.el));
    /* 4 字級種類：這一頁至多 4 種（DESIGN.md 現行就是 4 種；Ant Design 準則 3 到 5 種）；字重只有 400、500、600 */
    const sizes = [...new Set(inside.map((x) => x.size))].sort((a, b) => b - a);
    if (sizes.length > 4) add('字級', `有 ${sizes.length} 種：${sizes.join('、')}px，至多 4 種`);
    const weights = [...new Set(inside.map((x) => x.weight))].filter((w) => !['400', '500', '600'].includes(w));
    if (weights.length) add('字級', `字重 ${weights.join('、')} 不在 400、500、600`);
    out.sizes = sizes;

    /* 5 最大的字在待辦：有放大的那一塊時，全頁最大的字要在它裡面；頁面標題不得比它大 */
    const hero = [...root.querySelectorAll('[data-hero]')].find(seen);
    const top = inside.filter((x) => x.size === sizes[0]);
    if (hero && top.some((x) => !hero.contains(x.el))) add('最大的字', `最大的字（${sizes[0]}px）不在待辦那一塊：「${top.find((x) => !hero.contains(x.el)).sample.slice(0, 14)}」`);
    if (!hero && primaries.length) add('最大的字', '有主要按鈕，卻沒有放大的那一塊');

    /* 6 第一屏：不捲動看得到這是什麼（h1）、現在怎樣（這一頁的主體）、下一步（主要按鈕，或寫明沒有待辦） */
    if (fold) {
      const h1 = root.querySelector('h1');
      if (!h1 || !inView(h1)) add('第一屏', '看不到頁面標題');
      const todo = root.querySelector('[data-part="待辦"], [data-part="簽約之後的待辦"], [data-part="現在"], [data-part="要處理的事"], [data-part="要辦的事"]');
      if (!todo) add('第一屏', '找不到待辦那一塊');
      else if (!inView(todo.querySelector('h2') ?? todo)) add('第一屏', '看不到待辦的標題');
      const next = primaries[0];
      if (next && !inView(next)) add('第一屏', `下一步的按鈕「${t(next)}」不在第一屏`);
      if (!next && !/沒有待辦|都辦完了|沒有要處理的事|沒有要辦的事/.test(t(root))) add('第一屏', '沒有主要按鈕，也沒有寫沒有待辦');
      const main = body && root.querySelector(`[data-part="${body}"]`);
      if (body && !main) add('第一屏', `找不到「${body}」那一塊`);
      else if (main && main.getBoundingClientRect().top > bottom - 40) add('第一屏', `「${body}」不在第一屏`);
    }

    /* 7 每一列：最常用的一個動作露出來，至多露出兩個；有「⋯」的列不能只有「⋯」；有框或有底色的按鈕只准在放大的那一塊 */
    const rows = [...root.querySelectorAll('[role="listitem"], [data-slot="sheet"] tbody tr, [data-slot="timeline"] li')].filter(seen);
    let boxed = 0;
    for (const r of rows) {
      const acts = [...r.querySelectorAll('a, button')].filter((b) => seen(b) && !b.hasAttribute('data-row-menu'));
      const menu = r.querySelector('[data-row-menu]');
      const framed = acts.filter((b) => ['default', 'outline', 'secondary', 'destructive'].includes(b.dataset.variant));
      const name = t(r).slice(0, 16);
      if (acts.length > 2 && !r.hasAttribute('data-hero')) add('每列的按鈕', `「${name}」露出 ${acts.length} 個動作，至多 2 個，其餘收進「⋯」`);
      // 選單一律寫出「其他」兩個字。整列只有選單的，只准是規則要求收起來的那幾種（例：等過戶時的「出租」），畫面用 data-alone 標出來
      if (menu && !t(menu)) add('每列的按鈕', `「${name}」的選單沒有寫字`);
      if (menu && !acts.length && !menu.dataset.alone) add('每列的按鈕', `「${name}」只有「其他」，最常用的那一個沒有露出來`);
      if (framed.length && !r.hasAttribute('data-hero')) boxed += framed.length;
    }
    if (boxed) add('每列的按鈕', `有 ${boxed} 顆有框或有底色的按鈕掛在一般的列上，只有放大的那一塊可以有`);

    /* 8 頁籤：2 到 5 個，每個 2 到 6 個字（數字不算） */
    for (const list of root.querySelectorAll('[role="tablist"]')) {
      const tabs = [...list.querySelectorAll('[role="tab"]')].map((x) => t(x).replace(/\s*\d+$/, ''));
      if (tabs.length > 5 || tabs.length < 2) add('頁籤', `有 ${tabs.length} 個：${tabs.join('、')}，要 2 到 5 個`);
      for (const x of tabs) if (x.length < 2 || x.length > 6) add('頁籤', `「${x}」${x.length} 個字，要 2 到 6 個字`);
    }

    /* 9 間距：這一頁最上層的區塊之間只用 8、16、24 三級 */
    const blocks = [...root.children].filter(seen);
    for (let i = 1; i < blocks.length; i++) {
      const gap = Math.round(blocks[i].getBoundingClientRect().top - blocks[i - 1].getBoundingClientRect().bottom);
      if (![8, 16, 24].includes(gap)) add('間距', `第 ${i} 與第 ${i + 1} 個區塊之間 ${gap}px，只用 8、16、24`);
    }

    /* 10 提示框至多一個；卡片不放在卡片裡 */
    const alerts = [...root.querySelectorAll('[data-slot="alert"]')].filter(seen);
    if (alerts.length > 1) add('提示框', `同時有 ${alerts.length} 個提示框，至多 1 個`);
    if (root.querySelector('[data-slot="card"] [data-slot="card"]')) add('提示框', '卡片裡還有卡片');
  }

  /* 11 橫向捲動 */
  for (const el of [document.documentElement, ...document.querySelectorAll('[data-scroll-region], [data-slot="table-container"], [data-slot="dialog-content"]')]) if (el.scrollWidth > el.clientWidth + 1) add('橫向捲動', `${el.dataset?.slot ?? el.tagName.toLowerCase()} 寬 ${el.scrollWidth}px，超過 ${el.clientWidth}px`);

  /* 12 點擊目標：按鈕與連結至少 24px（句子裡的連結照 WCAG 2.5.8 不算，這裡的文字連結本身就有 24px 高） */
  for (const el of shell.querySelectorAll('a, button, [role="tab"]')) {
    // 側欄邊上那一條細長的收合鈕是官方外框的，不是這兩頁的，外框另有自己的量測（e2e/helpers/official-parts.ts）
    if (!seen(el) || !product(el) || el.matches('[data-slot="sidebar-rail"]')) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 23.5 || r.width < 23.5) add('點擊目標', `${Math.round(r.width)}x${Math.round(r.height)}，至少 24px：「${t(el) || el.getAttribute('aria-label')}」`);
  }

  /* 13 主色只給主要動作與目前位置。黑白時主色就是黑色，和內文分不開，不量 */
  const scheme = document.documentElement.dataset.scheme;
  if (scheme && scheme !== 'bw') {
    const ALLOW = '[data-slot="button"][data-variant="default"], [data-slot="tabs-trigger"][data-state="active"], [data-slot="sidebar-menu-button"][data-active="true"], [aria-current], [data-state="checked"], [aria-pressed="true"]';
    const isPrimary = (c) => same(c, TOKENS['--primary']) || same(c, TOKENS['--primary-text']);
    for (const el of shell.querySelectorAll('*')) {
      if (!seen(el) || !product(el) || el.closest(ALLOW)) continue;
      const st = getComputedStyle(el);
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      const uses = [own && paint([st.color]), st.backgroundColor !== 'rgba(0, 0, 0, 0)' && paint([st.backgroundColor]), parseFloat(st.borderTopWidth) > 0 && paint([st.borderTopColor]), el.tagName === 'svg' && paint([st.color])].filter(Boolean);
      if (uses.some(isPrimary)) add('主色', `主色用在主要動作與目前位置以外：${el.tagName.toLowerCase()}「${t(el).slice(0, 14)}」`);
    }
  }

  /* 14 紅橙綠只給狀態，而且一定有字 */
  const hue = ([r, g, b]) => {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max - min < 40) return null;
    const h = max === r ? ((g - b) / (max - min)) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
    return (h * 60 + 360) % 360;
  };
  const status = (c) => {
    const h = hue(c);
    return h === null ? null : h < 50 || h > 345 ? (h > 15 && h < 50 ? '橙' : '紅') : h > 90 && h < 165 ? '綠' : null;
  };
  for (const el of shell.querySelectorAll('[data-tone], [data-variant="destructive"]')) if (seen(el) && product(el) && !t(el)) add('狀態色', `有狀態的顏色，沒有字：${el.dataset.tone ?? 'destructive'}`);
  for (const x of texts) if (status(x.fg) && !x.el.closest('[data-tone], [data-variant="destructive"], [aria-invalid="true"], [role="alert"]')) add('狀態色', `${status(x.fg)}色的字不在狀態標籤或提示裡：「${x.sample.slice(0, 14)}」`);

  out.pairs = [...pairs.values()];
  out.edges = edges.map((e) => ({ ...e, ratio: Math.round(e.ratio * 100) / 100 }));
  out.tokens = Object.fromEntries(Object.entries(TOKENS).map(([k, v]) => [k, hex(v)]));
  const heroEl = root && [...root.querySelectorAll('[data-hero]')].find(seen);
  const box = (el) => el && (({ x, y, width, height }) => ({ x, y, width, height }))(el.getBoundingClientRect());
  out.hero = box(heroEl);
  out.area = box(root);
  return out;
}

/** 模糊 8px 之後最搶眼的是哪一塊：把內容區切成小格，離底色最遠（最黑或顏色最重）的那一格要落在待辦那一塊。只是代替人眼的粗略算法。 */
async function loudest(page, m) {
  if (!m.hero || !m.area) return null;
  const clip = { x: Math.floor(m.area.x), y: Math.floor(m.area.y), width: Math.floor(Math.min(m.area.width, page.viewportSize().width - m.area.x)), height: Math.floor(Math.min(m.area.height, page.viewportSize().height - m.area.y - 40)) };
  const { data, info } = await sharp(await page.screenshot({ clip })).blur(8).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [W, H, C] = [info.width, info.height, info.channels];
  const cell = 24;
  let best = { v: -1, x: 0, y: 0 };
  for (let y = 0; y + cell <= H; y += cell / 2)
    for (let x = 0; x + cell <= W; x += cell / 2) {
      let v = 0;
      for (let j = 0; j < cell; j += 3) for (let i = 0; i < cell; i += 3) { const p = ((y + j) * W + x + i) * C; v += 255 * 3 - data[p] - data[p + 1] - data[p + 2] + 2 * (Math.max(data[p], data[p + 1], data[p + 2]) - Math.min(data[p], data[p + 1], data[p + 2])); }
      if (v > best.v) best = { v, x: x + clip.x + cell / 2, y: y + clip.y + cell / 2 };
    }
  const inHero = best.x >= m.hero.x && best.x <= m.hero.x + m.hero.width && best.y >= m.hero.y && best.y <= m.hero.y + m.hero.height;
  return inHero ? null : `模糊後最搶眼的一格在 (${Math.round(best.x)}, ${Math.round(best.y)})，不在待辦那一塊（${Math.round(m.hero.x)}, ${Math.round(m.hero.y)} 起，${Math.round(m.hero.width)}x${Math.round(m.hero.height)}）`;
}

/* ---------- 跑 ---------- */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
async function openPage(scheme, start, hash, [width, height]) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
  const page = await context.newPage();
  await page.addInitScript(([s, c]) => { window.__START__ = s; window.__SCHEME__ = c; }, [start, scheme]);
  await page.goto(`${FILE}#${hash}`);
  await page.locator('[data-calm]').first().waitFor({ timeout: 5000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready);
  // 按鈕的顏色有 0.15 秒的漸變，等它走完再量
  await page.waitForTimeout(300);
  return page;
}
/** 量一個畫面：1440 量全部，1280 再量第一屏與橫向捲動。mutate：故意做壞時，量以前先動手腳。 */
async function checkPage(scheme, p, mutate) {
  const found = {};
  const merge = (m, tag) => { for (const [k, v] of Object.entries(m)) if (Array.isArray(v) && typeof v[0] === 'string') (found[k] ??= []).push(...v.map((x) => `${tag}${x}`)); };
  const page = await openPage(scheme, p.start, p.hash, SIZES[0]);
  if (mutate) {
    await page.evaluate(mutate);
    await page.waitForTimeout(300);
  }
  const m = await page.evaluate(measure, { body: p.body, fold: true });
  merge(m, '');
  const far = await loudest(page, m);
  if (far) (found['第一眼'] ??= []).push(far);
  // 主要按鈕滑鼠停在上面時，字和底色也要 4.5:1（同 e2e/flows/design-system-reui.e2e.ts 的 hoverContrastProblems；axe 只量沒有停留的樣子）
  const main = page.locator('[data-calm] :is(a, button)[data-slot="button"][data-variant="default"]:visible').first();
  if (await main.count()) {
    await main.hover();
    await page.waitForTimeout(250);
    const r = await main.evaluate((el) => {
      const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const seen = (...layers) => {
        for (const x of ['#fff', ...layers]) { c.fillStyle = x; c.fillRect(0, 0, 1, 1); }
        const [r, g, b] = Array.from(c.getImageData(0, 0, 1, 1).data).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const st = getComputedStyle(el);
      const [a, b] = [seen(st.backgroundColor), seen(st.backgroundColor, st.color)].sort((x, y) => y - x);
      return (a + 0.05) / (b + 0.05);
    });
    if (r < 4.5) (found['對比'] ??= []).push(`主要按鈕滑鼠停在上面時 ${r.toFixed(2)}:1，至少 4.5`);
    m.hover = Math.round(r * 100) / 100;
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
  }
  const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  for (const v of violations) for (const n of v.nodes) (found['對比'] ??= []).push(`axe：${n.target} ${n.any?.[0]?.message ?? ''}`.slice(0, 160));
  await page.setViewportSize({ width: SIZES[1][0], height: SIZES[1][1] });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const small = await page.evaluate(measure, { body: p.body, fold: true });
  for (const k of ['第一屏', '橫向捲動']) if (small[k]) (found[k] ??= []).push(...small[k].map((x) => `1280x800：${x}`));
  await page.context().close();
  return { found, m };
}

const started = Date.now();
let failed = 0;
if (ARGS.includes('--breaks')) {
  /** 故意做壞：[名稱, 應該被哪一項擋下, 在頁面裡動的手腳]。每一種都只壞一個地方。 */
  const BREAKS = [
    ['多一顆主要按鈕', '主要按鈕', () => { const b = document.querySelector('[data-calm] [data-slot="button"][data-variant="default"]'); document.querySelector('[data-slot="page-actions"]').append(b.cloneNode(true)); }],
    ['次要文字調淡', '對比', () => document.documentElement.style.setProperty('--muted-foreground', '#9a9aa3')],
    ['多兩種字級', '字級', () => { const p = document.querySelectorAll('[data-part="要知道"] li'); p[0].style.fontSize = '13px'; document.querySelector('[data-part="單位"] h2').style.fontSize = '18px'; }],
    ['頁面標題比待辦大', '最大的字', () => (document.querySelector('[data-calm] h1').style.fontSize = '32px')],
    ['待辦掉到第一屏以下', '第一屏', () => (document.querySelector('[data-part="待辦"]').style.marginTop = '900px')],
    ['每一列都掛有框的按鈕', '每列的按鈕', () => document.querySelectorAll('[data-slot="sheet"] [data-row-act]').forEach((b) => { b.dataset.variant = 'outline'; b.style.border = '1px solid'; })],
    ['每一列只剩「其他」', '每列的按鈕', () => document.querySelectorAll('[data-slot="sheet"] tr').forEach((r) => r.querySelector('[data-row-menu]') && r.querySelectorAll('[data-row-act]').forEach((b) => b.remove()))],
    ['表格比畫面寬', '橫向捲動', () => (document.querySelector('[data-slot="sheet"] table').style.minWidth = '2000px')],
    ['主色拿去標一般的字', '主色', () => (document.querySelector('[data-part="要知道"] li').style.color = 'var(--primary)')],
    ['狀態只有顏色沒有字', '狀態色', () => { const d = document.createElement('span'); d.dataset.tone = 'error'; d.style.cssText = 'display:inline-block;width:8px;height:8px;border-radius:4px;background:#c02631'; document.querySelector('[data-calm] h1').after(d); }],
    ['頁籤變成 6 個', '頁籤', () => { const tab = document.querySelector('[role="tab"]'); tab.parentElement.append(tab.cloneNode(true)); }],
    ['按鈕的框調淡', '邊界', () => document.documentElement.style.setProperty('--control-border', '#e3e3e8')],
    ['區塊的間距不在三級裡', '間距', () => (document.querySelector('[data-part="要知道"]').style.marginTop = '13px')],
    ['主要按鈕滑過時變淺', '對比', () => { const st = document.createElement('style'); st.textContent = '[data-slot="button"][data-variant="default"]:hover{background-color:color-mix(in srgb,var(--primary),#fff 35%)!important}'; document.head.append(st); }],
    ['把最黑的一塊放到頁面最下面', '第一眼', () => { const d = document.createElement('div'); d.style.cssText = 'height:80px;background:#111;margin-top:24px'; document.querySelector('[data-part="單位"]').after(d); }],
  ];
  const base = await checkPage('indigo', PAGES[0]);
  const clean = !Object.keys(base.found).length;
  console.log(`沒有做壞時：${clean ? '全部通過' : `有問題 ${JSON.stringify(base.found)}`}`);
  if (!clean) failed++;
  for (const [name, key, mutate] of BREAKS) {
    const { found } = await checkPage('indigo', PAGES[0], mutate);
    const caught = found[key]?.length;
    if (!caught) failed++;
    console.log(`${caught ? '擋下' : '沒擋到'}｜${name} → ${key}${caught ? `：${found[key][0]}` : `（實際回報：${Object.keys(found).join('、') || '沒有'}）`}`);
  }
  console.log(`\n故意做壞 ${BREAKS.length} 種，${failed ? `有 ${failed} 項不對（沒擋到，或沒做壞時就有問題）` : '每一種都擋下'}。${((Date.now() - started) / 1000).toFixed(1)} 秒`);
} else {
  const table = {};
  const results = await Promise.all(SCHEMES.map(async (scheme) => {
    const lines = [];
    for (const p of PAGES) {
      const { found, m } = await checkPage(scheme, p);
      table[scheme] ??= { tokens: m.tokens, pairs: [], edges: [], sizes: m.sizes };
      if (m.hover) table[scheme].hover = Math.min(table[scheme].hover ?? 99, m.hover);
      table[scheme].pairs.push(...m.pairs);
      table[scheme].edges.push(...m.edges);
      for (const [key, list] of Object.entries(found)) {
        const known = KNOWN[scheme]?.[key];
        lines.push({ known: !!known, text: `${known ? '已知' : '不過'}｜${NAMES[scheme]}｜${p.name}｜${key}：${[...new Set(list)].slice(0, 4).join('；')}${list.length > 4 ? `……共 ${list.length} 處` : ''}${known ? `\n      （${known}）` : ''}` });
      }
    }
    return { scheme, lines };
  }));
  for (const { scheme, lines } of results) {
    const bad = lines.filter((x) => !x.known);
    failed += bad.length;
    console.log(`${NAMES[scheme]}：${PAGES.length} 個畫面 x ${SIZES.length} 種視窗，${bad.length ? `${bad.length} 項不過` : '全部通過'}${lines.length - bad.length ? `，另有 ${lines.length - bad.length} 項已知不過` : ''}`);
    for (const x of lines) console.log(`  ${x.text}`);
  }
  if (ARGS.includes('--table')) {
    const role = (tokens, c) => ({ [tokens['--foreground']]: '主要內容', [tokens['--muted-foreground']]: '次要', [tokens['--aux-foreground']]: '輔助', [tokens['--primary-text']]: '主色當文字', [tokens['--primary-foreground']]: '主要按鈕上的字' })[c] ?? '';
    for (const scheme of SCHEMES) {
      const x = table[scheme];
      console.log(`\n### ${NAMES[scheme]}\n\n字級 ${x.sizes.join('、')}px。主色 ${x.tokens['--primary']}，主要內容 ${x.tokens['--foreground']}，次要 ${x.tokens['--muted-foreground']}，輔助 ${x.tokens['--aux-foreground']}，操作元件的邊界 ${x.tokens['--control-border']}，分隔線 ${x.tokens['--border']}。\n\n| 字的顏色 | 底色 | 對比 | 門檻 | 是什麼 | 例子 |\n| -- | -- | -- | -- | -- | -- |`);
      const best = new Map();
      for (const p of x.pairs) { const k = `${p.fg}${p.bg}`; if (!best.has(k) || p.ratio < best.get(k).ratio) best.set(k, p); }
      for (const p of [...best.values()].sort((a, b) => a.ratio - b.ratio)) console.log(`| ${p.fg} | ${p.bg} | ${p.ratio.toFixed(2)}:1 | ${p.big ? 3 : 4.5} | ${role(x.tokens, p.fg)} | ${p.sample} |`);
      console.log('\n| 操作元件 | 邊界或底色對旁邊的底色，最低 | 門檻 |\n| -- | -- | -- |');
      const low = new Map();
      for (const e of x.edges) if (!low.has(e.kind) || e.ratio < low.get(e.kind)) low.set(e.kind, e.ratio);
      for (const [k, v] of low) console.log(`| ${k} | ${v.toFixed(2)}:1 | 3 |`);
      if (x.hover) console.log(`\n主要按鈕滑鼠停在上面時，字對底色最低 ${x.hover.toFixed(2)}:1（門檻 4.5）。`);
    }
  }
  console.log(`\n${failed ? `有 ${failed} 項不過` : '沒有不過的項目'}。${((Date.now() - started) / 1000).toFixed(1)} 秒`);
}
await browser.close();
process.exit(failed ? 1 : 0);
