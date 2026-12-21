import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { axeCounts } from '../helpers/usability';

// 設計系統展示站的 ReUI 版（?theme=reui）的渲染後量測與整頁截圖（#1132）。
// 量測的目標值來自 docs/research/ui-size-and-contrast-1132.md 與 src/components/reui/theme-reui.css：
// 可見文字不小於 13px；字重只有 400 與 600；頁首最重要的按鈕 40px，內容區的預設按鈕、輸入框、下拉選單 36px；
// 點擊目標至少 24px；資料列寬鬆 44px、緊密 36px、表頭 40px；資訊頁的區塊在容器內、右欄可分、標題字級有主從；
// 畫面文字與 title 沒有程式檔路徑與檢查代號；每頁 axe 無違規；沒有內容溢出。
// 每個量測函式在最後一個測試有「故意寫錯時會抓到」的自我檢查。
// 字級一律讀 getComputedStyle（不受 transform: scale 影響），總覽縮小顯示的範例用的是未縮放的值；尺寸一律讀 offsetWidth／offsetHeight（版面尺寸，不受縮放影響）。
// 截圖檔名 design-system-reui-*.png，由 CI usability 工作的 design-system-screenshots 產物上傳（.github/workflows/ci-deploy.yml 的 e2e/screenshots/design-system-*.png）。
// 這支測試的檔名符合 CI 的 'e2e/flows/design-system-.*\.e2e\.ts'。開發機不跑（#1006）。
// 一次 CI 要看到全部頁面的結果（#1132）：每頁一個獨立的測試（不用 serial，一頁失敗不影響其他頁）、每頁先截圖再量測、
// 一頁的所有量測合成一份結果一起比對；量測本身丟出例外或截圖失敗也記成違規，測試仍然失敗。自我檢查是另外幾個獨立的測試，每個量測各自驗。
// 頁面標題三級（#1132 D）：頁面標題 20px／600、區塊與群組標題 16px／600、內文 14px／400。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const BASE = '/settings/design-system';
const SHOT = (name: string) => `e2e/screenshots/design-system-reui-${name}.png`;
const THEME = 'theme=reui';

const MIN_TEXT = 13;
const WEIGHTS = ['400', '600'];
const HEADER_BUTTON = 40;
const CONTROL = 36;
const MIN_TARGET = 24;
const HEAD_ROW = 40;
const ROW = { comfortable: 44, compact: 36 } as const;
/** 版面尺寸的容許誤差：表格列的邊線算進列高時差 1px。 */
const TOLERANCE = 1;
/** 畫面上不得出現的字：程式檔路徑、檢查代號、內部流程文字。 */
const INTERNAL_TEXT = /src\/|\bG\d+\b|由自動檢查守住/;

let context: BrowserContext;
let operator: Page;

const operatorContext = (browser: Browser): Promise<BrowserContext> => newUserContext(browser, { deviceScaleFactor: 2 });

// ---- 量測函式：各自回傳違規說明，沒有違規回傳空陣列 ----

/** 可見文字小於 13px。用 computed 值，總覽縮小顯示的範例也照未縮放的值判斷。 */
function textSizeProblems(page: Page): Promise<string[]> {
  return page.evaluate((min) => {
    const out = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const sample = (node.textContent ?? '').trim();
      const el = node.parentElement;
      if (!sample || !el || el.closest('script, style, noscript, nextjs-portal')) continue;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (rect.width <= 1 || rect.height <= 1 || style.visibility === 'hidden') continue;
      if (parseFloat(style.fontSize) < min) out.add(`${style.fontSize}：「${sample.slice(0, 16)}」（${el.tagName.toLowerCase()}${el.getAttribute('data-slot') ? `[${el.getAttribute('data-slot')}]` : ''}）`);
    }
    return [...out].slice(0, 30);
  }, MIN_TEXT);
}

/** 可見文字的字重不是 400 或 600。 */
function fontWeightProblems(page: Page): Promise<string[]> {
  return page.evaluate((allowed) => {
    const out = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const sample = (node.textContent ?? '').trim();
      const el = node.parentElement;
      if (!sample || !el || el.closest('script, style, noscript, nextjs-portal')) continue;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (rect.width <= 1 || rect.height <= 1 || style.visibility === 'hidden') continue;
      if (!allowed.includes(style.fontWeight)) out.add(`字重 ${style.fontWeight}：「${sample.slice(0, 16)}」（${el.tagName.toLowerCase()}${el.getAttribute('data-slot') ? `[${el.getAttribute('data-slot')}]` : ''}）`);
    }
    return [...out].slice(0, 30);
  }, WEIGHTS);
}

/** 控制項尺寸：頁首主要按鈕 40px、頁首列容得下它、內容區預設按鈕與輸入框與下拉選單 36px、點擊目標至少 24px。縮放預覽（inert）與密度區塊（另有列高的量測）不量。 */
function controlProblems(page: Page): Promise<string[]> {
  return page.evaluate(
    ([headerButton, control, minTarget, tolerance]) => {
      const out: string[] = [];
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const name = (el: Element) => `「${(el.textContent ?? '').trim().slice(0, 16) || el.getAttribute('aria-label') || el.tagName.toLowerCase()}」`;
      const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
      const header = document.querySelector<HTMLElement>('[data-slot="page-header"]');
      if (!header) return ['找不到頁首'];
      const mainButtons = Array.from(header.querySelectorAll<HTMLElement>('.cn-button-variant-default')).filter(visible);
      for (const el of mainButtons) {
        if (!near(el.offsetHeight, headerButton)) out.push(`頁首主要按鈕高 ${el.offsetHeight}px，應為 ${headerButton}px：${name(el)}`);
        if (header.offsetHeight < el.offsetHeight + 16) out.push(`頁首列高 ${header.offsetHeight}px，容不下 ${el.offsetHeight}px 的按鈕加上下各 8px 留白`);
      }
      const live = (el: Element) => !el.closest('[inert], nextjs-portal');
      const inDensity = (el: Element) => Boolean(el.closest('[data-density]'));
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.cn-button-size-default')).filter((b) => visible(b) && live(b) && !header.contains(b) && !inDensity(b))) {
        if (!near(el.offsetHeight, control)) out.push(`預設按鈕高 ${el.offsetHeight}px，應為 ${control}px：${name(el)}`);
      }
      const fields = 'input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=range]):not([type=file]), [data-slot="native-select"], [data-slot="select-trigger"][data-size="default"]';
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(fields)).filter((f) => visible(f) && live(f) && !f.closest('[data-slot="input-group"]'))) {
        if (!near(el.offsetHeight, control)) out.push(`${el.getAttribute('data-slot') ?? 'input'} 高 ${el.offsetHeight}px，應為 ${control}px：${el.getAttribute('aria-label') ?? el.getAttribute('name') ?? ''}`);
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="input-group"]')).filter((f) => visible(f) && live(f))) {
        if (!near(el.offsetHeight, control)) out.push(`輸入群組高 ${el.offsetHeight}px，應為 ${control}px`);
      }
      const targets = 'button, [role="button"], a[href], select, [role="tab"], [role="combobox"], input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=range]):not([type=file])';
      // WCAG 2.5.8 的例外「同頁有等效控制項」，只對一組明確的對應成立：側欄邊緣的拖拉細條 SidebarRail
      // （data-slot="sidebar-rail"，tabindex -1，16x900）與頂部列的收合按鈕（data-slot="sidebar-trigger"），兩者都呼叫 toggleSidebar。
      // 細條小於 24px、tabindex 是 -1，而且同頁有可見、至少 minTarget 見方、tabindex 不是 -1 的收合按鈕時才跳過。其他小目標一律不跳過。
      const hasEquivalent = (el: HTMLElement) =>
        el.getAttribute('data-slot') === 'sidebar-rail' &&
        el.getAttribute('tabindex') === '-1' &&
        Array.from(document.querySelectorAll<HTMLElement>('[data-slot="sidebar-trigger"]')).some(
          (trigger) => visible(trigger) && live(trigger) && trigger.getAttribute('tabindex') !== '-1' && trigger.offsetWidth >= minTarget - 0.5 && trigger.offsetHeight >= minTarget - 0.5,
        );
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(targets)).filter((t) => visible(t) && live(t))) {
        // 段落裡的行內連結是 WCAG 2.5.8 的例外
        if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li, td, [data-slot="card-description"]')) continue;
        if ((el.offsetWidth < minTarget - 0.5 || el.offsetHeight < minTarget - 0.5) && hasEquivalent(el)) continue;
        if (el.offsetWidth < minTarget - 0.5 || el.offsetHeight < minTarget - 0.5) out.push(`點擊目標 ${el.offsetWidth}x${el.offsetHeight}px，至少 ${minTarget}px：${name(el)}`);
      }
      return Array.from(new Set(out)).slice(0, 30);
    },
    [HEADER_BUTTON, CONTROL, MIN_TARGET, TOLERANCE] as const,
  );
}

/** 表格的表頭 40px、資料列依密度（寬鬆 44px、緊密 36px）。density 是目前的密度；只量沒有被縮放預覽包住的表格。 */
function tableRowProblems(page: Page, density: 'comfortable' | 'compact'): Promise<string[]> {
  return page.evaluate(
    ([head, rows, tolerance, mode]) => {
      const out: string[] = [];
      const want = rows[mode as 'comfortable' | 'compact'];
      const tables = Array.from(document.querySelectorAll<HTMLElement>('[data-density] table')).filter((t) => t.getBoundingClientRect().width > 1);
      if (tables.length === 0) return ['找不到密度示範的表格'];
      for (const table of tables) {
        for (const row of Array.from(table.querySelectorAll<HTMLElement>('thead tr'))) {
          if (Math.abs(row.getBoundingClientRect().height - head) > tolerance) out.push(`表頭高 ${row.getBoundingClientRect().height}px，應為 ${head}px`);
        }
        for (const row of Array.from(table.querySelectorAll<HTMLElement>('tbody tr'))) {
          if (Math.abs(row.getBoundingClientRect().height - want) > tolerance) out.push(`${mode === 'compact' ? '緊密' : '寬鬆'}資料列高 ${row.getBoundingClientRect().height}px，應為 ${want}px：「${(row.textContent ?? '').trim().slice(0, 12)}」`);
        }
      }
      return out;
    },
    [HEAD_ROW, ROW, TOLERANCE, density] as const,
  );
}

/** 清單的列（寬鬆）44px。 */
function listRowProblems(page: Page): Promise<string[]> {
  return page.evaluate(
    ([want, tolerance]) => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-template="list"] [data-slot="item"]')).filter((r) => r.getBoundingClientRect().width > 1);
      if (rows.length === 0) return ['找不到清單的列'];
      return rows.flatMap((row) => (Math.abs(row.getBoundingClientRect().height - want) > tolerance ? [`清單的列高 ${row.getBoundingClientRect().height}px，應為 ${want}px：「${(row.textContent ?? '').trim().slice(0, 12)}」`] : []));
    },
    [ROW.comfortable, TOLERANCE] as const,
  );
}

/** 資訊頁：每個區塊在有邊框或底色與頁面底不同的容器內；右欄與內容區可分；頁首標題字級大於區塊標題，區塊標題大於內文。 */
function infoLayoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const root = document.querySelector<HTMLElement>('[data-template="info"]');
    if (!root) return ['找不到資訊頁'];
    const transparent = (color: string) => color === 'transparent' || /rgba\(.*,\s*0\)$/.test(color);
    const pageBg = getComputedStyle(root).backgroundColor;
    const sections = Array.from(root.querySelectorAll<HTMLElement>('section[aria-labelledby]')).filter((s) => s.getBoundingClientRect().width > 1);
    if (sections.length === 0) out.push('找不到區塊');
    for (const section of sections) {
      const container = (section.closest('[data-slot="card"]') ?? section) as HTMLElement;
      const style = getComputedStyle(container);
      const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none');
      const hasRing = style.boxShadow !== 'none';
      const differentBg = !transparent(style.backgroundColor) && style.backgroundColor !== pageBg;
      if (!hasBorder && !hasRing && !differentBg) out.push(`區塊「${section.getAttribute('aria-labelledby')}」不在有邊框或底色的容器內`);
    }
    const aside = root.querySelector<HTMLElement>('[data-slot="page-aside"][data-placement="inline"]');
    const region = root.querySelector<HTMLElement>('[data-scroll-region="workspace"]');
    if (aside && aside.getBoundingClientRect().width > 1 && region) {
      const a = getComputedStyle(aside);
      const separated = parseFloat(a.borderLeftWidth) > 0 || a.backgroundColor !== getComputedStyle(region).backgroundColor;
      if (!separated) out.push('右欄與內容區沒有邊界，底色也相同');
    }
    const h1 = Array.from(root.querySelectorAll<HTMLElement>('h1')).find((h) => h.getBoundingClientRect().width > 1);
    const h2 = sections[0]?.querySelector<HTMLElement>('h2');
    const body = root.querySelector<HTMLElement>('[data-slot="card-content"]');
    if (!h1) out.push('找不到頁首標題（h1）');
    if (h1 && h2 && body) {
      const [t, s, b] = [h1, h2, body].map((el) => parseFloat(getComputedStyle(el).fontSize));
      if (!(t > s)) out.push(`頁首標題 ${t}px 不大於區塊標題 ${s}px`);
      if (!(s > b)) out.push(`區塊標題 ${s}px 不大於內文 ${b}px`);
    }
    return out;
  });
}

/** 畫面文字與所有 title 沒有程式檔路徑、檢查代號。 */
function internalTextProblems(page: Page): Promise<string[]> {
  return page.evaluate((source) => {
    const pattern = new RegExp(source);
    const out: string[] = [];
    for (const line of document.body.innerText.split('\n')) if (pattern.test(line)) out.push(`畫面文字：${line.slice(0, 60)}`);
    for (const el of Array.from(document.querySelectorAll('[title]'))) {
      const title = el.getAttribute('title') ?? '';
      if (pattern.test(title)) out.push(`title：${title.slice(0, 60)}`);
    }
    return out;
  }, INTERNAL_TEXT.source);
}

/** 內容溢出：頁面橫向捲動，或被裁掉的文字（排除有省略號的與縮放預覽）。 */
function overflowProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) out.push(`頁面橫向溢出 ${doc.scrollWidth}px > ${doc.clientWidth}px`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1 || el.closest('[data-slot="specimen"], nextjs-portal, [data-slot="table-container"]')) continue;
      const style = getComputedStyle(el);
      if (!['hidden', 'clip'].includes(style.overflowX)) continue;
      if (style.textOverflow === 'ellipsis' || style.display === 'inline') continue;
      if (el.scrollWidth > el.clientWidth + 1 && (el.textContent ?? '').trim()) out.push(`文字被裁掉 ${el.scrollWidth}px > ${el.clientWidth}px：「${(el.textContent ?? '').trim().slice(0, 16)}」`);
    }
    return Array.from(new Set(out)).slice(0, 20);
  });
}

/**
 * 標題三級（#1132 D）：可見的頁面標題（h1）字級大於所有區塊標題（h2）、字重不低於它們；所有 h2 同字級同字重，並大於內文。
 * 有些頁的 h1 是 sr-only（頁首用麵包屑），看不見，這種頁只比 h2 與內文。縮放預覽（inert）與元件範例裡的標題不算。
 */
function headingProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const counted = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert], [data-slot="specimen"], nextjs-portal');
    };
    const read = (el: Element) => {
      const style = getComputedStyle(el);
      return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight), text: (el.textContent ?? '').trim().slice(0, 12) };
    };
    const h1s = Array.from(document.querySelectorAll('h1')).filter(counted).map(read);
    const h2s = Array.from(document.querySelectorAll('h2')).filter(counted).map(read);
    const region = document.querySelector('[data-scroll-region="workspace"]');
    const bodyEl = Array.from(document.querySelectorAll('[data-slot="card-content"]')).find(counted) ?? region;
    const body = bodyEl ? parseFloat(getComputedStyle(bodyEl).fontSize) : NaN;
    if (h2s.length > 0) {
      const kinds = new Set(h2s.map((h) => `${h.size}px／${h.weight}`));
      if (kinds.size > 1) out.push(`區塊標題的字級或字重不一致：${[...kinds].join('、')}（${h2s.slice(0, 6).map((h) => `「${h.text}」${h.size}px／${h.weight}`).join('、')}）`);
      for (const h of h2s) if (!(h.size > body)) out.push(`區塊標題「${h.text}」${h.size}px 不大於內文 ${body}px`);
    }
    const maxSize = Math.max(0, ...h2s.map((h) => h.size));
    const maxWeight = Math.max(0, ...h2s.map((h) => h.weight));
    for (const h of h1s) {
      if (h2s.length > 0 && !(h.size > maxSize)) out.push(`頁面標題「${h.text}」${h.size}px 不大於區塊標題 ${maxSize}px`);
      if (h2s.length > 0 && h.weight < maxWeight) out.push(`頁面標題「${h.text}」字重 ${h.weight} 低於區塊標題 ${maxWeight}`);
      if (!(h.size > body)) out.push(`頁面標題「${h.text}」${h.size}px 不大於內文 ${body}px`);
    }
    return out;
  });
}

/** 頁首右端到卡片右緣的距離，與左端的側欄開關到卡片左緣的距離一致（差 1px 內）。 */
function headerEdgeProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const header = document.querySelector<HTMLElement>('[data-slot="page-header"]');
    const trigger = document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    const right = header?.lastElementChild as HTMLElement | null | undefined;
    if (!header || !trigger || !right) return ['找不到頁首、側欄開關或頁首右端'];
    const h = header.getBoundingClientRect();
    const left = trigger.getBoundingClientRect().left - h.left;
    const edge = h.right - right.getBoundingClientRect().right;
    return Math.abs(left - edge) > tolerance ? [`頁首右端離卡片右緣 ${edge}px，左端的側欄開關離左緣 ${left}px`] : [];
  }, TOLERANCE);
}

/** 整頁截圖：外殼只有工作區會捲動，所以先把視窗拉到內容那麼高再拍，拍完還原。 */
async function fullPageShot(page: Page, path: string): Promise<void> {
  const original = page.viewportSize();
  const total = await page.evaluate(() => {
    const scrollers = Array.from(document.querySelectorAll<HTMLElement>('*')).filter((el) => el.scrollHeight > el.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY));
    const extra = scrollers.reduce((max, el) => Math.max(max, el.scrollHeight - el.clientHeight), 0);
    return Math.max(document.documentElement.scrollHeight, window.innerHeight + extra);
  });
  if (original) await page.setViewportSize({ width: original.width, height: Math.min(total, 16000) });
  await page.screenshot({ path, fullPage: true });
  if (original) await page.setViewportSize(original);
}

/** 每一頁共有的量測。 */
async function commonProblems(page: Page): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {
    文字小於13px: await textSizeProblems(page),
    字重不是400或600: await fontWeightProblems(page),
    標題三級: await headingProblems(page),
    頁首右端的間距: await headerEdgeProblems(page),
    控制項尺寸: await controlProblems(page),
    內部文字: await internalTextProblems(page),
    溢出: await overflowProblems(page),
    axe: await axeCounts(page),
  };
  return Object.fromEntries(Object.entries(result).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : Object.keys(value as object).length > 0)));
}

type Found = Record<string, unknown>;

/** 跑一個量測並把結果記進 found：有違規記違規，量測自己丟出例外也記（不讓例外蓋掉其他頁面與其他量測）。 */
async function gather(found: Found, key: string, run: () => Promise<unknown>): Promise<void> {
  try {
    const value = await run();
    const empty = Array.isArray(value) ? value.length === 0 : value && typeof value === 'object' ? Object.keys(value).length === 0 : !value;
    if (!empty) found[key] = value;
  } catch (error) {
    found[key] = `量測自己出錯：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`;
  }
}

/** 開頁。等不到預期的內容也不中止：記成違規，後面仍然截圖與量測。 */
async function open(page: Page, route: string, ready: () => Promise<unknown>, found: Found = {}): Promise<void> {
  await page.goto(route);
  await gather(found, '頁面沒有載入到預期的內容', async () => {
    await ready();
    return [];
  });
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
}

/** 一頁的流程：先截圖，再跑共同量測與這一頁的量測，最後一次比對。截圖失敗也記成違規。 */
async function checkPage(page: Page, route: string, ready: () => Promise<unknown>, shot: string, extra?: (found: Found) => Promise<void>): Promise<Found> {
  const found: Found = {};
  await open(page, route, ready, found);
  await gather(found, '截圖失敗', async () => {
    await fullPageShot(page, SHOT(shot));
    return [];
  });
  await gather(found, '共同量測', () => commonProblems(page));
  if (extra) await gather(found, '這一頁的量測', async () => (await extra(found), []));
  return found;
}

// 每個測試自己開一頁，登入狀態在共用的 context：一個測試失敗或逾時，不影響其他測試的頁面
test.beforeAll(async ({ browser }) => {
  context = await operatorContext(browser);
  const login = await context.newPage();
  await signIn(login, OPERATOR_EMAIL);
  await login.close();
});

test.beforeEach(async () => {
  operator = await context.newPage();
});

test.afterEach(async () => {
  await operator?.close();
});

test.afterAll(async () => {
  await context?.close();
});

test('總覽（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '四層架構' }).waitFor(), 'overview');
  expect(found).toEqual({});
});

test('代號（ReUI 版）：寬鬆、緊密、確認視窗的量測與截圖', async () => {
  const found = await checkPage(
    operator,
    `${BASE}/tokens?${THEME}`,
    () => operator.getByRole('heading', { level: 2, name: '層次' }).waitFor(),
    'tokens-comfortable',
    async (f) => {
      await gather(f, '寬鬆的列高', () => tableRowProblems(operator, 'comfortable'));
    },
  );
  await gather(found, '緊密', async () => {
    await operator.getByRole('radio', { name: '緊密' }).click();
    await expect(operator.locator('[data-density="compact"]')).toHaveCount(1);
    const inner: Found = {};
    await gather(inner, '截圖失敗', async () => (await fullPageShot(operator, SHOT('tokens-compact')), []));
    await gather(inner, '緊密的列高', () => tableRowProblems(operator, 'compact'));
    await gather(inner, '文字小於13px', () => textSizeProblems(operator));
    await gather(inner, '字重不是400或600', () => fontWeightProblems(operator));
    await operator.getByRole('radio', { name: '寬鬆' }).click();
    return inner;
  });
  await gather(found, '確認視窗', async () => {
    await operator.getByRole('button', { name: '看危險操作的確認視窗' }).click();
    await expect(operator.getByRole('alertdialog')).toBeVisible();
    const inner: Found = {};
    await gather(inner, '截圖失敗', async () => (await operator.screenshot({ path: SHOT('confirm-dialog') }), []));
    await gather(inner, '文字小於13px', () => textSizeProblems(operator));
    await gather(inner, '字重不是400或600', () => fontWeightProblems(operator));
    await gather(inner, '內部文字', () => internalTextProblems(operator));
    await operator.keyboard.press('Escape');
    return inner;
  });
  expect(found).toEqual({});
});

for (const [id, name] of [
  ['button', '按鈕'],
  ['input', '輸入框'],
] as const) {
  test(`元件頁（${name}，ReUI 版）：量測與截圖`, async () => {
    const found = await checkPage(operator, `${BASE}/components/${id}?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '說明' }).waitFor(), `component-${id}`);
    expect(found).toEqual({});
  });
}

test('單欄示範（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}/templates/single?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '組織資料' }).waitFor(), 'single');
  expect(found).toEqual({});
});

test('列表示範（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}/templates/list?${THEME}`, () => operator.locator('[data-template="list"] [data-slot="item"]').first().waitFor(), 'list', async (f) => {
    await gather(f, '清單的列高', () => listRowProblems(operator));
  });
  expect(found).toEqual({});
});

test('資訊頁示範（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-template="info"] section[aria-labelledby]').first().waitFor(), 'info', async (f) => {
    await gather(f, '資訊頁的版面', () => infoLayoutProblems(operator));
  });
  expect(found).toEqual({});
});

test('引導式建立示範（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}/templates/info?mode=guided&${THEME}`, () => operator.locator('[data-template="info"] [data-mode="guided"]').first().waitFor(), 'guided', async (f) => {
    await gather(f, '資訊頁的版面', () => infoLayoutProblems(operator));
  });
  expect(found).toEqual({});
});

// ---- 自我檢查：故意寫錯時，每個量測都抓得到。獨立的測試，用 expect.soft：一項沒抓到不擋住其他項，測試仍然失敗 ----

const openTokens = (): Promise<void> => open(operator, `${BASE}/tokens?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '層次' }).waitFor());
const openOverview = (): Promise<void> => open(operator, `${BASE}?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '四層架構' }).waitFor());
const setStyle = (selector: string, css: string, index = 0) =>
  operator.evaluate(([sel, text, i]) => (document.querySelectorAll<HTMLElement>(sel as string)[i as number].style.cssText += text as string), [selector, css, index] as const);
const clearStyle = (selector: string, index = 0) => operator.evaluate(([sel, i]) => document.querySelectorAll<HTMLElement>(sel as string)[i as number].removeAttribute('style'), [selector, index] as const);

test.describe('自我檢查', () => {
  test('文字大小、字重', async () => {
    await openTokens();
    expect.soft(await textSizeProblems(operator), '正常的頁面不該有違規').toEqual([]);
    expect.soft(await fontWeightProblems(operator), '正常的頁面不該有違規').toEqual([]);
    await setStyle('[data-slot="card-title"] h2', 'font-size:12px');
    expect.soft((await textSizeProblems(operator)).length, '文字小於 13px 沒被抓到').toBeGreaterThan(0);
    await clearStyle('[data-slot="card-title"] h2');
    await setStyle('[data-slot="card-title"] h2', 'font-weight:500');
    expect.soft((await fontWeightProblems(operator)).length, '字重 500 沒被抓到').toBeGreaterThan(0);
  });

  test('控制項尺寸與點擊目標', async () => {
    await openTokens();
    // 預設按鈕：第一個在內容區、不在密度區塊與縮放預覽裡的
    const marked = await operator.evaluate(() => {
      const header = document.querySelector('[data-slot="page-header"]');
      const el = Array.from(document.querySelectorAll<HTMLElement>('.cn-button-size-default')).find((b) => b.getBoundingClientRect().width > 1 && !b.closest('[inert], [data-density], nextjs-portal') && !header?.contains(b));
      el?.setAttribute('data-selfcheck', 'button');
      return Boolean(el);
    });
    expect.soft(marked, '代號頁找不到可以量測的預設按鈕（自我檢查的前提）').toBe(true);
    await setStyle('[data-selfcheck="button"]', 'height:30px');
    expect.soft((await controlProblems(operator)).some((p) => p.includes('預設按鈕')), '預設按鈕高度不對沒被抓到').toBe(true);
    await clearStyle('[data-selfcheck="button"]');

    const addTarget = (attrs: Record<string, string>) =>
      operator.evaluate((a) => {
        const el = document.createElement('button');
        el.id = 'tiny-target';
        el.textContent = a.label ?? 'x';
        for (const [k, v] of Object.entries(a)) if (k !== 'label') el.setAttribute(k, v);
        el.setAttribute('style', 'width:16px;height:16px;padding:0;font-size:13px;overflow:hidden');
        document.querySelector('[data-slot="single-section"]')!.append(el);
      }, attrs);
    const removeTarget = () => operator.evaluate(() => document.getElementById('tiny-target')?.remove());
    const tiny = async () => (await controlProblems(operator)).some((p) => p.includes('點擊目標 16x16'));

    await addTarget({ label: 'x' });
    expect.soft(await tiny(), '小於 24px 的點擊目標沒被抓到').toBe(true);
    await removeTarget();

    // 例外「同頁有等效控制項」：只有 data-slot="sidebar-rail" 且 tabindex -1，同頁有可見、至少 24x24 的 sidebar-trigger 才跳過
    const trigger = operator.locator('[data-slot="sidebar-trigger"]').first();
    await addTarget({ 'data-slot': 'sidebar-rail', tabindex: '-1', 'aria-label': '細條', label: '' });
    expect.soft(await tiny(), '細條有等效的收合按鈕，應該跳過').toBe(false);
    await removeTarget();
    await addTarget({ tabindex: '-1', 'aria-label': '其他小按鈕', label: '' });
    expect.soft(await tiny(), '其他 tabindex -1 的小按鈕沒被抓到').toBe(true);
    await removeTarget();
    await addTarget({ tabindex: '0', 'data-slot': 'sidebar-rail', 'aria-label': '細條', label: '' });
    expect.soft(await tiny(), 'tabindex 不是 -1 的細條不該跳過').toBe(true);
    await removeTarget();
    // 沒有收合按鈕（藏起來）：細條沒有等效控制項
    await addTarget({ 'data-slot': 'sidebar-rail', tabindex: '-1', 'aria-label': '細條', label: '' });
    await trigger.evaluate((el) => el.setAttribute('style', 'display:none'));
    expect.soft(await tiny(), '沒有收合按鈕時，細條沒被抓到').toBe(true);
    await removeTarget();
    // 收合按鈕縮到 16px：它自己與細條都沒達標
    await addTarget({ 'data-slot': 'sidebar-rail', tabindex: '-1', 'aria-label': '細條', label: '' });
    await trigger.evaluate((el) => el.setAttribute('style', 'width:16px;height:16px;min-width:0;padding:0'));
    expect.soft((await controlProblems(operator)).filter((p) => p.includes('點擊目標 16x16')).length, '收合按鈕小於 24px 時，兩個都該被抓到').toBeGreaterThanOrEqual(2);
    await removeTarget();
  });

  test('表格列高、內部文字、溢出、axe', async () => {
    await openTokens();
    expect.soft(await tableRowProblems(operator, 'comfortable'), '正常的寬鬆列高不該有違規').toEqual([]);
    await setStyle('[data-density] tbody td', 'height:70px');
    expect.soft((await tableRowProblems(operator, 'comfortable')).length, '資料列高度不對沒被抓到').toBeGreaterThan(0);
    await clearStyle('[data-density] tbody td');
    await operator.getByRole('radio', { name: '緊密' }).click();
    expect.soft((await tableRowProblems(operator, 'comfortable')).length, '緊密的列高被當成寬鬆沒被抓到').toBeGreaterThan(0);
    await operator.getByRole('radio', { name: '寬鬆' }).click();

    await operator.evaluate(() => {
      const p = document.createElement('p');
      p.id = 'leak';
      p.textContent = '見 src/lib/x.ts';
      p.title = '檢查 G12';
      document.querySelector('[data-slot="single-section"]')!.append(p);
    });
    expect.soft((await internalTextProblems(operator)).length, '程式檔路徑與檢查代號沒被抓到').toBeGreaterThanOrEqual(2);
    await operator.evaluate(() => document.getElementById('leak')?.remove());

    await operator.evaluate(() => {
      const div = document.createElement('div');
      div.id = 'wide';
      div.setAttribute('style', 'width:3000px;height:4px');
      document.body.append(div);
    });
    expect.soft((await overflowProblems(operator)).length, '橫向溢出沒被抓到').toBeGreaterThan(0);
    await operator.evaluate(() => document.getElementById('wide')?.remove());

    await operator.evaluate(() => {
      const img = document.createElement('img');
      img.id = 'noalt';
      img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
      document.querySelector('[data-slot="single-section"]')!.append(img);
    });
    expect.soft(Object.keys(await axeCounts(operator)).length, 'axe 違規沒被抓到').toBeGreaterThan(0);
  });

  test('標題三級：頁面標題大於區塊標題、區塊標題同級並大於內文', async () => {
    await openOverview();
    expect.soft(await headingProblems(operator), '正常的總覽頁不該有違規').toEqual([]);
    const found = async (needle: string) => (await headingProblems(operator)).some((p) => p.includes(needle));

    await setStyle('h2', 'font-size:18px', 1);
    expect.soft(await found('不一致'), '一個區塊標題字級不同沒被抓到').toBe(true);
    await clearStyle('h2', 1);
    await setStyle('h2', 'font-weight:400', 1);
    expect.soft(await found('不一致'), '一個區塊標題字重不同沒被抓到').toBe(true);
    await clearStyle('h2', 1);
    await setStyle('h1[data-slot="page-name"]', 'font-size:16px');
    expect.soft(await found('頁面標題'), '頁面標題不大於區塊標題沒被抓到').toBe(true);
    await clearStyle('h1[data-slot="page-name"]');
    await setStyle('h1[data-slot="page-name"]', 'font-weight:400');
    expect.soft(await found('字重'), '頁面標題字重低於區塊標題沒被抓到').toBe(true);
    await clearStyle('h1[data-slot="page-name"]');
    await operator.evaluate(() => document.querySelectorAll<HTMLElement>('h2').forEach((h) => (h.style.fontSize = '14px')));
    expect.soft(await found('不大於內文'), '區塊標題不大於內文沒被抓到').toBe(true);
  });

  test('頁首右端的間距', async () => {
    await openTokens();
    expect.soft(await headerEdgeProblems(operator), '正常的頁首不該有違規').toEqual([]);
    await setStyle('[data-slot="page-header"]', 'padding-right:40px');
    expect.soft((await headerEdgeProblems(operator)).length, '頁首右端間距與左端不一致沒被抓到').toBeGreaterThan(0);
  });

  test('清單的列高', async () => {
    await open(operator, `${BASE}/templates/list?${THEME}`, () => operator.locator('[data-template="list"] [data-slot="item"]').first().waitFor());
    expect.soft(await listRowProblems(operator), '正常的清單列高不該有違規').toEqual([]);
    await setStyle('[data-template="list"] [data-slot="item"]', 'min-height:90px');
    expect.soft((await listRowProblems(operator)).length, '清單的列高不對沒被抓到').toBeGreaterThan(0);
  });

  test('資訊頁：容器、右欄、標題字級', async () => {
    const reopen = () => open(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-template="info"] section[aria-labelledby]').first().waitFor());
    await reopen();
    expect.soft(await infoLayoutProblems(operator), '正常的資訊頁不該有違規').toEqual([]);
    await operator.evaluate(() => {
      for (const card of Array.from(document.querySelectorAll<HTMLElement>('[data-template="info"] [data-slot="card"]'))) card.setAttribute('style', 'background:transparent;box-shadow:none;border:0');
    });
    expect.soft((await infoLayoutProblems(operator)).some((p) => p.includes('容器')), '區塊不在容器內沒被抓到').toBe(true);
    await reopen();
    await setStyle('[data-template="info"] h1:not(.sr-only)', 'font-size:14px');
    expect.soft((await infoLayoutProblems(operator)).some((p) => p.includes('頁首標題')), '頁首標題字級不夠大沒被抓到').toBe(true);
    await reopen();
    await operator.evaluate(() => {
      const aside = document.querySelector<HTMLElement>('[data-slot="page-aside"][data-placement="inline"]');
      const region = document.querySelector<HTMLElement>('[data-template="info"] [data-scroll-region="workspace"]');
      if (aside && region) aside.setAttribute('style', `border:0;background-color:${getComputedStyle(region).backgroundColor}`);
    });
    expect.soft((await infoLayoutProblems(operator)).some((p) => p.includes('右欄')), '右欄分不出來沒被抓到').toBe(true);
  });
});
