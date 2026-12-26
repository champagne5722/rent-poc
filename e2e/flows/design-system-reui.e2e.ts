import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import AxeBuilder from '@axe-core/playwright';
import { waitForDocumentTitle } from '../helpers/usability';
import { OFFICIAL_SHELL_PARTS, officialPartProblems, type PartSize } from '../helpers/official-parts';
import { checkBaseline, compareToSnapshot, pageShot, toCssScale } from '../helpers/visual-baseline';
import { copyHitsIn } from '../../src/lib/ui-copy/check';

// 設計系統展示站的渲染後量測與整頁截圖（#1132、#1222、#1516）：總覽、應用組合「外框」與「資料列表」，都是官方外觀。
// 量測的目標值是下面的 OFFICIAL（官方原樣的頁量到的值）。每頁都量：字級與字重、控制項與點擊目標（至少 24px）、頁首的對齊、
// 標題字級有主從、畫面文字與 title 沒有程式檔路徑與檢查代號、axe 無違規、沒有內容溢出。
// 每個量測函式在「自我檢查」有故意寫錯時會抓到的測試。
// 字級一律讀 getComputedStyle；尺寸一律讀 offsetWidth／offsetHeight（版面尺寸，不受 transform 影響）。
// 截圖檔名 design-system-reui-*.png，由 CI usability 工作的 design-system-screenshots 產物上傳（.github/workflows/ci-deploy.yml 的 e2e/screenshots/design-system-*.png）。
// 這支測試的檔名符合 CI 的 'e2e/flows/design-system-.*\.e2e\.ts'。開發機不跑（#1006）。
// 一次 CI 要看到全部頁面的結果（#1132）：每頁一個獨立的測試（不用 serial，一頁失敗不影響其他頁）、每頁先截圖再量測、
// 一頁的所有量測合成一份結果一起比對；量測本身丟出例外或截圖失敗也記成違規，測試仍然失敗。自我檢查是另外幾個獨立的測試，每個量測各自驗。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const BASE = '/settings/design-system';
const SHOT = (name: string) => `e2e/screenshots/design-system-reui-${name}.png`;

const MIN_TARGET = 24;
/** 版面尺寸的容許誤差：表格列的邊線算進列高時差 1px。 */
const TOLERANCE = 1;

/**
 * 官方外觀（#1222、ADR-0119）：外框是官方的 sidebar-07，資料列表照官方的 Tasks 範例，樣式是使用者選的官方設定 b27GcrRo。
 * 下面的數字是在空白的對照專案（官方工具用同一個設定建立）裡，用官方原樣的兩頁量到的 CSS 像素（1334 寬，2026-12-23）。
 * 官方原樣的截圖在 e2e/references/shadcn-b27GcrRo/。
 */
const OFFICIAL = {
  /** 根字級：官方元件的 rem 以它為準。 */
  root: 16,
  /** 最小的字：群組標題與標籤的 text-xs。 */
  minText: 12,
  /** 字重：一般 400、font-medium 500、頁面標題的 font-semibold 600。 */
  weights: ['400', '500', '600'],
  /** 比對與截圖用的視窗：和官方原樣的截圖同寬。 */
  view: { width: 1334, height: 900 },
  /** 預設按鈕、下拉選單、輸入框、只有圖示的按鈕：h-8。 */
  control: 32,
  /** 頁首高：h-16；側欄收成圖示時是 h-12。 */
  header: 64,
  headerCollapsed: 48,
  /** 側欄開關離頁首左緣：px-4 扣掉 -ml-1。 */
  headerEdge: { left: 12 },
  /** 側欄寬：16rem，收成圖示時 3rem。含和內容區之間的 1px 線。 */
  sidebar: 256,
  sidebarCollapsed: 48,
  table: {
    /** 表頭：TableHead 的 h-10。 */
    head: 40,
    /** 資料列：列尾「⋯」按鈕（size-8）加儲存格上下 p-2 與 1px 分隔線。 */
    row: 49,
    /** 工具列左緣到第一欄（勾選框）：表格的 1px 外框加表頭的 px-2。 */
    barToText: 9,
    /** 分頁列的內側右緣比工具列右緣往內：分頁列的 px-2。 */
    footerInset: 8,
    /** 欄名與內容的左緣最多差多少：官方的排序按鈕是 -ml-3 加 px-3 與 1px 透明邊框。 */
    align: 1.5,
  },
} as const;

/** 資料列表的元素：Tasks 範例有的才量。分頁籤取自 dashboard-01，兩份原始碼的一致由單元測試檢查。 */
const OFFICIAL_LIST_PARTS: readonly PartSize[] = [
  ...OFFICIAL_SHELL_PARTS,
  { name: '搜尋框', selector: '[data-slot="filter-bar"] input', w: 250, h: 32, font: 14, weight: 400, pad: '4px 10px', radius: 18 },
  { name: '篩選按鈕', selector: '[data-slot="filter-bar"] [data-facet]', h: 32, font: 14, weight: 500, pad: '0px 12px', gap: 4, radius: 18 },
  { name: '顯示欄位', selector: '[data-slot="filter-bar"] button.ml-auto', h: 32, font: 14, weight: 500, pad: '0px 12px', gap: 4, radius: 18 },
  { name: '主要按鈕', selector: '[data-slot="filter-bar"] a[data-variant="default"]', h: 32, font: 14, weight: 500, pad: '0px 12px', radius: 18 },
  { name: '表格外框', selector: '[data-slot="tabs-content"] .rounded-md.border:has(table)', radius: 8 },
  { name: '表頭格', selector: 'thead th[data-kind]', h: 40, font: 14, weight: 500, pad: '0px 8px' },
  { name: '排序按鈕', selector: 'thead th[data-kind] button', h: 32, font: 14, weight: 500, pad: '0px 12px', gap: 4, radius: 18 },
  { name: '勾選框', selector: 'tbody [data-slot="checkbox"]', w: 16, h: 16, radius: 5 },
  { name: '資料格', selector: 'tbody td[data-kind="date"]', h: 49, font: 14, weight: 400, pad: '8px' },
  { name: '物件名稱', selector: 'tbody td[data-kind="title"] .truncate', h: 20, font: 14, weight: 500 },
  { name: '列尾的「⋯」', selector: 'tbody button:has(.sr-only)', w: 32, h: 32, radius: 18 },
  { name: '每頁筆數的選單', selector: '[data-slot="list-footer"] [data-slot="select-trigger"]', w: 70, h: 32, font: 14, weight: 400, pad: '8px 12px', gap: 6, radius: 18 },
  { name: '換頁按鈕', selector: '[data-slot="list-footer"] button[data-step="next"]', w: 32, h: 32, radius: 18 },
];

/** 頁首與控制項的量測基準（OFFICIAL 的值與各區塊的位置）。 */
interface Frame {
  /** 頁首。 */
  header: string;
  /** 頁首裡的頁面名稱。 */
  name: string;
  /** 頁首裡的分隔線。 */
  separator: string;
  /** 主要動作所在的區塊與按鈕高。 */
  primaryIn: string;
  primaryButton: number;
  /** 側欄開關到頁首左緣的距離。 */
  edge: { left: number };
  icon: number;
  input: number;
  /** 預設按鈕、下拉選單、輸入群組的高。 */
  control: number;
  /** 最小的字與允許的字重。 */
  minText: number;
  weights: readonly string[];
  /** 標題三級拿哪裡的字級當內文。找不到時用內容區。 */
  body: string;
}
const OFFICIAL_SHELL: Frame = {
  header: '[data-slot="shell-header"]',
  name: '[data-slot="shell-header"] [data-slot="breadcrumb-page"]',
  separator: '[data-slot="shell-header"] [data-slot="separator"]',
  primaryIn: '[data-slot="page-heading"]',
  primaryButton: OFFICIAL.control,
  edge: OFFICIAL.headerEdge,
  icon: OFFICIAL.control,
  input: OFFICIAL.control,
  control: OFFICIAL.control,
  minText: OFFICIAL.minText,
  weights: OFFICIAL.weights,
  body: '[data-slot="card-content"], [data-slot="tabs-content"]',
};
/** 資料列表：主要動作照 Tasks 在工具列右端。 */
const OFFICIAL_LIST: Frame = { ...OFFICIAL_SHELL, primaryIn: '[data-slot="filter-bar"]' };

/** 資料表的量測基準。barToText：工具列左緣到第一欄表頭文字；footerInset：分頁列內側右緣比工具列內側右緣往內多少；align：欄名與內容的左緣（金額欄是右緣）最多差多少。 */
interface TableSpec {
  head: number;
  row: number;
  barToText: number;
  footerInset: number;
  align: number;
}
let context: BrowserContext;
let operator: Page;

const operatorContext = (browser: Browser): Promise<BrowserContext> => newUserContext(browser, { deviceScaleFactor: 2 });

// ---- 量測函式：各自回傳違規說明，沒有違規回傳空陣列 ----

/** 可見文字小於最小字級（frame.minText）。 */
function textSizeProblems(page: Page, frame: Frame): Promise<string[]> {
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
  }, frame.minText);
}

/** 可見文字的字重不在允許的範圍（frame.weights）。 */
function fontWeightProblems(page: Page, frame: Frame): Promise<string[]> {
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
  }, frame.weights);
}

/**
 * 控制項尺寸：主要動作的按鈕高（frame.primaryButton，頁首裡時頁首列要容得下它）、內容區預設按鈕與下拉選單照 frame.control、
 * 只有圖示的按鈕與輸入框照 frame、點擊目標至少 24px。預覽（inert）不量。
 */
function controlProblems(page: Page, frame: Frame): Promise<string[]> {
  return page.evaluate(
    ([f, minTarget, tolerance]) => {
      const control = f.control;
      const out: string[] = [];
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const name = (el: Element) => `「${(el.textContent ?? '').trim().slice(0, 16) || el.getAttribute('aria-label') || el.tagName.toLowerCase()}」`;
      const near = (a: number, b: number) => Math.abs(a - b) <= tolerance;
      const header = document.querySelector<HTMLElement>(f.header);
      const area = document.querySelector<HTMLElement>(f.primaryIn);
      if (!header || !area) return ['找不到頁首或主要動作的區塊'];
      const mainButtons = Array.from(area.querySelectorAll<HTMLElement>('[data-official] :is(a, button)[data-variant="default"]')).filter(visible);
      for (const el of mainButtons) {
        if (!near(el.offsetHeight, f.primaryButton)) out.push(`主要按鈕高 ${el.offsetHeight}px，應為 ${f.primaryButton}px：${name(el)}`);
        if (header.contains(el) && header.offsetHeight < el.offsetHeight + 16) out.push(`頁首列高 ${header.offsetHeight}px，容不下 ${el.offsetHeight}px 的按鈕加上下各 8px 留白`);
      }
      const live = (el: Element) => !el.closest('[inert], nextjs-portal');
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-official] :is(a, button)[data-size="default"]:not([data-slot="sidebar-menu-button"])')).filter((b) => visible(b) && live(b) && !area.contains(b))) {
        if (!near(el.offsetHeight, control)) out.push(`預設按鈕高 ${el.offsetHeight}px，應為 ${control}px：${name(el)}`);
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-official] button[data-size="icon"]')).filter((b) => visible(b) && live(b))) {
        if (!near(el.offsetHeight, f.icon) || !near(el.offsetWidth, f.icon)) out.push(`只有圖示的按鈕 ${el.offsetWidth}x${el.offsetHeight}px，應為 ${f.icon}px 見方：${name(el)}`);
      }
      const fields = 'input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=range]):not([type=file]), [data-slot="native-select"], [data-slot="select-trigger"][data-size="default"]';
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(fields)).filter((x) => visible(x) && live(x) && !x.closest('[data-slot="input-group"]'))) {
        const want = el.getAttribute('data-slot') === 'input' ? f.input : control;
        if (!near(el.offsetHeight, want)) out.push(`${el.getAttribute('data-slot') ?? 'input'} 高 ${el.offsetHeight}px，應為 ${want}px：${el.getAttribute('aria-label') ?? el.getAttribute('name') ?? ''}`);
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="input-group"]')).filter((x) => visible(x) && live(x))) {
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
        // 單選鈕與核取方塊：點它的標籤也會選取（label[for] 或包住它的 label），可點的區域是標籤。標籤本身必須至少 minTarget 見方
        if ((el.getAttribute('role') === 'radio' || el.getAttribute('role') === 'checkbox') && (el.offsetWidth < minTarget - 0.5 || el.offsetHeight < minTarget - 0.5)) {
          const label = (el.id ? document.querySelector<HTMLElement>(`label[for="${el.id}"]`) : null) ?? el.closest('label');
          if (label && visible(label) && label.offsetHeight >= minTarget - 0.5 && label.offsetWidth >= minTarget - 0.5) continue;
          if (label && visible(label)) {
            out.push(`${el.getAttribute('role') === 'radio' ? '單選鈕' : '核取方塊'}的標籤 ${label.offsetWidth}x${label.offsetHeight}px，可點的區域至少 ${minTarget}px：${name(label)}`);
            continue;
          }
        }
        if (el.offsetWidth < minTarget - 0.5 || el.offsetHeight < minTarget - 0.5) out.push(`點擊目標 ${el.offsetWidth}x${el.offsetHeight}px，至少 ${minTarget}px：${name(el)}`);
      }
      return Array.from(new Set(out)).slice(0, 30);
    },
    [frame, MIN_TARGET, TOLERANCE] as const,
  );
}

/**
 * 資料表（#1222）：表頭與資料列的高度照 spec（官方 40／49px）、列底下有分隔線；沒有橫向捲動；欄位名稱和內容同一邊對齊（金額靠右，其他靠左）；
 * 日期一律 YYYY-MM-DD，金額有千分位與「元」，兩種都用等寬數字；每列只有一個連結，點這一列最右邊也是點到它。
 * 最後一項每一列都先捲進畫面再量：畫面外的點 elementFromPoint 一律回傳 null，不能當成點不到（一頁 50 筆時頁面停在底部，前 33 列在畫面上方）。量完捲回原位。
 */
function dataTableProblems(page: Page, spec: TableSpec): Promise<string[]> {
  return page.evaluate(
    ([{ head, row: rowHeight, barToText, footerInset, align }, tolerance]) => {
      const out = new Set<string>();
      const table = document.querySelector<HTMLElement>('[data-template="list"] [data-slot="table"]');
      const region = document.querySelector<HTMLElement>('[data-scroll-region="workspace"] [data-scroll-region="workspace"]') ?? document.querySelector<HTMLElement>('[data-template="list"] [data-scroll-region="workspace"]');
      if (!table || !region) return ['找不到資料表'];
      const box = table.parentElement as HTMLElement;
      if (box.scrollWidth > box.clientWidth + 1) out.add(`表格比容器寬 ${box.scrollWidth}px > ${box.clientWidth}px`);
      const headRow = table.querySelector<HTMLElement>('thead tr')!;
      if (Math.abs(headRow.getBoundingClientRect().height - head) > tolerance) out.add(`表頭高 ${headRow.getBoundingClientRect().height}px，應為 ${head}px`);
      // 看得到的字（狀態是標籤的外框）的左右緣
      const edges = (cell: Element): DOMRect | null => {
        const checkbox = cell.querySelector('[data-slot="checkbox"]');
        if (checkbox) return checkbox.getBoundingClientRect();
        const badge = cell.querySelector('[data-slot="badge"]');
        if (badge) return badge.getBoundingClientRect();
        const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT).nextNode();
        if (!text) return null;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getBoundingClientRect();
      };
      const heads = new Map(Array.from(table.querySelectorAll<HTMLTableCellElement>('thead th[data-kind]')).map((th) => [th.cellIndex, th]));
      const rows = Array.from(table.querySelectorAll<HTMLElement>('tbody tr'));
      if (rows.length === 0) out.add('資料表沒有任何一列');
      // 工具列與頁尾的左右緣（#1222）：工具列最左的元素到第一欄標題的字差 barToText，頁尾的內側右緣比工具列往內 footerInset
      const bar = document.querySelector<HTMLElement>('[data-template="list"] [data-slot="filter-bar"]');
      const foot = document.querySelector<HTMLElement>('[data-template="list"] [data-slot="list-footer"]');
      const firstHead = edges((headRow as HTMLTableRowElement).cells[0]);
      if (bar && firstHead) {
        const left = Math.min(...Array.from(bar.children).map((c) => c.getBoundingClientRect().left));
        const gap = firstHead.left - left;
        if (Math.abs(gap - barToText) > tolerance) out.add(`工具列左緣 ${left}px，表格文字左緣 ${firstHead.left}px，差 ${gap.toFixed(1)}px，應為 ${barToText}px`);
      }
      if (bar && foot) {
        const inner = (el: HTMLElement) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight);
        const inset = inner(bar) - inner(foot);
        if (Math.abs(inset - footerInset) > tolerance) out.add(`工具列右緣 ${inner(bar)}px，頁尾右緣 ${inner(foot)}px，差 ${inset.toFixed(1)}px，應為 ${footerInset}px`);
      }
      const scrolled = region.scrollTop;
      rows.forEach((row, i) => {
        const r = row.getBoundingClientRect();
        const name = `第 ${i + 1} 列`;
        if (Math.abs(r.height - rowHeight) > tolerance) out.add(`${name}高 ${r.height}px，應為 ${rowHeight}px`);
        if (i < rows.length - 1 && !(parseFloat(getComputedStyle(row).borderBottomWidth) > 0)) out.add(`${name}底下沒有分隔線`);
        for (const cell of Array.from(row.querySelectorAll<HTMLTableCellElement>('td[data-kind]'))) {
          const kind = cell.dataset.kind!;
          const text = (cell.textContent ?? '').trim();
          const th = heads.get(cell.cellIndex);
          const [a, b] = [th && edges(th), edges(cell)];
          if (a && b) {
            const delta = kind === 'amount' ? a.right - b.right : a.left - b.left;
            if (Math.abs(delta) > align) out.add(`「${(th!.textContent ?? '').trim()}」欄的名稱與內容差 ${delta.toFixed(1)}px`);
          }
          if (kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) out.add(`日期格式不是 YYYY-MM-DD：「${text}」`);
          if (kind === 'amount' && !/^\d{1,3}(,\d{3})* 元$/.test(text)) out.add(`金額沒有千分位或單位：「${text}」`);
          if ((kind === 'date' || kind === 'amount') && !getComputedStyle(cell.firstElementChild ?? cell).fontVariantNumeric.includes('tabular-nums')) out.add(`「${text}」不是等寬數字`);
        }
        const links = row.querySelectorAll('a[href]');
        if (links.length !== 1) out.add(`${name}有 ${links.length} 個連結，應為 1 個`);
        row.scrollIntoView({ block: 'center', behavior: 'instant' });
        const shown = row.getBoundingClientRect();
        // 列尾有「⋯」選單時，選單自己點得到，選單左邊仍是整列的連結
        const menu = row.querySelector<HTMLElement>('[data-slot="dropdown-menu-trigger"]');
        const m = menu?.getBoundingClientRect();
        if (m && !menu?.contains(document.elementFromPoint(m.left + m.width / 2, m.top + m.height / 2))) out.add(`${name}的「⋯」點不到`);
        const hit = document.elementFromPoint((m?.left ?? shown.right) - 20, shown.top + shown.height / 2);
        if (!hit || hit.closest('a') !== links[0]) out.add(`${name}的右邊點到的不是這一列的連結`);
      });
      region.scrollTop = scrolled;
      return Array.from(out).slice(0, 20);
    },
    [spec, TOLERANCE] as const,
  );
}

/** 畫面上每個狀態標籤的「名稱、顏色」。 */
function statusColors(page: Page): Promise<[string, string][]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-slot="badge"][data-tone]'))
      .filter((el) => el.getBoundingClientRect().width > 1)
      .map((el): [string, string] => {
        const style = getComputedStyle(el);
        return [(el.textContent ?? '').trim(), `${el.dataset.tone} ${style.color} ${style.backgroundColor}`];
      }),
  );
}
/** 同一個狀態名稱只能有一種顏色。給幾頁合起來的結果，就是跨頁比對。 */
function statusColorProblems(colors: readonly [string, string][]): string[] {
  const seen = new Map<string, Set<string>>();
  for (const [label, color] of colors) seen.set(label, (seen.get(label) ?? new Set<string>()).add(color));
  return [...seen].filter(([, set]) => set.size > 1).map(([label, set]) => `「${label}」有 ${set.size} 種顏色：${[...set].join('、')}`);
}

/**
 * 每頁至多一個主要動作，而且在 frame.primaryIn（預覽 inert 裡的不算）。
 * 資料列表照官方 Tasks 在工具列右端（使用者 2026-12-22 的決定，和後台列表「主要動作在頁首」的規則不同）。
 */
function primaryProblems(page: Page, frame: Frame): Promise<string[]> {
  return page.evaluate((where) => {
    const shown = Array.from(document.querySelectorAll<HTMLElement>('[data-template] [data-official] :is(a, button)[data-variant="default"]')).filter((el) => el.getBoundingClientRect().width > 1 && !el.closest('[inert]'));
    return [
      ...(shown.length > 1 ? [`主要動作有 ${shown.length} 個，至多 1 個`] : []),
      ...shown.filter((el) => !el.closest(where)).map((el) => `主要動作不在 ${where}：「${(el.textContent ?? '').trim()}」`),
    ];
  }, frame.primaryIn);
}

type ListState = 'normal' | 'loading' | 'error' | 'empty';
/** 資料列表的狀態：看得到這個狀態的內容，看不到別的狀態的內容；載入中與錯誤時搜尋與篩選停用。 */
function listStateProblems(page: Page, state: ListState): Promise<string[]> {
  return page.evaluate((want) => {
    const root = document.querySelector('[data-template="list"]');
    if (!root) return ['找不到列表'];
    const out: string[] = [];
    const has = { loading: '[data-slot="skeleton"]', error: '[data-slot="empty"][role="alert"]', empty: '[data-slot="empty"]:not([role="alert"])', normal: 'tbody a' };
    for (const [state, selector] of Object.entries(has)) {
      const found = root.querySelector(selector) !== null;
      if (found !== (state === want)) out.push(`${found ? '出現' : '沒有'}「${state}」的內容，應為「${want}」`);
    }
    const controls = Array.from(root.querySelectorAll<HTMLInputElement | HTMLButtonElement>('[data-slot="filter-bar"] :is(input, [data-facet])'));
    const off = want === 'loading' || want === 'error';
    if (controls.length === 0 || controls.some((el) => el.disabled !== off)) out.push(`搜尋與篩選${off ? '應該停用' : '不該停用'}`);
    return out;
  }, state);
}

/** 鍵盤焦點看得見：每個控制項聚焦後，自己、外框（輸入群組）或 ::after 的陰影與外框線，要和沒有聚焦時不同。 */
async function focusProblems(page: Page, selectors: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  // 先按一次鍵盤，之後用程式聚焦也算鍵盤的焦點（:focus-visible）
  await page.keyboard.press('Tab');
  for (const selector of selectors) {
    const problem = await page.evaluate((sel) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return `找不到 ${sel}`;
      const frame = el.closest('[data-slot="input-group"]') ?? el;
      const look = () => [getComputedStyle(frame).boxShadow, getComputedStyle(el).boxShadow, getComputedStyle(el, '::after').boxShadow, getComputedStyle(el).outlineStyle].join('|');
      (document.activeElement as HTMLElement | null)?.blur();
      const before = look();
      el.focus();
      if (document.activeElement !== el) return `${sel} 不能聚焦`;
      const after = look();
      el.blur();
      return before === after ? `${sel} 聚焦時看不出來` : '';
    }, selector);
    if (problem) out.push(problem);
  }
  return out;
}

/** 畫面文字與所有 title 沒有程式檔路徑、檢查代號與其他程式用語。規則只有一份：src/lib/ui-copy/banned.json 的 internal 組（#1133）。 */
async function internalTextProblems(page: Page): Promise<string[]> {
  const found = await page.evaluate(() => {
    // 有 aria-label 的按鈕與連結，裡面的 sr-only 文字看不到也不會被讀出（官方的側欄開關）：改查它的 aria-label
    const unread = Array.from(document.querySelectorAll<HTMLElement>(':is(button, a)[aria-label] > .sr-only'));
    const before = unread.map((el) => el.style.display);
    unread.forEach((el) => { el.style.display = 'none'; });
    const lines = [...document.body.innerText.split('\n'), ...unread.map((el) => el.parentElement!.getAttribute('aria-label')!)];
    unread.forEach((el, i) => { el.style.display = before[i]; });
    return { lines, titles: Array.from(document.querySelectorAll('[title]')).map((el) => el.getAttribute('title') ?? '') };
  });
  return [
    ...found.lines.flatMap((line) => copyHitsIn(line, [], 'internal').map((h) => `畫面文字：${line.slice(0, 60)}（${h.match}）`)),
    ...found.titles.flatMap((title) => copyHitsIn(title, [], 'internal').map((h) => `title：${title.slice(0, 60)}（${h.match}）`)),
  ];
}

/** 內容溢出：頁面橫向捲動，或被裁掉的文字（排除有省略號的）。 */
function overflowProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) out.push(`頁面橫向溢出 ${doc.scrollWidth}px > ${doc.clientWidth}px`);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1 || el.closest('nextjs-portal, [data-slot="table-container"]')) continue;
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
 * 有些頁的 h1 是 sr-only（頁首用麵包屑），看不見，這種頁只比 h2 與內文。預覽（inert）裡的標題不算。
 */
function headingProblems(page: Page, frame: Frame): Promise<string[]> {
  return page.evaluate(([bodySelector, titleSelector]) => {
    const out: string[] = [];
    const counted = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert], nextjs-portal');
    };
    const read = (el: Element) => {
      const style = getComputedStyle(el);
      return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight), text: (el.textContent ?? '').trim().slice(0, 12) };
    };
    const h1s = Array.from(document.querySelectorAll(titleSelector)).filter(counted).map(read);
    const h2s = Array.from(document.querySelectorAll('h2')).filter((el) => counted(el) && !el.matches(titleSelector)).map(read);
    const region = document.querySelector('[data-scroll-region="workspace"]');
    const bodyEl = Array.from(document.querySelectorAll(bodySelector)).find(counted) ?? region;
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
  }, [frame.body, 'h1'] as const);
}


/** 頁首左端的側欄開關離左緣固定的距離（frame.edge，差 1px 內）。官方的頁首右端沒有東西。 */
function headerEdgeProblems(page: Page, frame: Frame): Promise<string[]> {
  return page.evaluate(([f, tolerance]) => {
    const header = document.querySelector<HTMLElement>(f.header);
    const trigger = header?.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    if (!header || !trigger) return ['找不到頁首或側欄開關'];
    const left = trigger.getBoundingClientRect().left - header.getBoundingClientRect().left;
    return Math.abs(left - f.edge.left) > tolerance ? [`頁首左端離左緣 ${left}px，應為 ${f.edge.left}px`] : [];
  }, [frame, TOLERANCE] as const);
}

/** 側欄開關（頁首最左）與頁面名稱（麵包屑的這一頁或 h1）在同一條水平中線，中心差不超過 1px。 */
function headerAlignProblems(page: Page, frame: Frame): Promise<string[]> {
  return page.evaluate(([f, tolerance]) => {
    const header = document.querySelector<HTMLElement>(f.header);
    const trigger = document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    const name = document.querySelector<HTMLElement>(f.name);
    if (!header || !trigger || !name) return ['找不到頁首、側欄開關或頁面名稱'];
    const mid = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
    const out: string[] = [];
    if (Math.abs(mid(trigger) - mid(name)) > tolerance) out.push(`側欄開關的垂直中心 ${mid(trigger)}px，頁面名稱 ${mid(name)}px`);
    if (Math.abs(mid(trigger) - mid(header)) > tolerance) out.push(`側欄開關的垂直中心 ${mid(trigger)}px，頁首的中線 ${mid(header)}px`);
    return out;
  }, [frame, TOLERANCE] as const);
}

/** 頁首的分隔線（sidebar-08 的頁首）：在側欄開關與頁面名稱之間，直的一條，寬 1px、高 16px，與頁首同一條中線。 */
function headerSeparatorProblems(page: Page, frame: Frame): Promise<string[]> {
  return page.evaluate(([f, tolerance]) => {
    const header = document.querySelector<HTMLElement>(f.header);
    const trigger = document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    const line = document.querySelector<HTMLElement>(f.separator);
    const name = header?.querySelector<HTMLElement>('h1, [data-slot="breadcrumb"]');
    if (!header || !trigger || !name) return ['找不到頁首、側欄開關或頁面名稱'];
    if (!line) return ['頁首沒有分隔線'];
    const [h, t, l, n] = [header, trigger, line, name].map((el) => el.getBoundingClientRect());
    const out: string[] = [];
    if (Math.abs(l.width - 1) > 0.5 || Math.abs(l.height - 16) > tolerance) out.push(`分隔線 ${l.width}x${l.height}px，應為 1x16px`);
    if (l.left < t.right || l.right > n.left) out.push(`分隔線在 ${l.left}px，應在側欄開關（到 ${t.right}px）與頁面名稱（從 ${n.left}px）之間`);
    if (Math.abs(l.top + l.height / 2 - (h.top + h.height / 2)) > tolerance) out.push('分隔線沒有對齊頁首的中線');
    return out;
  }, [frame, TOLERANCE] as const);
}

/**
 * 應用組合「外框」（#1222）：整頁就是官方的 sidebar-07。看得到側欄、頁首、內容區、右欄，由左而右不重疊、不超出視窗；
 * 頁首 64px、側欄展開 256px（OFFICIAL）；內容區貼齊側欄與視窗邊緣，不是浮動的卡片；後台外框讓出位置（頁面只有一個側欄）；展開時每個選單項目的字完整。
 */
function shellProblems(page: Page): Promise<string[]> {
  return page.evaluate(([o, tolerance]) => {
    const out: string[] = [];
    if (document.querySelectorAll('[data-slot="sidebar-wrapper"]').length !== 1) out.push(`側欄外框有 ${document.querySelectorAll('[data-slot="sidebar-wrapper"]').length} 個，應為 1 個（後台外框沒有讓出位置）`);
    const rect = (slot: string) => document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)?.getBoundingClientRect();
    const [side, header, content, aside] = ['sidebar-container', 'shell-header', 'shell-content', 'shell-aside'].map(rect);
    if (!side || !header || !content || !aside || [side, header, content, aside].some((r) => r.width <= 1 || r.height <= 1)) return [...out, '側欄、頁首、內容區、右欄沒有全部看得到'];
    if (Math.abs(header.height - o.header) > tolerance) out.push(`頁首高 ${header.height}px，應為 ${o.header}px`);
    if (Math.abs(side.width - o.sidebar) > tolerance) out.push(`側欄寬 ${side.width}px，應為 ${o.sidebar}px`);
    if (side.right > content.left + tolerance || content.right > aside.left + tolerance || aside.right > window.innerWidth + tolerance) out.push('側欄、內容區、右欄互相重疊或超出視窗');
    const inset = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]');
    const work = inset?.getBoundingClientRect();
    if (!inset || !work || Math.abs(work.left - side.right) > 0.5 || work.top > 0.5 || Math.abs(work.right - window.innerWidth) > 0.5 || Math.abs(work.bottom - window.innerHeight) > 0.5) out.push('內容區沒有貼齊側欄與視窗邊緣');
    else if (getComputedStyle(inset).boxShadow !== 'none' || parseFloat(getComputedStyle(inset).borderTopLeftRadius) > 0) out.push('內容區有陰影或圓角，看起來像浮動的卡片');
    if (content.width < 280) out.push(`內容區只剩 ${content.width}px`);
    for (const label of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="sidebar-menu-button"] > span'))) if (label.scrollWidth > label.clientWidth + 1) out.push(`選單的字被裁掉：「${label.textContent}」`);
    return out;
  }, [OFFICIAL, TOLERANCE] as const);
}

/** 外框的狀態：內容是這個狀態的，沒有別的狀態；載入中與錯誤時主要按鈕停用。 */
function shellStateProblems(page: Page, state: 'normal' | 'loading' | 'error' | 'empty'): Promise<string[]> {
  return page.evaluate((want) => {
    const out: string[] = [];
    const root = document.querySelector('[data-template="shell"]');
    if (!root) return ['找不到外框'];
    for (const [state, slot] of Object.entries({ loading: 'skeleton', error: 'alert', empty: 'empty' })) {
      const found = root.querySelector(`[data-slot="shell-content"] [data-slot="${slot}"]`) !== null;
      if (found !== (state === want)) out.push(`${found ? '出現' : '沒有'}「${state}」的內容，應為「${want}」`);
    }
    const button = root.querySelector<HTMLButtonElement>('[data-slot="page-heading"] button[data-variant="default"]');
    const off = want === 'loading' || want === 'error';
    if (!button || button.disabled !== off) out.push(`主要按鈕${off ? '應該停用' : '不該停用'}`);
    return out;
  }, state);
}

/**
 * 手機寬度（390）：頁首與工具列的每個控制項都在內容的左右緣裡面，頁面不橫向捲動。
 * 內容的右緣：資料列表是表格的外框，外框頁是標題那一列。
 */
function narrowEdgeProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) out.push(`頁面橫向溢出 ${doc.scrollWidth}px > ${doc.clientWidth}px`);
    const heading = document.querySelector<HTMLElement>('[data-slot="page-heading"]');
    if (!heading) return ['找不到標題'];
    const table = document.querySelector<HTMLElement>('[data-slot="table-container"]')?.parentElement;
    const right = (table ?? heading).getBoundingClientRect().right;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(':is([data-slot="shell-header"], [data-slot="page-heading"]) :is(a, button), [data-slot="filter-bar"] :is(a, button, input)'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 1 && rect.right > right + tolerance) out.push(`「${(el.textContent ?? '').trim() || el.getAttribute('aria-label')}」凸出內容右緣 ${(rect.right - right).toFixed(1)}px`);
    }
    return out;
  }, TOLERANCE);
}

/** 主要按鈕在滑鼠停留時，字和底色的對比至少 4.5:1（WCAG 1.4.3）。axe 只量沒有停留的樣子，抓不到。 */
async function hoverContrastProblems(page: Page): Promise<string[]> {
  const out: string[] = [];
  const buttons = page.locator('[data-template] [data-official] :is(a, button)[data-variant="default"]:visible');
  for (let i = 0; i < (await buttons.count()); i += 1) {
    await buttons.nth(i).hover();
    const { text, ratio } = await buttons.nth(i).evaluate((el) => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      // 依序疊上頁面底色、按鈕底色、字色，讀出實際看到的顏色
      const seen = (...layers: string[]) => {
        for (const color of ['#fff', ...layers]) {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = Array.from(canvas.getImageData(0, 0, 1, 1).data).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = getComputedStyle(el);
      const [a, b] = [seen(style.backgroundColor), seen(style.backgroundColor, style.color)].sort((x, y) => y - x);
      return { text: (el.textContent ?? '').trim(), ratio: (a + 0.05) / (b + 0.05) };
    });
    if (ratio < 4.5) out.push(`「${text}」滑鼠停留時的對比 ${ratio.toFixed(2)}，至少 4.5`);
  }
  await page.mouse.move(0, 0);
  return out;
}

/** 在幾個寬度各量一次（預設 1280 與 1440；官方原樣的頁多量官方範例圖的 1334），違規前面寫出是哪一個寬度。量完還原。 */
async function atWidths(page: Page, measure: () => Promise<string[]>, widths: readonly number[] = [1280, 1440]): Promise<string[]> {
  const original = page.viewportSize();
  const out: string[] = [];
  try {
    for (const width of widths) {
      await page.setViewportSize({ width, height: original?.height ?? 900 });
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      out.push(...(await measure()).map((p) => `${width} 寬：${p}`));
    }
  } finally {
    if (original) await page.setViewportSize(original);
  }
  return out;
}

/** axe 的違規，逐一寫出元素的選擇器；對比不足時寫出對比值與前景、背景色。 */
async function axeProblems(page: Page): Promise<string[]> {
  await waitForDocumentTitle(page);
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return result.violations.flatMap((v) =>
    v.nodes.map((node) => {
      const data = (node.any[0]?.data ?? {}) as { contrastRatio?: number; fgColor?: string; bgColor?: string; expectedContrastRatio?: string };
      const extra = data.contrastRatio ? `（對比 ${data.contrastRatio}，需要 ${data.expectedContrastRatio}；前景 ${data.fgColor}，背景 ${data.bgColor}）` : '';
      return `axe:${v.id} ${node.target.join(' ')}${extra}`;
    }),
  );
}

/** 整頁截圖（2 倍，給人看）：做法在 e2e/helpers/visual-baseline.ts。 */
async function fullPageShot(page: Page, path: string): Promise<void> {
  await pageShot(page, { path });
}

/** 進版控的基準是 1 倍的截圖（#1132）：一頁的比對失敗記進 found，不擋住同一頁的其他量測。 */
async function baselineCheck(found: Found, page: Page, name: string, fullPage = true): Promise<void> {
  await gather(found, '截圖比對', () => checkBaseline(page, test.info(), 'reui', name, { fullPage }));
}

/** 每一頁共有的量測。 */
async function commonProblems(page: Page, frame: Frame): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {
    文字太小: await textSizeProblems(page, frame),
    字重: await fontWeightProblems(page, frame),
    標題三級: await headingProblems(page, frame),
    頁首左端的間距: await headerEdgeProblems(page, frame),
    頁首的對齊: await headerAlignProblems(page, frame),
    頁首的分隔線: await headerSeparatorProblems(page, frame),
    控制項尺寸: await controlProblems(page, frame),
    內部文字: await internalTextProblems(page),
    溢出: await overflowProblems(page),
    axe: await axeProblems(page),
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
  // 關掉所有轉場與動畫（只在測試端）：元件有 transition-all，改了樣式後立刻量，量到的是轉場的起點，截圖也會拍到轉場中的畫面
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }' }).catch(() => undefined);
}

/** 一頁的流程：先截圖，再跑共同量測與這一頁的量測，最後一次比對。截圖失敗也記成違規。 */
async function checkPage(page: Page, route: string, ready: () => Promise<unknown>, shot: string, frame: Frame, extra?: (found: Found) => Promise<void>): Promise<Found> {
  const found: Found = {};
  // 用和官方範例圖同寬的視窗，截圖才能並排比對
  await page.setViewportSize(OFFICIAL.view);
  await open(page, route, ready, found);
  await gather(found, '截圖失敗', async () => {
    await fullPageShot(page, SHOT(shot));
    return [];
  });
  await baselineCheck(found, page, shot);
  await gather(found, '共同量測', () => commonProblems(page, frame));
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

// 總覽只列現行官方外觀的示範與原型，本身也是官方外觀的列表（#1633）
test('總覽：官方外觀的列表，量測與截圖', async () => {
  const found = await checkPage(operator, BASE, () => operator.locator(TABLE_ROW).first().waitFor(), 'overview', OFFICIAL_LIST, async (f) => {
    await gather(f, '資料表', () => atWidths(operator, () => dataTableProblems(operator, OFFICIAL.table)));
    await gather(f, '手機寬度', () => atWidths(operator, () => narrowEdgeProblems(operator), [390]));
  });
  expect(found).toEqual({});
});

const TABLE_ROW = '[data-template="list"] tbody [data-slot="table-row"]';
const TABLE_CONTROLS = ['[data-slot="filter-bar"] input', '[data-facet="status"]', 'thead button', 'tbody a', '[data-step="next"]'] as const;

// ---- 應用組合（#1222）：細節照 docs/agents/ui.md 的「應用組合的自查表」 ----

const SHELL = `${BASE}/compositions/shell`;

const shellReady = (slot = 'shell-content') => () => operator.locator(`[data-template="shell"] [data-slot="${slot}"]`).first().waitFor();

test('應用組合「外框」：量測與截圖', async () => {
  const found = await checkPage(operator, SHELL, shellReady(), 'composition-shell', OFFICIAL_SHELL, async (f) => {
    await gather(f, '外框的四個部分', () => atWidths(operator, () => shellProblems(operator)));
    await gather(f, '和官方同一個尺寸', () => atWidths(operator, () => officialPartProblems(operator, OFFICIAL_SHELL_PARTS, '外框'), [1280, 1334, 1440]));
    await gather(f, '滑鼠停留時的對比', () => hoverContrastProblems(operator));
    await gather(f, '手機寬度', () => atWidths(operator, () => narrowEdgeProblems(operator), [390]));
    await gather(f, '主要動作', () => primaryProblems(operator, OFFICIAL_SHELL));
    await gather(f, '1280 與 1440 寬的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    // 按開關收成圖示：側欄 48px、頁首 48px，圖示還在、滑鼠停留寫出名稱；點「設定」會先展開，看得到裡面的頁面
    await gather(f, '收合側欄', async () => {
      const out: string[] = [];
      const trigger = operator.locator('[data-slot="shell-header"] [data-slot="sidebar-trigger"]');
      const size = (slot: string) => operator.locator(`[data-slot="${slot}"]`).first().evaluate((el) => ({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }));
      const cases = operator.locator('[data-slot="sidebar-content"]').getByRole('link', { name: '案件' });
      // 展開時看得到選單名稱，不再跳出同樣的提示。提示掛上去之後才判斷，不會因為還沒出現而誤過
      await cases.hover();
      await expect(operator.locator('[data-slot="tooltip-content"]')).toHaveCount(1);
      await expect(operator.locator('[data-slot="tooltip-content"]')).toBeHidden();
      await operator.mouse.move(700, 600);
      await trigger.click();
      await expect(operator.locator('[data-slot="sidebar"][data-state="collapsed"]')).toHaveAttribute('data-collapsible', 'icon');
      await expect.poll(async () => (await size('sidebar-container')).w).toBe(OFFICIAL.sidebarCollapsed);
      await expect.poll(async () => (await size('shell-header')).h).toBe(OFFICIAL.headerCollapsed);
      out.push(...(await headerAlignProblems(operator, OFFICIAL_SHELL)), ...(await headerSeparatorProblems(operator, OFFICIAL_SHELL)));
      // 收合時只剩圖示，文字本來就看不到，只量整頁有沒有橫向捲動
      if (await operator.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)) out.push('收合後頁面橫向捲動');
      if (!(await cases.locator('svg').isVisible())) out.push('收合後看不到選單圖示');
      await cases.hover();
      await expect(operator.locator('[data-slot="tooltip-content"]')).toContainText('案件');
      await operator.mouse.move(700, 600);
      await operator.getByRole('button', { name: '設定' }).click();
      await expect(operator.locator('[data-slot="sidebar"][data-state="expanded"]')).toHaveCount(1);
      await expect(operator.locator('[data-slot="sidebar-menu-sub"] a').first()).toBeVisible();
      return out;
    });
  });
  expect(found).toEqual({});
});

for (const [state, slot] of [
  ['loading', 'skeleton'],
  ['error', 'alert'],
  ['empty', 'empty'],
] as const) {
  test(`應用組合「外框」的狀態 ${state}`, async () => {
    const found: Found = {};
    await open(operator, `${SHELL}?state=${state}`, () => operator.locator(`[data-template="shell"] [data-slot="shell-content"] [data-slot="${slot}"]`).first().waitFor(), found);
    await gather(found, '共同量測', () => commonProblems(operator, OFFICIAL_SHELL));
    await gather(found, '外框的四個部分', () => atWidths(operator, () => shellProblems(operator)));
    await gather(found, '狀態與停用', () => shellStateProblems(operator, state));
    expect(found).toEqual({});
  });
}

const LIST = `${BASE}/compositions/list`;
const footer = () => operator.locator('[data-slot="list-footer"] [role="status"]');
/** 第幾頁（官方原樣的資料表）。 */
const pageNumber = () => operator.locator('[data-slot="list-footer"]').getByText(/^第 \d+ 頁，共 \d+ 頁$/);
const titles = () => operator.locator(`${TABLE_ROW} td[data-kind="title"]`).allTextContents();
const openList = (query = ''): Promise<void> => open(operator, `${LIST}${query && `?${query}`}`, () => operator.locator(TABLE_ROW).first().waitFor());

// 搜尋、篩選、排序、換頁的結果由 design-system-prototypes.e2e.ts 的案件列表檢查（同一個資料表元件）；這裡檢查提示、鍵盤焦點與記下的順序
test('應用組合「資料列表」：截短的名稱有提示、只用鍵盤篩選、清除後焦點到搜尋框、記下列的順序', async () => {
  await openList();
  await operator.setViewportSize({ width: 1280, height: 900 });
  // 被截短的物件名稱：滑鼠移到那一列，提示寫出全文；沒有被截短的列沒有提示
  const long = operator.locator(TABLE_ROW).filter({ hasText: '平面車位編號 137' });
  await long.hover();
  const tip = operator.getByRole('tooltip');
  await expect(tip).toContainText('平面車位編號 137');
  // 滑鼠移到提示上時提示留著（WCAG 1.4.13），比離開後收起的等待久
  const tipBox = (await operator.locator('[data-slot="tooltip-content"]').boundingBox())!;
  await operator.mouse.move(tipBox.x + tipBox.width / 2, tipBox.y + tipBox.height / 2, { steps: 10 });
  await operator.waitForTimeout(600);
  await expect(tip).toContainText('平面車位編號 137');
  // 滑鼠一步就移到別列、之後不動：提示也要消失
  await long.hover();
  await operator.locator(TABLE_ROW).first().hover();
  await expect(operator.getByRole('tooltip')).toHaveCount(0);

  // 篩選：只用鍵盤打開、勾選、關閉，焦點回到按鈕
  const status = operator.locator('[data-facet="status"]');
  await status.focus();
  await operator.keyboard.press('Enter');
  const panel = operator.getByRole('dialog', { name: '狀態' });
  await expect(panel).toBeVisible();
  // 面板前後的焦點哨兵是元件庫加的，不是畫面內容
  expect((await axeProblems(operator)).filter((p) => !p.includes('focus-guard'))).toEqual([]);
  await panel.getByRole('checkbox', { name: /^草稿/ }).focus();
  await operator.keyboard.press('Space');
  await operator.keyboard.press('Escape');
  await expect(status).toBeFocused();
  await expect(status).toContainText('草稿');
  await expect(footer()).toHaveText('已選 0 筆，共 4 筆');

  // 搜尋沒有結果：寫原因，清除篩選後焦點到搜尋框，全部的列回來
  const search = operator.getByRole('searchbox', { name: '搜尋物件或對象' });
  await search.fill('找不到的物件');
  await expect(operator.getByText('找不到符合的合約。')).toBeVisible();
  await expect(footer()).toHaveText('已選 0 筆，共 0 筆');
  await operator.locator('[data-slot="filter-bar"]').getByRole('button', { name: '清除篩選' }).click();
  await expect(search).toBeFocused();
  await expect(footer()).toHaveText('已選 0 筆，共 26 筆');
  await expect(operator.getByRole('button', { name: '清除篩選' })).toHaveCount(0);

  // 記下的順序是符合條件的全部列，不只這一頁
  const stored = () => operator.evaluate(() => (JSON.parse(sessionStorage.getItem(`rent-poc:order:list:${location.pathname}`) ?? '[]') as string[]).length);
  await expect.poll(stored).toBe(26);
  await search.fill('信義路');
  await expect.poll(stored).toBe(1);
});

test('應用組合「資料列表」：合約與應收款項的量測與截圖', async () => {
  const found = await checkPage(operator, LIST, () => operator.locator(TABLE_ROW).first().waitFor(), 'composition-list', OFFICIAL_LIST, async (f) => {
    await gather(f, '資料表', () => atWidths(operator, () => dataTableProblems(operator, OFFICIAL.table)));
    await gather(f, '和官方同一個尺寸', () => atWidths(operator, () => officialPartProblems(operator, OFFICIAL_LIST_PARTS, '資料列表'), [1280, 1334, 1440]));
    await gather(f, '滑鼠停留時的對比', () => hoverContrastProblems(operator));
    await gather(f, '手機寬度', () => atWidths(operator, () => narrowEdgeProblems(operator), [390]));
    await gather(f, '1280 與 1440 寬的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    await gather(f, '鍵盤焦點', () => focusProblems(operator, [...TABLE_CONTROLS, 'tbody [data-slot="dropdown-menu-trigger"]']));
    await gather(f, '狀態與停用', () => listStateProblems(operator, 'normal'));
    await gather(f, '主要動作', () => primaryProblems(operator, OFFICIAL_LIST));
  });
  const colors = await statusColors(operator);
  await gather(found, '應收款項', async () => {
    const toolbarTop = () => operator.locator('[data-slot="filter-bar"]').evaluate((el) => el.getBoundingClientRect().top);
    const before = await toolbarTop();
    await operator.getByRole('tab', { name: /應收款項/ }).click();
    await expect(footer()).toHaveText('已選 0 筆，共 200 筆');
    const inner: Found = {};
    // 沒選中的分頁內容不佔位置（#1222）
    await gather(inner, '切換分頁後工具列的位置', async () => {
      const after = await toolbarTop();
      return Math.abs(after - before) > TOLERANCE ? [`工具列從 ${before}px 移到 ${after}px`] : [];
    });
    await gather(inner, '截圖失敗', async () => (await fullPageShot(operator, SHOT('composition-receivables')), []));
    await baselineCheck(inner, operator, 'composition-receivables');
    await gather(inner, '資料表', () => atWidths(operator, () => dataTableProblems(operator, OFFICIAL.table)));
    // 一次看 50 筆：不破版。換筆數前先捲到清單底部，換完回到清單頂端（#1222）
    const region = operator.locator('[data-template="list"] [data-scroll-region="workspace"]');
    await region.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await operator.getByRole('combobox', { name: '每頁筆數' }).click();
    await operator.getByRole('option', { name: '50' }).click();
    await expect(operator.locator(TABLE_ROW)).toHaveCount(50);
    await expect.poll(() => region.evaluate((el) => el.scrollTop)).toBe(0);
    // 換頁也回到頂端
    await region.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await operator.getByRole('button', { name: '下一頁' }).click();
    await expect(pageNumber()).toHaveText('第 2 頁，共 4 頁');
    await expect.poll(() => region.evaluate((el) => el.scrollTop)).toBe(0);
    await operator.getByRole('button', { name: '上一頁' }).click();
    await gather(inner, '一頁 50 筆的資料表', () => atWidths(operator, () => dataTableProblems(operator, OFFICIAL.table)));
    await gather(inner, '一頁 50 筆的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    return inner;
  });
  await gather(found, '同一個狀態同一種顏色', async () => {
    const both = [...colors, ...(await statusColors(operator))];
    await open(operator, `${BASE}/prototypes/cases`, () => operator.locator('[data-slot="badge"][data-tone]').first().waitFor());
    return statusColorProblems([...both, ...(await statusColors(operator))]);
  });
  expect(found).toEqual({});
});

for (const [state, shot, ready] of [
  ['loading', 'composition-list-loading', '[data-slot="skeleton"]'],
  ['error', 'composition-list-error', '[role="alert"]'],
  ['empty', 'composition-list-empty', '[data-slot="empty"]'],
] as const) {
  test(`應用組合「資料列表」的狀態 ${state}：量測與截圖`, async () => {
    const found = await checkPage(operator, `${LIST}?state=${state}`, () => operator.locator(`[data-template="list"] ${ready}`).first().waitFor(), shot, OFFICIAL_LIST, async (f) => {
      await gather(f, '狀態與停用', () => listStateProblems(operator, state));
      await gather(f, '主要動作', () => primaryProblems(operator, OFFICIAL_LIST));
      // 載入中的列和載入後同高，資料出現時版面不跳動
      if (state === 'loading')
        await gather(f, '載入中的列高', async () => {
          const h = await operator.locator(TABLE_ROW).first().evaluate((el) => el.getBoundingClientRect().height);
          return Math.abs(h - OFFICIAL.table.row) > TOLERANCE ? [`列高 ${h}px，應為 ${OFFICIAL.table.row}px`] : [];
        });
      await gather(f, '1280 與 1440 寬的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    });
    expect(found).toEqual({});
  });
}

test('應用組合「資料列表」：第一次按下一頁就換頁、列尾的「⋯」進詳情', async () => {
  await openList();
  const first = await titles();
  // 開頁後第一個動作就是換頁：先做別的動作的話，抓不到「第一次按沒反應」（#1222）
  await operator.getByRole('button', { name: '下一頁' }).click();
  await expect(pageNumber()).toHaveText('第 2 頁，共 3 頁');
  expect(await titles()).not.toEqual(first);
  await operator.getByRole('button', { name: '上一頁' }).click();
  await expect(pageNumber()).toHaveText('第 1 頁，共 3 頁');

  // 列尾的選單：只有這一列真的能做的事；打開不進詳情
  await operator.getByRole('button', { name: '信義路三段 120 號 5 樓的操作' }).click();
  await expect(operator.getByRole('menuitem')).toHaveText(['查看']);
  expect(new URL(operator.url()).pathname).toBe(LIST);
  await operator.getByRole('menuitem', { name: '查看' }).click();
  await operator.waitForURL((url) => url.pathname === `${BASE}/prototypes/cases/case-1`);
});

test('應用組合：左下角的使用者選單每一項都有作用', async () => {
  const user = operator.locator('[data-slot="sidebar-footer"] button');
  const item = (name: string) => operator.getByRole('menuitem', { name });
  // 不真的登出：其他測試共用同一個登入狀態
  let answer = 500;
  await operator.route('**/api/auth/logout', (route) => route.fulfill({ status: answer, json: {} }));
  await operator.route('**/login', (route) => route.fulfill({ contentType: 'text/html', body: '<title>login</title>' }));
  await openList();
  await user.click();
  await expect(operator.getByRole('menuitem')).toHaveText(['通知', '登出']);
  await expect(item('通知')).toHaveAttribute('href', '/notifications');
  // 登出失敗：原地寫出原因，可以再按一次
  await item('登出').click();
  // 只取寫著失敗原因的那一個：Next 的路由宣告元素（next-route-announcer）也是 role=alert
  await expect(operator.getByRole('alert').filter({ hasText: '沒有登出成功' })).toHaveText('沒有登出成功，請再試一次。');
  // 失敗的提示在選單外面：選單打開、提示顯示的狀態也通過無障礙檢查（role=menu 底下只有選單項目）
  await waitForDocumentTitle(operator);
  const failed = await new AxeBuilder({ page: operator }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(failed.violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`))).toEqual([]);
  answer = 200;
  await item('登出').click();
  await operator.waitForURL((url) => url.pathname === '/login');
});

test('應用組合「資料列表」：勾選多筆、全選、批次操作與截圖', async () => {
  await operator.setViewportSize(OFFICIAL.view);
  // 照官方範例，每一列都有勾選框，不用切換
  await openList();
  await expect(operator.locator('[data-template="list"] [data-slot="checkbox"]')).toHaveCount(11);

  const all = operator.getByRole('checkbox', { name: '選取這一頁' });
  // 已選幾筆寫在分頁列左邊（dashboard-01 的「n of m row(s) selected.」），批次動作接在後面，有選的時候才出現（#1222）
  const bar = operator.getByRole('group', { name: '批次操作' });
  const one = operator.getByRole('checkbox', { name: '選取 信義路三段 120 號 5 樓' });
  const topBefore = (await operator.locator(TABLE_ROW).first().boundingBox())!.y;
  const headerBorder = () => all.evaluate((el) => ({ width: getComputedStyle(el).borderTopWidth, color: getComputedStyle(el).borderTopColor }));
  const borderBefore = await headerBorder();
  expect(parseFloat(borderBefore.width), '沒有勾選的表頭方塊要有邊框（#1635）').toBeGreaterThanOrEqual(1);
  expect(borderBefore.color).not.toBe('rgba(0, 0, 0, 0)');
  await one.click();
  // 點勾選框不進詳情；批次操作列出現時表格不往下跳
  expect(new URL(operator.url()).pathname).toBe(LIST);
  await expect(footer()).toContainText('已選 1 筆');
  await expect(all).toHaveAttribute('aria-checked', 'mixed');
  // 部分選取：表頭方塊的邊框和沒勾選時相同，邊界不消失（#1635）
  expect(await headerBorder()).toEqual(borderBefore);
  expect(Math.abs((await operator.locator(TABLE_ROW).first().boundingBox())!.y - topBefore)).toBeLessThanOrEqual(1);

  const found: Found = {};
  await gather(found, '截圖失敗', async () => (await fullPageShot(operator, SHOT('composition-list-select')), []));
  await baselineCheck(found, operator, 'composition-list-select');
  await gather(found, '共同量測', () => commonProblems(operator, OFFICIAL_LIST));
  await gather(found, '資料表', () => atWidths(operator, () => dataTableProblems(operator, OFFICIAL.table)));
  await gather(found, '鍵盤焦點', () => focusProblems(operator, ['thead [data-slot="checkbox"]', 'tbody [data-slot="checkbox"]', '[data-slot="batch-bar"] button']));
  expect(found).toEqual({});

  // 全選這一頁、換頁保留、篩選後看不到的拿掉
  await all.click();
  await expect(footer()).toContainText('已選 10 筆');
  await expect(all).toHaveAttribute('aria-checked', 'true');
  await operator.getByRole('button', { name: '下一頁' }).click();
  await expect(footer()).toContainText('已選 10 筆');
  await expect(all).toHaveAttribute('aria-checked', 'false');
  // 已選的筆數照官方只算符合目前條件的列
  await operator.getByRole('searchbox').fill('信義路');
  await expect(footer()).toContainText('已選 1 筆');

  // 批次動作只顯示這是示範
  await bar.getByRole('button', { name: '下載' }).click();
  await expect(footer()).toContainText('這是示範');
  // 鍵盤也能勾選；取消選取後焦點回到整頁勾選框
  await one.focus();
  await operator.keyboard.press('Space');
  await expect(one).toHaveAttribute('aria-checked', 'false');
  await operator.keyboard.press('Space');
  await bar.getByRole('button', { name: '取消選取' }).click();
  await expect(all).toBeFocused();
  await expect(bar).toHaveCount(0);
  // 每個分頁有自己的勾選：換到應收款項沒有已選的列
  await one.click();
  await expect(footer()).toContainText('已選 1 筆');
  await operator.getByRole('tab', { name: /應收款項/ }).click();
  await expect(footer()).toContainText('已選 0 筆');
  await expect(bar).toHaveCount(0);
});

// ---- 自我檢查：故意寫錯時，每個量測都抓得到。獨立的測試，用 expect.soft：一項沒抓到不擋住其他項，測試仍然失敗 ----

const openShell = (): Promise<void> => open(operator, SHELL, shellReady());
const setStyle = (selector: string, css: string, index = 0) =>
  operator.evaluate(([sel, text, i]) => (document.querySelectorAll<HTMLElement>(sel as string)[i as number].style.cssText += text as string), [selector, css, index] as const);
const clearStyle = (selector: string, index = 0) => operator.evaluate(([sel, i]) => document.querySelectorAll<HTMLElement>(sel as string)[i as number].removeAttribute('style'), [selector, index] as const);

test.describe('自我檢查', () => {
  test('文字大小、字重', async () => {
    await openShell();
    const title = '[data-slot="page-heading"] h1';
    expect.soft(await textSizeProblems(operator, OFFICIAL_SHELL), '正常的頁面不該有違規').toEqual([]);
    expect.soft(await fontWeightProblems(operator, OFFICIAL_SHELL), '正常的頁面不該有違規').toEqual([]);
    await setStyle(title, 'font-size:11px');
    expect.soft((await textSizeProblems(operator, OFFICIAL_SHELL)).length, '文字小於 12px 沒被抓到').toBeGreaterThan(0);
    await clearStyle(title);
    await setStyle(title, 'font-weight:700');
    expect.soft((await fontWeightProblems(operator, OFFICIAL_SHELL)).length, '字重 700 沒被抓到').toBeGreaterThan(0);
  });

  test('控制項尺寸與點擊目標', async () => {
    await openShell();
    // 內容區的預設按鈕：外框頁只有主要按鈕，所以放一個進去量
    const addButton = (height: number) =>
      operator.evaluate((h) => {
        const el = Object.assign(document.createElement('button'), { id: 'selfcheck-button', textContent: '示範按鈕' });
        el.dataset.size = 'default';
        el.setAttribute('style', `height:${h}px;width:80px;padding:0`);
        document.querySelector('[data-slot="shell-content"]')!.append(el);
      }, height);
    const removeButton = () => operator.evaluate(() => document.getElementById('selfcheck-button')?.remove());
    await addButton(OFFICIAL.control);
    expect.soft(await controlProblems(operator, OFFICIAL_SHELL), '高度照官方的預設按鈕不該有違規').toEqual([]);
    await removeButton();
    await addButton(OFFICIAL.control + 4);
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('預設按鈕')), '預設按鈕高度不對沒被抓到').toBe(true);
    await removeButton();

    const addTarget = (attrs: Record<string, string>) =>
      operator.evaluate((a) => {
        const el = document.createElement('button');
        el.id = 'tiny-target';
        el.textContent = a.label ?? 'x';
        for (const [k, v] of Object.entries(a)) if (k !== 'label') el.setAttribute(k, v);
        el.setAttribute('style', 'width:16px;height:16px;padding:0;font-size:13px;overflow:hidden');
        document.querySelector('[data-slot="shell-content"]')!.append(el);
      }, attrs);
    const removeTarget = () => operator.evaluate(() => document.getElementById('tiny-target')?.remove());
    const tiny = async () => (await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('點擊目標 16x16'));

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
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).filter((p) => p.includes('點擊目標 16x16')).length, '收合按鈕小於 24px 時，兩個都該被抓到').toBeGreaterThanOrEqual(2);
    await removeTarget();
    await trigger.evaluate((el) => el.removeAttribute('style'));

    // 單選鈕：點標籤也會選取，可點的區域算標籤；標籤至少 24px 見方才通過
    const addRadio = (labelCss: string | null) =>
      operator.evaluate((css) => {
        const box = document.createElement('div');
        box.id = 'selfcheck-radio';
        const radio = document.createElement('button');
        radio.setAttribute('role', 'radio');
        radio.setAttribute('aria-checked', 'false');
        radio.id = 'selfcheck-radio-control';
        radio.setAttribute('style', 'width:16px;height:16px;padding:0');
        box.append(radio);
        if (css !== null) {
          const label = document.createElement('label');
          label.htmlFor = radio.id;
          label.textContent = '選項';
          label.setAttribute('style', `display:flex;align-items:center;${css}`);
          box.append(label);
        }
        document.querySelector('[data-slot="shell-content"]')!.append(box);
      }, labelCss);
    const removeRadio = () => operator.evaluate(() => document.getElementById('selfcheck-radio')?.remove());
    await addRadio('height:20px;width:60px');
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('單選鈕的標籤')), '標籤只有 20px 高時沒被抓到').toBe(true);
    await removeRadio();
    await addRadio('height:24px;width:60px');
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('單選鈕') || p.includes('點擊目標 16x16')), '標籤 24px 高的單選鈕不該被抓').toBe(false);
    await removeRadio();
    await addRadio(null);
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('點擊目標 16x16')), '沒有標籤的 16px 單選鈕沒被抓到').toBe(true);
    await removeRadio();
  });

  test('頁首的垂直中線', async () => {
    await openShell();
    expect.soft(await headerAlignProblems(operator, OFFICIAL_SHELL), '正常的頁首不該有違規').toEqual([]);
    await setStyle('[data-slot="sidebar-trigger"]', 'transform:translateY(4px)');
    expect.soft((await headerAlignProblems(operator, OFFICIAL_SHELL)).length, '側欄開關偏離中線沒被抓到').toBeGreaterThan(0);
  });

  test('頁首的分隔線', async () => {
    await openShell();
    const line = OFFICIAL_SHELL.separator;
    expect.soft(await headerSeparatorProblems(operator, OFFICIAL_SHELL), '正常的頁首不該有違規').toEqual([]);
    await setStyle(line, 'height:30px');
    expect.soft((await headerSeparatorProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('1x16')), '分隔線高度不對沒被抓到').toBe(true);
    await clearStyle(line);
    await setStyle(line, 'transform:translateX(-60px)');
    expect.soft((await headerSeparatorProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('之間')), '分隔線不在中間沒被抓到').toBe(true);
    await clearStyle(line);
    await operator.evaluate((sel) => document.querySelector(sel)?.remove(), line);
    expect.soft(await headerSeparatorProblems(operator, OFFICIAL_SHELL), '少了分隔線沒被抓到').toEqual(['頁首沒有分隔線']);
  });

  test('外框（官方 sidebar-07 整頁）：四個部分與寬度', async () => {
    await openShell();
    expect.soft(await shellProblems(operator), '正常的外框不該有違規').toEqual([]);
    const has = async (needle: string) => (await shellProblems(operator)).some((p) => p.includes(needle));
    const part = (slot: string) => `[data-slot="${slot}"]`;
    await setStyle(part('shell-aside'), 'display:none');
    expect.soft(await has('沒有全部看得到'), '少了右欄沒被抓到').toBe(true);
    await clearStyle(part('shell-aside'));
    await setStyle(part('shell-header'), 'height:56px');
    expect.soft(await has('頁首高'), '頁首用舊的 56px 沒被抓到').toBe(true);
    await clearStyle(part('shell-header'));
    await setStyle(part('sidebar-container'), 'width:288px');
    expect.soft(await has('側欄寬'), '側欄用舊的 288px 沒被抓到').toBe(true);
    await clearStyle(part('sidebar-container'));
    await setStyle(part('shell-content'), 'margin-right:-80px;margin-left:80px');
    expect.soft(await has('互相重疊'), '內容區蓋到右欄沒被抓到').toBe(true);
    await clearStyle(part('shell-content'));
    await setStyle(part('sidebar-inset'), 'margin:8px');
    expect.soft(await has('沒有貼齊'), '內容區四周留白沒被抓到').toBe(true);
    await clearStyle(part('sidebar-inset'));
    await setStyle(part('sidebar-inset'), 'border-radius:14px');
    expect.soft(await has('浮動的卡片'), '內容區有圓角沒被抓到').toBe(true);
    await clearStyle(part('sidebar-inset'));
    // 後台外框沒有讓出位置：多一個側欄外框
    await operator.evaluate(() => document.body.append(Object.assign(document.createElement('div'), { hidden: true, innerHTML: '<div data-slot="sidebar-wrapper"></div>' })));
    expect.soft(await has('沒有讓出位置'), '兩層外框沒被抓到').toBe(true);
    expect.soft((await atWidths(operator, () => shellProblems(operator))).some((p) => p.startsWith('1280 寬')), '沒有在 1280 寬量').toBe(true);
  });

  test('官方原樣的頁：頁首左端、分隔線、主要按鈕、輸入框與圖示按鈕照官方的值', async () => {
    await openShell();
    expect.soft(await headerEdgeProblems(operator, OFFICIAL_SHELL), '正常的頁首不該有違規').toEqual([]);
    expect.soft(await headerSeparatorProblems(operator, OFFICIAL_SHELL), '正常的頁首不該有違規').toEqual([]);
    expect.soft(await controlProblems(operator, OFFICIAL_SHELL), '正常的外框不該有違規').toEqual([]);
    await setStyle('[data-slot="shell-header"] > div', 'padding-left:24px');
    expect.soft((await headerEdgeProblems(operator, OFFICIAL_SHELL)).length, '頁首左端離邊緣不對沒被抓到').toBeGreaterThan(0);
    await clearStyle('[data-slot="shell-header"] > div');
    await setStyle('[data-slot="page-heading"] button', 'height:40px');
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('應為 32px')), '主要按鈕用舊的 40px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="page-heading"] button');

    await openList();
    expect.soft(await controlProblems(operator, OFFICIAL_LIST), '正常的資料列表不該有違規').toEqual([]);
    await setStyle('[data-slot="filter-bar"] input', 'height:36px');
    expect.soft((await controlProblems(operator, OFFICIAL_LIST)).some((p) => p.includes('應為 32px')), '搜尋框用舊的 36px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="filter-bar"] input');
    await setStyle('[data-slot="list-footer"] [data-official] button[data-size="icon"]', 'width:36px;height:36px');
    expect.soft((await controlProblems(operator, OFFICIAL_LIST)).some((p) => p.includes('只有圖示')), '分頁按鈕用舊的 36px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="list-footer"] [data-official] button[data-size="icon"]');
    await setStyle('[data-slot="filter-bar"] [data-official] :is(a, button)[data-variant="default"]', 'height:40px');
    expect.soft((await controlProblems(operator, OFFICIAL_LIST)).some((p) => p.includes('主要按鈕高')), '工具列的主要按鈕高度不對沒被抓到').toBe(true);
  });

  test('官方原樣的頁：每個元素的尺寸和官方頁相同', async () => {
    const has = async (needle: string) => (await officialPartProblems(operator, OFFICIAL_LIST_PARTS)).some((p) => p.includes(needle));
    await openList();
    expect.soft(await officialPartProblems(operator, OFFICIAL_LIST_PARTS), '正常的資料列表不該有違規').toEqual([]);
    for (const [selector, css, needle, why] of [
      ['html', 'font-size:14px', '根字級 14px', '根字級用後台的 14px'],
      ['[data-slot="sidebar-group-label"]', 'font-size:13px', '選單群組標題：字級', '群組標題用舊的 13px'],
      ['thead th[data-kind]', 'font-weight:600', '表頭格：字重', '表頭用舊的 600'],
      ['tbody td[data-kind="date"]', 'padding:0 12px', '資料格：內距', '儲存格用舊的內距'],
      ['[data-slot="shell-header"]', 'height:49px', '頁首：高', '頁首用舊的 49px'],
      ['[data-slot="filter-bar"] [data-facet]', 'font-size:12.8px', '篩選按鈕：字級', '小按鈕用舊的 12.8px'],
      ['[data-slot="sidebar-content"] [data-slot="sidebar-menu-button"]:not([data-active="true"])', 'border-radius:8px', '選單項目：圓角', '選單項目用舊的圓角'],
    ] as const) {
      await setStyle(selector, css);
      expect.soft(await has(needle), `${why}沒被抓到`).toBe(true);
      await clearStyle(selector);
    }
    // 滑鼠停留的對比與手機寬度的右緣：改回原本的錯，要抓得到
    expect.soft(await hoverContrastProblems(operator), '正常的按鈕不該有違規').toEqual([]);
    await setStyle('[data-slot="filter-bar"] [data-official] :is(a, button)[data-variant="default"]', 'background-color:rgb(126, 136, 219)');
    expect.soft((await hoverContrastProblems(operator)).length, '停留時對比 3.27 沒被抓到').toBe(1);
    await clearStyle('[data-slot="filter-bar"] [data-official] :is(a, button)[data-variant="default"]');
    await operator.setViewportSize({ width: 390, height: 900 });
    expect.soft(await narrowEdgeProblems(operator), '正常的手機寬度不該有違規').toEqual([]);
    await setStyle('[data-slot="filter-bar"] [data-official] :is(a, button)[data-variant="default"]', 'margin-right:-11px');
    expect.soft((await narrowEdgeProblems(operator)).some((p) => p.includes('凸出')), '按鈕凸出 11px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="filter-bar"] [data-official] :is(a, button)[data-variant="default"]');
    await operator.setViewportSize(OFFICIAL.view);
    expect.soft(await officialPartProblems(operator, [{ name: '不存在', selector: '[data-slot="nope"]' }]), '找不到的元素沒被抓到').toEqual([expect.stringContaining('找不到')]);
    // 官方的根字級只在官方原樣的頁，還沒換的頁（品牌色設定）維持 14px
    await open(operator, `${BASE}/tokens`, () => operator.getByRole('heading', { level: 2, name: '品牌色' }).waitFor());
    expect.soft(await operator.evaluate(() => getComputedStyle(document.documentElement).fontSize), '還沒換的頁的根字級變了').toBe('14px');
  });

  test('內部文字、溢出、axe', async () => {
    await openShell();
    await operator.evaluate(() => {
      const p = document.createElement('p');
      p.id = 'leak';
      p.textContent = '見 src/lib/x.ts';
      p.title = '檢查 G12';
      document.querySelector('[data-slot="shell-content"]')!.append(p);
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
      document.querySelector('[data-slot="shell-content"]')!.append(img);
    });
    const axe = await axeProblems(operator);
    expect.soft(axe.length, 'axe 違規沒被抓到').toBeGreaterThan(0);
    expect.soft(axe.some((line) => line.includes('axe:image-alt') && line.includes('#noalt')), 'axe 的結果要寫出元素的選擇器').toBe(true);
  });

  test('標題三級：頁面標題大於區塊標題、區塊標題同級並大於內文', async () => {
    await openShell();
    // 外框頁沒有區塊標題（h2）：放兩個正常的，再逐項寫錯
    await operator.evaluate(() => {
      for (const text of ['第一個區塊', '第二個區塊']) {
        const h2 = Object.assign(document.createElement('h2'), { textContent: text });
        h2.style.cssText = 'font-size:16px;font-weight:600';
        document.querySelector('[data-slot="shell-content"]')!.append(h2);
      }
    });
    const problems = () => headingProblems(operator, OFFICIAL_SHELL);
    expect.soft(await problems(), '正常的標題不該有違規').toEqual([]);
    const found = async (needle: string) => (await problems()).some((p) => p.includes(needle));
    const second = '[data-slot="shell-content"] h2:last-of-type';
    const title = '[data-slot="page-heading"] h1';

    await setStyle(second, 'font-size:18px');
    expect.soft(await found('不一致'), '一個區塊標題字級不同沒被抓到').toBe(true);
    await setStyle(second, 'font-size:16px;font-weight:400');
    expect.soft(await found('不一致'), '一個區塊標題字重不同沒被抓到').toBe(true);
    await setStyle(second, 'font-weight:600');
    await setStyle(title, 'font-size:16px');
    expect.soft(await found('頁面標題'), '頁面標題不大於區塊標題沒被抓到').toBe(true);
    await clearStyle(title);
    await setStyle(title, 'font-weight:400');
    expect.soft(await found('字重'), '頁面標題字重低於區塊標題沒被抓到').toBe(true);
    await clearStyle(title);
    await operator.evaluate(() => document.querySelectorAll<HTMLElement>('h2').forEach((h) => (h.style.fontSize = '14px')));
    expect.soft(await found('不大於內文'), '區塊標題不大於內文沒被抓到').toBe(true);
  });

  test('資料表：高度、分隔線、對齊、格式、連結、溢出', async () => {
    await openList();
    expect.soft(await dataTableProblems(operator, OFFICIAL.table), '正常的資料表不該有違規').toEqual([]);
    /** 改壞一個地方，確認抓得到，再改回來。 */
    const broken = async (selector: string, css: string, needle: string) => {
      await setStyle(selector, css);
      expect.soft((await dataTableProblems(operator, OFFICIAL.table)).some((p) => p.includes(needle)), `${selector} 改成 ${css} 沒被抓到`).toBe(true);
      await clearStyle(selector);
    };
    // 舊頁的 44px 列高套在官方原樣的表格上會報錯
    expect.soft((await dataTableProblems(operator, { ...OFFICIAL.table, row: 44 })).some((p) => p.includes('應為 44px')), '官方的 49px 列被當成 44px 也不報錯').toBe(true);
    const cell = (kind: string) => `${TABLE_ROW} td[data-kind="${kind}"]`;
    await broken(`${TABLE_ROW} td`, 'height:90px', '應為 49px');
    await broken('thead th[data-kind]', 'height:70px', '應為 40px');
    await broken(TABLE_ROW, 'border-bottom-width:0', '分隔線');
    await broken(`${cell('amount')} > *`, 'text-align:left', '「月租金」欄');
    // 合約預設只顯示物件、狀態、月租金、更新日期（顯示欄位選單），沒有一般文字欄；用狀態欄確認欄名與內容錯開抓得到
    await broken(cell('status'), 'padding-left:40px', '「狀態」欄');
    await broken(`${cell('amount')} > *`, 'font-variant-numeric:normal', '等寬數字');
    await broken('[data-template="list"] [data-slot="table"]', 'min-width:3000px', '表格比容器寬');
    await broken(`${TABLE_ROW} a`, 'position:relative', '點到的不是');
    await broken(`${TABLE_ROW} [data-slot="dropdown-menu-trigger"]`, 'pointer-events:none', '「⋯」點不到');
    await broken('[data-template="list"] [data-slot="filter-bar"]', 'padding-left:9px', '工具列左緣');
    await broken('[data-template="list"] [data-slot="filter-bar"]', 'padding-right:16px', '工具列右緣');
    const wrongText = async (selector: string, text: string, needle: string) => {
      const el = operator.locator(selector).first();
      const original = (await el.textContent()) ?? '';
      const write = (value: string) => el.evaluate((node, v) => { node.textContent = v; }, value);
      await write(text);
      expect.soft((await dataTableProblems(operator, OFFICIAL.table)).some((p) => p.includes(needle)), `「${text}」沒被抓到`).toBe(true);
      await write(original);
    };
    await wrongText(`${cell('date')} time`, '2026/12/19', '日期格式');
    await wrongText(`${cell('amount')} > *`, '25000 元', '千分位');
    expect.soft(await dataTableProblems(operator, OFFICIAL.table), '改回來之後不該有違規').toEqual([]);

    // 一頁 50 筆：畫面上方與下方的列點不到時，都要抓得到；量完停在原來的捲動位置
    await openList();
    await operator.getByRole('tab', { name: /應收款項/ }).click();
    await operator.getByRole('combobox', { name: '每頁筆數' }).click();
    await operator.getByRole('option', { name: '50' }).click();
    await expect(operator.locator(TABLE_ROW)).toHaveCount(50);
    const scrollTops = () => operator.evaluate(() => Array.from(document.querySelectorAll('[data-scroll-region="workspace"]')).map((el) => el.scrollTop));
    const scrolledTo = await scrollTops();
    expect.soft(await dataTableProblems(operator, OFFICIAL.table), '正常的 50 筆不該有違規').toEqual([]);
    expect.soft(await scrollTops(), '量完沒有捲回原位').toEqual(scrolledTo);
    for (const index of [0, 24, 49]) {
      const link = operator.locator(TABLE_ROW).nth(index).locator('a');
      await link.evaluate((el) => el.setAttribute('style', 'pointer-events:none'));
      expect.soft(await dataTableProblems(operator, OFFICIAL.table), `第 ${index + 1} 列點不到沒被抓到`).toEqual([`第 ${index + 1} 列的右邊點到的不是這一列的連結`]);
      await link.evaluate((el) => el.removeAttribute('style'));
    }
  });

  test('四種狀態與主要動作', async () => {
    await openList();
    expect.soft(await listStateProblems(operator, 'normal'), '平常的頁面不該有違規').toEqual([]);
    expect.soft(await primaryProblems(operator, OFFICIAL_LIST), '平常的頁面不該有違規').toEqual([]);
    expect.soft((await primaryProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('不在')), '主要動作在工具列卻當成標題列也不報錯').toBe(true);
    // 平常的頁面當成別的狀態來量，每一種都要抓得到
    for (const state of ['loading', 'error', 'empty'] as const) expect.soft((await listStateProblems(operator, state)).length, `沒有「${state}」的內容沒被抓到`).toBeGreaterThan(0);
    await operator.locator('[data-slot="filter-bar"] input').evaluate((el) => { (el as HTMLInputElement).disabled = true; });
    expect.soft(await listStateProblems(operator, 'normal'), '搜尋框被停用沒被抓到').toEqual(['搜尋與篩選不該停用']);
    await operator.evaluate(() => {
      const extra = document.createElement('button');
      extra.dataset.variant = 'default';
      extra.textContent = '多出來的';
      document.querySelector('[data-slot="list-footer"]')!.append(extra);
    });
    expect.soft((await primaryProblems(operator, OFFICIAL_LIST)).length, '第二個主要動作沒被抓到').toBe(2);

    await openList('state=loading');
    await operator.locator('[data-facet]').first().evaluate((el) => { (el as HTMLButtonElement).disabled = false; });
    expect.soft(await listStateProblems(operator, 'loading'), '載入中時篩選沒有停用沒被抓到').toEqual(['搜尋與篩選應該停用']);

    await openShell();
    expect.soft(await shellStateProblems(operator, 'normal'), '平常的外框不該有違規').toEqual([]);
    for (const state of ['loading', 'error', 'empty'] as const) expect.soft((await shellStateProblems(operator, state)).length, `外框沒有「${state}」的內容沒被抓到`).toBeGreaterThan(0);
  });

  test('同一個狀態同一種顏色、鍵盤焦點看得見', async () => {
    await openList();
    expect.soft(statusColorProblems(await statusColors(operator)), '正常的頁面不該有違規').toEqual([]);
    const badges = operator.locator('[data-slot="badge"][data-tone]');
    const label = (await badges.allTextContents()).find((text, i, list) => list.indexOf(text) !== i) ?? '';
    expect.soft(label, '這一頁沒有重複的狀態（自我檢查的前提）').not.toBe('');
    await badges.filter({ hasText: label }).first().evaluate((el) => { el.style.color = '#ff0000'; });
    expect.soft(statusColorProblems(await statusColors(operator)).length, '同一個狀態兩種顏色沒被抓到').toBe(1);

    expect.soft(await focusProblems(operator, TABLE_CONTROLS), '正常的控制項不該有違規').toEqual([]);
    expect.soft((await focusProblems(operator, ['[data-slot="page-heading"]'])).length, '不能聚焦沒被抓到').toBe(1);
    await operator.addStyleTag({ content: '*, *::before, *::after { box-shadow: none !important; outline: none !important; }' });
    expect.soft((await focusProblems(operator, TABLE_CONTROLS)).length, '焦點看不見沒被抓到').toBe(TABLE_CONTROLS.length);
  });

  test('截圖比對：樣式改了抓得到，沒有基準會失敗，開發機不比對', async () => {
    await openShell();
    const file = 'selfcheck-baseline.png';
    const path = test.info().snapshotPath(file);
    mkdirSync(dirname(path), { recursive: true });
    const failure = async (buffer: Buffer): Promise<string> => compareToSnapshot(buffer, file).then(() => '', (error: Error) => error.message.split('\n')[0]);
    try {
      const before = await toCssScale(operator, await pageShot(operator));
      writeFileSync(path, before);
      expect.soft(await failure(before), '同一張圖比對不該有差異').toBe('');
      // 改一個元素的樣式：標題放大、變紅。比對必須抓得到
      await setStyle('[data-slot="page-heading"] h1', 'font-size:28px;color:#ff0000');
      expect.soft(await failure(await toCssScale(operator, await pageShot(operator))), '樣式改了沒被抓到').not.toBe('');
    } finally {
      rmSync(path, { force: true });
    }
    // Linux 沒有基準：失敗並指出哪一頁
    const missing = await checkBaseline(operator, test.info(), 'reui', 'selfcheck-no-such-page', { platform: 'linux' });
    expect.soft(missing.length, '沒有基準沒有失敗').toBe(1);
    expect.soft(missing[0] ?? '', '訊息要說出哪一頁').toContain('reui/selfcheck-no-such-page');
    // 非 Linux：不比對、不算通過（留下 baseline-skipped）
    const before = test.info().annotations.length;
    expect.soft(await checkBaseline(operator, test.info(), 'reui', 'selfcheck-no-such-page', { platform: 'darwin' })).toEqual([]);
    expect.soft(test.info().annotations.slice(before).some((a) => a.type === 'baseline-skipped'), '開發機沒有留下略過的記錄').toBe(true);
    rmSync('e2e/screenshots/design-system-baseline-reui-selfcheck-no-such-page.png', { force: true });
  });
});
