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

test.describe.configure({ mode: 'serial' });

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
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(targets)).filter((t) => visible(t) && live(t))) {
        // 段落裡的行內連結是 WCAG 2.5.8 的例外
        if (el.tagName === 'A' && getComputedStyle(el).display === 'inline' && el.closest('p, li, td, [data-slot="card-description"]')) continue;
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
    控制項尺寸: await controlProblems(page),
    內部文字: await internalTextProblems(page),
    溢出: await overflowProblems(page),
    axe: await axeCounts(page),
  };
  return Object.fromEntries(Object.entries(result).filter(([, value]) => (Array.isArray(value) ? value.length > 0 : Object.keys(value as object).length > 0)));
}

async function open(page: Page, route: string, ready: () => Promise<unknown>): Promise<void> {
  await page.goto(route);
  await ready();
  await page.evaluate(() => document.fonts.ready);
}

test.beforeAll(async ({ browser }) => {
  context = await operatorContext(browser);
  operator = await context.newPage();
  await signIn(operator, OPERATOR_EMAIL);
});

test.afterAll(async () => {
  await context?.close();
});

test('總覽（ReUI 版）：量測與截圖', async () => {
  await open(operator, `${BASE}?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '四層架構' }).waitFor());
  expect(await commonProblems(operator)).toEqual({});
  await fullPageShot(operator, SHOT('overview'));
});

test('代號（ReUI 版）：寬鬆、緊密、確認視窗的量測與截圖', async () => {
  await open(operator, `${BASE}/tokens?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '層次' }).waitFor());
  expect(await commonProblems(operator)).toEqual({});
  expect(await tableRowProblems(operator, 'comfortable')).toEqual([]);
  await fullPageShot(operator, SHOT('tokens-comfortable'));

  await operator.getByRole('radio', { name: '緊密' }).click();
  await expect(operator.locator('[data-density="compact"]')).toHaveCount(1);
  expect(await tableRowProblems(operator, 'compact')).toEqual([]);
  expect(await textSizeProblems(operator)).toEqual([]);
  expect(await fontWeightProblems(operator)).toEqual([]);
  await fullPageShot(operator, SHOT('tokens-compact'));

  await operator.getByRole('radio', { name: '寬鬆' }).click();
  await operator.getByRole('button', { name: '看危險操作的確認視窗' }).click();
  await expect(operator.getByRole('alertdialog')).toBeVisible();
  expect(await textSizeProblems(operator)).toEqual([]);
  expect(await fontWeightProblems(operator)).toEqual([]);
  expect(await internalTextProblems(operator)).toEqual([]);
  await operator.screenshot({ path: SHOT('confirm-dialog') });
  await operator.keyboard.press('Escape');
});

for (const [id, name] of [
  ['button', '按鈕'],
  ['input', '輸入框'],
] as const) {
  test(`元件頁（${name}，ReUI 版）：量測與截圖`, async () => {
    await open(operator, `${BASE}/components/${id}?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '說明' }).waitFor());
    expect(await commonProblems(operator)).toEqual({});
    await fullPageShot(operator, SHOT(`component-${id}`));
  });
}

test('單欄示範（ReUI 版）：量測與截圖', async () => {
  await open(operator, `${BASE}/templates/single?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '組織資料' }).waitFor());
  expect(await commonProblems(operator)).toEqual({});
  await fullPageShot(operator, SHOT('single'));
});

test('列表示範（ReUI 版）：量測與截圖', async () => {
  await open(operator, `${BASE}/templates/list?${THEME}`, () => operator.locator('[data-template="list"] [data-slot="item"]').first().waitFor());
  expect(await commonProblems(operator)).toEqual({});
  expect(await listRowProblems(operator)).toEqual([]);
  await fullPageShot(operator, SHOT('list'));
});

test('資訊頁示範（ReUI 版）：量測與截圖', async () => {
  await open(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-template="info"] section[aria-labelledby]').first().waitFor());
  expect(await commonProblems(operator)).toEqual({});
  expect(await infoLayoutProblems(operator)).toEqual([]);
  await fullPageShot(operator, SHOT('info'));
});

test('引導式建立示範（ReUI 版）：量測與截圖', async () => {
  await open(operator, `${BASE}/templates/info?mode=guided&${THEME}`, () => operator.locator('[data-template="info"] [data-mode="guided"]').first().waitFor());
  expect(await commonProblems(operator)).toEqual({});
  expect(await infoLayoutProblems(operator)).toEqual([]);
  await fullPageShot(operator, SHOT('guided'));
});

test('自我檢查：故意寫錯時，每個量測都抓得到', async () => {
  // 代號頁：文字、字重、控制項、表格列、內部文字、溢出、axe
  await open(operator, `${BASE}/tokens?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '層次' }).waitFor());
  expect(await textSizeProblems(operator)).toEqual([]);

  await operator.evaluate(() => ((document.querySelector('[data-slot="card-title"] h2') as HTMLElement).style.fontSize = '12px'));
  expect((await textSizeProblems(operator)).length, '文字小於 13px 沒被抓到').toBeGreaterThan(0);
  await operator.evaluate(() => ((document.querySelector('[data-slot="card-title"] h2') as HTMLElement).style.fontSize = ''));

  await operator.evaluate(() => ((document.querySelector('[data-slot="card-title"] h2') as HTMLElement).style.fontWeight = '500'));
  expect((await fontWeightProblems(operator)).length, '字重 500 沒被抓到').toBeGreaterThan(0);
  await operator.evaluate(() => ((document.querySelector('[data-slot="card-title"] h2') as HTMLElement).style.fontWeight = ''));

  const button = operator.locator('.cn-button-size-default:not([data-slot="page-header"] *)').first();
  await button.evaluate((el) => ((el as HTMLElement).style.height = '30px'));
  expect((await controlProblems(operator)).some((p) => p.includes('預設按鈕')), '預設按鈕高度不對沒被抓到').toBe(true);
  await button.evaluate((el) => ((el as HTMLElement).style.height = ''));

  await operator.evaluate(() => {
    const el = document.createElement('button');
    el.id = 'tiny-target';
    el.textContent = 'x';
    el.setAttribute('style', 'width:16px;height:16px;padding:0');
    document.querySelector('[data-slot="single-section"]')!.append(el);
  });
  expect((await controlProblems(operator)).some((p) => p.includes('點擊目標')), '小於 24px 的點擊目標沒被抓到').toBe(true);
  await operator.evaluate(() => document.getElementById('tiny-target')?.remove());

  await operator.evaluate(() => ((document.querySelector('[data-density] tbody td') as HTMLElement).style.height = '70px'));
  expect((await tableRowProblems(operator, 'comfortable')).length, '資料列高度不對沒被抓到').toBeGreaterThan(0);
  await operator.evaluate(() => ((document.querySelector('[data-density] tbody td') as HTMLElement).style.height = ''));
  await operator.getByRole('radio', { name: '緊密' }).click();
  expect((await tableRowProblems(operator, 'comfortable')).length, '緊密的列高被當成寬鬆沒被抓到').toBeGreaterThan(0);
  await operator.getByRole('radio', { name: '寬鬆' }).click();

  await operator.evaluate(() => {
    const p = document.createElement('p');
    p.id = 'leak';
    p.textContent = '見 src/lib/x.ts';
    p.title = '檢查 G12';
    document.querySelector('[data-slot="single-section"]')!.append(p);
  });
  expect((await internalTextProblems(operator)).length, '程式檔路徑與檢查代號沒被抓到').toBeGreaterThanOrEqual(2);
  await operator.evaluate(() => document.getElementById('leak')?.remove());

  await operator.evaluate(() => {
    const div = document.createElement('div');
    div.id = 'wide';
    div.setAttribute('style', 'width:3000px;height:4px');
    document.body.append(div);
  });
  expect((await overflowProblems(operator)).length, '橫向溢出沒被抓到').toBeGreaterThan(0);
  await operator.evaluate(() => document.getElementById('wide')?.remove());

  await operator.evaluate(() => {
    const img = document.createElement('img');
    img.id = 'noalt';
    img.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
    document.querySelector('[data-slot="single-section"]')!.append(img);
  });
  expect(Object.keys(await axeCounts(operator)).length, 'axe 違規沒被抓到').toBeGreaterThan(0);

  // 清單：列高
  await open(operator, `${BASE}/templates/list?${THEME}`, () => operator.locator('[data-template="list"] [data-slot="item"]').first().waitFor());
  await operator.evaluate(() => ((document.querySelector('[data-template="list"] [data-slot="item"]') as HTMLElement).style.minHeight = '90px'));
  expect((await listRowProblems(operator)).length, '清單的列高不對沒被抓到').toBeGreaterThan(0);

  // 資訊頁：容器、右欄、標題字級
  await open(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-template="info"] section[aria-labelledby]').first().waitFor());
  expect(await infoLayoutProblems(operator)).toEqual([]);
  await operator.evaluate(() => {
    for (const card of Array.from(document.querySelectorAll<HTMLElement>('[data-template="info"] [data-slot="card"]'))) card.setAttribute('style', 'background:transparent;box-shadow:none;border:0');
  });
  expect((await infoLayoutProblems(operator)).some((p) => p.includes('容器')), '區塊不在容器內沒被抓到').toBe(true);
  await open(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-template="info"] section[aria-labelledby]').first().waitFor());
  await operator.evaluate(() => ((document.querySelector('[data-template="info"] h1:not(.sr-only)') as HTMLElement).style.fontSize = '14px'));
  expect((await infoLayoutProblems(operator)).some((p) => p.includes('頁首標題')), '頁首標題字級不夠大沒被抓到').toBe(true);
  await open(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-template="info"] section[aria-labelledby]').first().waitFor());
  await operator.evaluate(() => {
    const aside = document.querySelector<HTMLElement>('[data-slot="page-aside"][data-placement="inline"]');
    if (aside) aside.setAttribute('style', 'border:0;background-color:inherit');
    const region = document.querySelector<HTMLElement>('[data-template="info"] [data-scroll-region="workspace"]');
    if (aside && region) aside.style.backgroundColor = getComputedStyle(region).backgroundColor;
  });
  expect((await infoLayoutProblems(operator)).some((p) => p.includes('右欄')), '右欄分不出來沒被抓到').toBe(true);
});
