import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import AxeBuilder from '@axe-core/playwright';
import { infoLayoutProblems } from '../helpers/info-layout';
import { checkBaseline, compareToSnapshot, pageShot, toCssScale } from '../helpers/visual-baseline';
import { copyHitsIn } from '../../src/lib/ui-copy/check';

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
/** 表格內預設按鈕的高度：寬鬆 36px、緊密 28px。 */
const DENSITY_BUTTON = { comfortable: 36, compact: 28 } as const;
/** 版面尺寸的容許誤差：表格列的邊線算進列高時差 1px。 */
const TOLERANCE = 1;

/**
 * 應用組合的 ReUI 版（#1222）：外框照 shadcn/ui 官方的 Dashboard 範例，資料列表照 Tasks 範例。
 * 依據：使用者 2026-12-22「既然找了框架就直接用」、2026-12-23「看起來後台和你的範例不一樣」：以給使用者看的官方範例圖為準，肉眼看起來要一樣。
 * 下面的數字是官方範例圖（new-york-v4，1334 寬、2 倍）逐項量到的 CSS 像素，和 b37b8de 的原始碼核對過；每個值後面寫它在官方程式的出處。
 * 2026-12-23 之前用的是 radix-nova 的值（頁首 48、側欄 288 的浮動卡片、按鈕 28 與 32、分頁籤列 32），比範例圖小一級。
 * 舊值（照展示站其他頁的 ReUI 尺寸）是頁首 56、頁首主要按鈕 40、預設按鈕與輸入框 36、資料列 44、文字最小 13、字重只有 400 與 600、工具列左緣對齊表頭文字（差 0）。
 */
const OFFICIAL = {
  /** 根字級：官方元件的 rem 以它為準。 */
  root: 16,
  /** 最小的字：群組標題與標籤的 text-xs。 */
  minText: 12,
  /** 字重：一般 400、font-medium 500、組織名稱的 font-semibold 600。 */
  weights: ['400', '500', '600'],
  /** 比對與截圖用的視窗：和官方範例圖同寬。 */
  view: { width: 1334, height: 900 },
  /** 預設按鈕與下拉選單：h-9。 */
  control: 36,
  /** 頁首高：page.tsx 的 --header-height，spacing×12 加 1px 底線。 */
  header: 49,
  /** 頁首的主要按鈕：site-header.tsx 的 size="sm" 加 h-7。 */
  primaryButton: 28,
  /** 工具列的主要按鈕：Tasks 的 Add Task，size="sm" 是 h-8。 */
  toolbarButton: 32,
  /** 頁首左端的標題與右端的按鈕離邊緣都是 24（px-6）。site-header.tsx。 */
  headerEdge: { left: 24, right: 24 },
  /** 只有圖示的按鈕：資料表分頁列的 size-8。 */
  icon: 32,
  /** 輸入框：Tasks 的搜尋框 h-8。 */
  input: 32,
  /** 側欄寬：page.tsx 的 --sidebar-width，spacing×64。含和內容區之間的 1px 線。 */
  sidebar: 256,
  /** 右欄寬：官方沒有右欄，是這一頁加的（--aside-width）。 */
  aside: 320,
  table: {
    /** 表頭：TableHead 的 h-10。 */
    head: 40,
    /** 資料列：列尾「⋯」按鈕（size-8）加儲存格上下 p-2 與 1px 分隔線（data-table-row-actions.tsx）。 */
    row: 49,
    /** 工具列左緣到第一欄（勾選框）：表格的 1px 外框加表頭的 px-2。 */
    barToText: 9,
    /** 分頁列的內側右緣比工具列右緣往內：分頁列的 px-2（data-table-pagination.tsx）。 */
    footerInset: 8,
    /** 欄名與內容：官方的排序按鈕是 -ml-3 加 px-2.5，欄名比內容往左 2px；容許 0.5px。 */
    align: 2.5,
  },
} as const;

/** 一個元素要量的值。寬只在官方是固定寬時寫；沒寫的不量。單位 px，字重是數字，內距照 CSS 的寫法。 */
interface PartSize {
  name: string;
  selector: string;
  w?: number;
  h?: number;
  font?: number;
  weight?: number;
  pad?: string;
  gap?: number;
  radius?: number;
}
/** 外框的元素：兩頁都有。值取自官方範例圖（Dashboard）與 b37b8de 的原始碼。側欄的內容寬 255：256 扣掉 1px 的線。 */
const OFFICIAL_SHELL_PARTS: readonly PartSize[] = [
  { name: '側欄', selector: '[data-slot="sidebar-container"]', w: 256, pad: '0px' },
  { name: '工作區（貼齊，沒有圓角）', selector: '[data-slot="sidebar-inset"]', radius: 0 },
  { name: '品牌列', selector: '[data-slot="sidebar-header"]', w: 255, h: 49, pad: '8px' },
  { name: '組織名稱的按鈕', selector: '[data-slot="sidebar-header"] [data-slot="sidebar-menu-button"]', w: 239, h: 32, pad: '6px', gap: 8, radius: 8 },
  { name: '組織名稱', selector: '[data-slot="sidebar-header"] [data-slot="sidebar-menu-button"] span', font: 16, weight: 600 },
  { name: '選單群組', selector: '[data-slot="sidebar-group"]', w: 255, pad: '8px' },
  { name: '選單群組標題', selector: '[data-slot="sidebar-group-label"]', w: 239, h: 32, font: 12, weight: 500, pad: '0px 8px', radius: 8 },
  { name: '選單項目之間', selector: '[data-slot="sidebar-content"] [data-slot="sidebar-menu"]', gap: 4 },
  { name: '選單項目', selector: '[data-slot="sidebar-content"] [data-slot="sidebar-menu-button"]:not([data-active="true"])', w: 239, h: 32, font: 14, weight: 400, pad: '8px', gap: 8, radius: 8 },
  { name: '選單圖示', selector: '[data-slot="sidebar-content"] [data-slot="sidebar-menu-button"] svg', w: 16, h: 16 },
  { name: '使用者', selector: '[data-slot="sidebar-footer"] button', w: 239, h: 48, font: 14, weight: 400, pad: '8px', gap: 8, radius: 8 },
  { name: '頁首', selector: '[data-slot="shell-header"]', h: 49 },
  { name: '頁首標題', selector: '[data-slot="shell-header"] h1', h: 24, font: 16, weight: 500 },
];
/** 資料列表的元素：標題、工具列、表格、分頁列照 Tasks 範例圖，分頁籤照 Dashboard 範例圖。 */
const OFFICIAL_LIST_PARTS: readonly PartSize[] = [
  ...OFFICIAL_SHELL_PARTS,
  { name: '表格上方的標題', selector: '[data-slot="list-heading"] h2', h: 32, font: 24, weight: 600 },
  { name: '標題下的說明', selector: '[data-slot="list-heading"] p', h: 24, font: 16, weight: 400 },
  { name: '分頁籤列', selector: '[data-slot="tabs-list"]', h: 36, pad: '3px', radius: 10 },
  { name: '選中的分頁籤', selector: '[data-slot="tabs-trigger"][data-state="active"]', h: 29, font: 14, weight: 500, pad: '4px 8px', gap: 6, radius: 8 },
  { name: '未選的分頁籤', selector: '[data-slot="tabs-trigger"][data-state="inactive"]', h: 29, font: 14, weight: 500, pad: '4px 8px', gap: 6, radius: 8 },
  { name: '分頁籤的筆數', selector: '[data-slot="tabs-trigger"] [data-slot="badge"]', h: 20, font: 12, weight: 500, pad: '2px 4px' },
  { name: '搜尋框', selector: '[data-slot="filter-bar"] input', w: 250, h: 32, font: 14, weight: 400, pad: '4px 12px', radius: 8 },
  { name: '篩選按鈕', selector: '[data-slot="filter-bar"] [data-facet]', h: 32, font: 14, weight: 500, pad: '0px 10px', gap: 6, radius: 8 },
  { name: '顯示欄位', selector: '[data-slot="filter-bar"] .cn-button-variant-outline:not([data-facet])', h: 32, font: 14, weight: 500, pad: '0px 10px', gap: 6, radius: 8 },
  { name: '主要按鈕', selector: '[data-slot="filter-bar"] .cn-button-variant-default', h: 32, font: 14, weight: 500, pad: '0px 12px', gap: 6, radius: 8 },
  { name: '表格外框', selector: '[data-slot="tabs-content"] .rounded-md.border:has(table)', radius: 8 },
  { name: '表頭格', selector: 'thead th[data-kind]', h: 40, font: 14, weight: 500, pad: '0px 8px' },
  { name: '勾選框', selector: 'tbody [data-slot="checkbox"]', w: 16, h: 16, radius: 4 },
  { name: '資料格', selector: 'tbody td[data-kind="date"]', h: 49, font: 14, weight: 400, pad: '8px' },
  { name: '物件名稱', selector: 'tbody td[data-kind="title"] a', font: 14, weight: 500, pad: '0px' },
  { name: '狀態標籤', selector: 'tbody [data-slot="badge"]', h: 22, font: 12, weight: 500, radius: 8 },
  { name: '列尾的「⋯」', selector: 'tbody [data-slot="dropdown-menu-trigger"]', w: 32, h: 32, radius: 8 },
  { name: '已選幾筆', selector: '[data-slot="list-footer"] [role="status"]', font: 14, weight: 400 },
  { name: '每頁筆數的名稱', selector: '[data-slot="list-footer"] [data-slot="label"]', font: 14, weight: 500, gap: 8 },
  { name: '每頁筆數的選單', selector: '[data-slot="list-footer"] [data-slot="select-trigger"]', w: 70, h: 36, font: 14, weight: 400, pad: '8px 12px', gap: 8, radius: 8 },
  { name: '換頁按鈕', selector: '[data-slot="list-footer"] .cn-button-size-icon', w: 32, h: 32, radius: 8 },
];
/** 外框示範的內容：官方的 Card。 */
const OFFICIAL_CARD_PARTS: readonly PartSize[] = [
  ...OFFICIAL_SHELL_PARTS,
  { name: '卡片', selector: '[data-slot="shell-content"] [data-slot="card"]', font: 14, pad: '24px 0px', gap: 24, radius: 14 },
  { name: '卡片標題', selector: '[data-slot="shell-content"] [data-slot="card-title"]', h: 16, font: 16, weight: 600 },
  { name: '卡片內容', selector: '[data-slot="shell-content"] [data-slot="card-content"]', font: 14, weight: 400, pad: '0px 24px' },
  { name: '主要按鈕', selector: '[data-slot="shell-header"] .cn-button-variant-default', h: 28, font: 14, weight: 500, pad: '0px 10px', gap: 6, radius: 8 },
];

/** 頁首與控制項的量測基準：展示站其他頁用 ReUI 尺寸，應用組合的 ReUI 版用官方原樣（OFFICIAL）。 */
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
  /** 頁首左右兩端到邊緣的距離。沒寫時左右相等。 */
  edge?: { left: number; right: number };
  icon: number;
  input: number;
  /** 預設按鈕、下拉選單、輸入群組的高。 */
  control: number;
  /** 最小的字與允許的字重。 */
  minText: number;
  weights: readonly string[];
  /** 桌面的頁首只有標題與按鈕，沒有側欄開關與分隔線（官方範例圖）。 */
  plain?: boolean;
  /** 這一頁最大的標題。沒寫時是 h1。資料列表照 Tasks：頁首的 h1 寫選單名稱，最大的標題在表格上方。 */
  title?: string;
  /** 標題三級拿哪裡的字級當內文。沒寫時是卡片內容，沒有卡片時是內容區。 */
  body?: string;
}
const REUI_FRAME: Frame = {
  header: '[data-slot="page-header"]',
  name: '[data-slot="page-name"]',
  separator: '[data-slot="page-header"] > [data-slot="separator"]',
  primaryIn: '[data-slot="page-header"]',
  primaryButton: HEADER_BUTTON,
  icon: CONTROL,
  input: CONTROL,
  control: CONTROL,
  minText: MIN_TEXT,
  weights: WEIGHTS,
};
const OFFICIAL_SHELL: Frame = {
  header: '[data-slot="shell-header"]',
  name: '[data-slot="shell-header"] h1',
  separator: '[data-slot="shell-header"] [data-slot="separator"]',
  primaryIn: '[data-slot="shell-header"]',
  primaryButton: OFFICIAL.primaryButton,
  edge: OFFICIAL.headerEdge,
  plain: true,
  icon: OFFICIAL.icon,
  input: OFFICIAL.input,
  control: OFFICIAL.control,
  minText: OFFICIAL.minText,
  weights: OFFICIAL.weights,
  body: '[data-slot="card-content"], [data-slot="tabs-content"]',
};
/** 資料列表：主要動作照 Tasks 在工具列右端。 */
const OFFICIAL_LIST: Frame = { ...OFFICIAL_SHELL, primaryIn: '[data-slot="filter-bar"]', primaryButton: OFFICIAL.toolbarButton, title: '[data-slot="list-heading"] h2' };

/** 資料表的量測基準。barToText：工具列左緣到第一欄表頭文字；footerInset：分頁列內側右緣比工具列內側右緣往內多少；align：欄名與內容的左緣（金額欄是右緣）最多差多少。 */
interface TableSpec {
  head: number;
  row: number;
  barToText: number;
  footerInset: number;
  align: number;
}
/** 版型示範（templates/list）的資料表：ReUI 尺寸，工具列、表格文字、分頁列的左右緣同一條線；欄名與內容差 1.5px 內（按鈕有 1px 的透明邊框）。 */
const REUI_TABLE: TableSpec = { head: HEAD_ROW, row: ROW.comfortable, barToText: 0, footerInset: 0, align: TOLERANCE + 0.5 };

let context: BrowserContext;
let operator: Page;

const operatorContext = (browser: Browser): Promise<BrowserContext> => newUserContext(browser, { deviceScaleFactor: 2 });

// ---- 量測函式：各自回傳違規說明，沒有違規回傳空陣列 ----

/** 可見文字小於最小字級（frame.minText：展示站 13px，官方原樣 12px）。用 computed 值，總覽縮小顯示的範例也照未縮放的值判斷。 */
function textSizeProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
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

/** 可見文字的字重不在允許的範圍（frame.weights：展示站 400、600，官方原樣多一個 500）。 */
function fontWeightProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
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
 * 只有圖示的按鈕與輸入框照 frame（ReUI 尺寸 36px，官方原樣 32px）、點擊目標至少 24px。縮放預覽（inert）與密度區塊（另有列高的量測）不量。
 */
function controlProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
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
      const mainButtons = Array.from(area.querySelectorAll<HTMLElement>('.cn-button-variant-default')).filter(visible);
      for (const el of mainButtons) {
        if (!near(el.offsetHeight, f.primaryButton)) out.push(`主要按鈕高 ${el.offsetHeight}px，應為 ${f.primaryButton}px：${name(el)}`);
        if (header.contains(el) && header.offsetHeight < el.offsetHeight + 16) out.push(`頁首列高 ${header.offsetHeight}px，容不下 ${el.offsetHeight}px 的按鈕加上下各 8px 留白`);
      }
      const live = (el: Element) => !el.closest('[inert], nextjs-portal');
      const inDensity = (el: Element) => Boolean(el.closest('[data-density]'));
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.cn-button-size-default')).filter((b) => visible(b) && live(b) && !area.contains(b) && !inDensity(b))) {
        if (!near(el.offsetHeight, control)) out.push(`預設按鈕高 ${el.offsetHeight}px，應為 ${control}px：${name(el)}`);
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('.cn-button-size-icon')).filter((b) => visible(b) && live(b))) {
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

/** 表格的表頭 40px、資料列依密度（寬鬆 44px、緊密 36px）。density 是目前的密度；只量沒有被縮放預覽包住的表格。 */
function tableRowProblems(page: Page, density: 'comfortable' | 'compact'): Promise<string[]> {
  return page.evaluate(
    ([head, rows, buttons, tolerance, mode]) => {
      const out: string[] = [];
      const want = rows[mode as 'comfortable' | 'compact'];
      const wantButton = buttons[mode as 'comfortable' | 'compact'];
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
      for (const button of Array.from(document.querySelectorAll<HTMLElement>('[data-density] table .cn-button-size-default')).filter((b) => b.getBoundingClientRect().width > 1)) {
        if (Math.abs(button.offsetHeight - wantButton) > tolerance) out.push(`${mode === 'compact' ? '緊密' : '寬鬆'}的表格內按鈕高 ${button.offsetHeight}px，應為 ${wantButton}px：「${(button.textContent ?? '').trim().slice(0, 8)}」`);
      }
      return out;
    },
    [HEAD_ROW, ROW, DENSITY_BUTTON, TOLERANCE, density] as const,
  );
}

/**
 * 資料表（#1222）：表頭與資料列的高度照 spec（版型示範 40／44px，應用組合照官方 40／49px）、列底下有分隔線；沒有橫向捲動；欄位名稱和內容同一邊對齊（金額靠右，其他靠左）；
 * 日期一律 YYYY-MM-DD，金額有千分位與「元」，兩種都用等寬數字；每列只有一個連結，點這一列最右邊也是點到它。
 * 最後一項每一列都先捲進畫面再量：畫面外的點 elementFromPoint 一律回傳 null，不能當成點不到（一頁 50 筆時頁面停在底部，前 33 列在畫面上方）。量完捲回原位。
 */
function dataTableProblems(page: Page, spec: TableSpec = REUI_TABLE): Promise<string[]> {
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
 * 每頁至多一個主要動作，而且在 frame.primaryIn（示範預覽 inert 裡的不算）。展示站其他頁在頁首；
 * 應用組合的資料列表照官方 Tasks 在工具列右端（使用者 2026-12-22 的決定，和後台列表「主要動作在頁首」的規則不同）。
 */
function primaryProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
  return page.evaluate((where) => {
    const shown = Array.from(document.querySelectorAll<HTMLElement>('[data-template] .cn-button-variant-default')).filter((el) => el.getBoundingClientRect().width > 1 && !el.closest('[inert]'));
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
  const found = await page.evaluate(() => ({
    lines: document.body.innerText.split('\n'),
    titles: Array.from(document.querySelectorAll('[title]')).map((el) => el.getAttribute('title') ?? ''),
  }));
  return [
    ...found.lines.flatMap((line) => copyHitsIn(line, [], 'internal').map((h) => `畫面文字：${line.slice(0, 60)}（${h.match}）`)),
    ...found.titles.flatMap((title) => copyHitsIn(title, [], 'internal').map((h) => `title：${title.slice(0, 60)}（${h.match}）`)),
  ];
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
function headingProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
  return page.evaluate(([bodySelector, titleSelector]) => {
    const out: string[] = [];
    const counted = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert], [data-slot="specimen"], nextjs-portal');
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
  }, [frame.body ?? '[data-slot="card-content"]', frame.title ?? 'h1'] as const);
}

/**
 * 官方原樣的頁（#1222）：每個元素的寬、高、字級、字重、內距、間距、圓角等於官方頁量到的值，根字級是 16px。
 * 同一種元素有很多個時量第一個看得到的；找不到也算違規。給 report 時把量到的值印在測試輸出，審閱時拿來和官方的值並排（CI 的 usability 工作）。
 */
async function officialPartProblems(page: Page, parts: readonly PartSize[], report?: string): Promise<string[]> {
  const { problems, rows } = await page.evaluate(
    ([list, root, tolerance]) => {
      const out: string[] = [];
      const measured: string[] = [];
      const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
      if (rootSize !== root) out.push(`根字級 ${rootSize}px，應為 ${root}px`);
      for (const part of list) {
        const el = Array.from(document.querySelectorAll<HTMLElement>(part.selector)).find((e) => e.getBoundingClientRect().width > 1);
        if (!el) {
          out.push(`${part.name}：找不到（${part.selector}）`);
          continue;
        }
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        measured.push(
          [part.name, `${rect.width}x${rect.height}`, style.fontSize, style.fontWeight, style.padding, style.columnGap, style.borderTopLeftRadius].join(' | '),
        );
        const near = (label: string, actual: number, want: number | undefined, within: number) => {
          if (want !== undefined && !(Math.abs(actual - want) <= within)) out.push(`${part.name}：${label} ${actual}，官方 ${want}`);
        };
        near('寬', rect.width, part.w, tolerance);
        near('高', rect.height, part.h, tolerance);
        near('字級', parseFloat(style.fontSize), part.font, 0.05);
        near('字重', Number(style.fontWeight), part.weight, 0);
        near('間距', parseFloat(style.columnGap), part.gap, 0.05);
        near('圓角', parseFloat(style.borderTopLeftRadius), part.radius, 0.05);
        if (part.pad !== undefined && style.padding !== part.pad) out.push(`${part.name}：內距 ${style.padding}，官方 ${part.pad}`);
      }
      return { problems: out, rows: measured };
    },
    [parts, OFFICIAL.root, TOLERANCE] as const,
  );
  if (report) console.log([`【尺寸】${report}（${page.viewportSize()?.width} 寬）：名稱 | 寬x高 | 字級 | 字重 | 內距 | 間距 | 圓角`, ...rows].join('\n'));
  return problems;
}

/** 頁首右端到卡片右緣的距離，與左端的側欄開關到卡片左緣的距離：沒寫 frame.edge 時兩者一致，寫了時各自等於指定值（差 1px 內）。 */
function headerEdgeProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
  return page.evaluate(([f, tolerance]) => {
    const header = document.querySelector<HTMLElement>(f.header);
    const trigger = header?.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]') ?? document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    const first = f.plain ? document.querySelector<HTMLElement>(f.name) : trigger;
    if (!header || !first) return ['找不到頁首、側欄開關或頁首右端'];
    const h = header.getBoundingClientRect();
    const left = first.getBoundingClientRect().left - h.left;
    if (f.edge) {
      // 官方的頁首：左端（標題）與右端最右邊的控制項各自離邊緣固定的距離。頁首右端沒有控制項時（資料列表）只量左端
      const out: string[] = [];
      if (Math.abs(left - f.edge.left) > tolerance) out.push(`頁首左端離左緣 ${left}px，應為 ${f.edge.left}px`);
      const controls = Array.from(header.querySelectorAll<HTMLElement>('button, a, [role="button"]')).filter((el) => el !== trigger && el.getBoundingClientRect().width > 1);
      const right = controls.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0];
      const edge = right ? h.right - right.getBoundingClientRect().right : undefined;
      if (edge !== undefined && Math.abs(edge - f.edge.right) > tolerance) out.push(`頁首右端離右緣 ${edge}px，應為 ${f.edge.right}px`);
      return out;
    }
    const right = header.lastElementChild as HTMLElement | null;
    if (!right) return ['找不到頁首、側欄開關或頁首右端'];
    const edge = h.right - right.getBoundingClientRect().right;
    return Math.abs(left - edge) > tolerance ? [`頁首右端離卡片右緣 ${edge}px，左端的側欄開關離左緣 ${left}px`] : [];
  }, [frame, TOLERANCE] as const);
}

/** 側欄開關（頁首最左）與頁面名稱（麵包屑的這一頁或 h1）在同一條水平中線，中心差不超過 1px。 */
function headerAlignProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
  return page.evaluate(([f, tolerance]) => {
    const header = document.querySelector<HTMLElement>(f.header);
    const trigger = document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    const name = document.querySelector<HTMLElement>(f.name);
    if (f.plain && header && name) {
      const [a, b] = [header, name].map((el) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
      return Math.abs(a - b) > tolerance ? [`頁面名稱的垂直中心 ${b}px，頁首的中線 ${a}px`] : [];
    }
    if (!header || !trigger || !name) return ['找不到頁首、側欄開關或頁面名稱'];
    const mid = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
    const out: string[] = [];
    if (Math.abs(mid(trigger) - mid(name)) > tolerance) out.push(`側欄開關的垂直中心 ${mid(trigger)}px，頁面名稱 ${mid(name)}px`);
    if (Math.abs(mid(trigger) - mid(header)) > tolerance) out.push(`側欄開關的垂直中心 ${mid(trigger)}px，頁首的中線 ${mid(header)}px`);
    return out;
  }, [frame, TOLERANCE] as const);
}

/** 頁首的分隔線（sidebar-08 的頁首）：在側欄開關與頁面名稱之間，直的一條，寬 1px、高 16px，與頁首同一條中線。 */
function headerSeparatorProblems(page: Page, frame: Frame = REUI_FRAME): Promise<string[]> {
  return page.evaluate(([f, tolerance]) => {
    const header = document.querySelector<HTMLElement>(f.header);
    const trigger = document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
    const line = document.querySelector<HTMLElement>(f.separator);
    // 官方範例圖的桌面頁首：左邊直接是標題
    if (f.plain) return [trigger && '側欄開關', line && '分隔線'].filter(Boolean).map((what) => `頁首多了${what}，官方範例圖沒有`);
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
 * 應用組合「外框」的 ReUI 版（#1222）：整頁就是官方 Dashboard 範例的外框。看得到側欄、頁首、內容區、右欄，由左而右不重疊、不超出視窗；
 * 頁首 49px、側欄展開 256px（官方 page.tsx 的值，OFFICIAL）、右欄 320px；內容區貼齊側欄與視窗邊緣，不是浮動的卡片；後台外框讓出位置（頁面只有一個側欄）；展開時每個選單項目的字完整。
 */
function shellProblems(page: Page): Promise<string[]> {
  return page.evaluate(([o, tolerance]) => {
    const out: string[] = [];
    if (document.querySelectorAll('[data-slot="sidebar-wrapper"]').length !== 1) out.push(`側欄外框有 ${document.querySelectorAll('[data-slot="sidebar-wrapper"]').length} 個，應為 1 個（後台外框沒有讓出位置）`);
    const rect = (slot: string) => document.querySelector<HTMLElement>(`[data-slot="${slot}"]`)?.getBoundingClientRect();
    const [side, header, content, aside] = ['sidebar-container', 'shell-header', 'shell-content', 'shell-aside'].map(rect);
    if (!side || !header || !content || !aside || [side, header, content, aside].some((r) => r.width <= 1 || r.height <= 1)) return [...out, '側欄、頁首、內容區、右欄沒有全部看得到'];
    if (Math.abs(header.height - o.header) > tolerance) out.push(`頁首高 ${header.height}px，應為 ${o.header}px`);
    if (Math.abs(aside.width - o.aside) > tolerance) out.push(`右欄寬 ${aside.width}px，應為 ${o.aside}px`);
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

/** 外框的狀態：內容是這個狀態的，沒有別的狀態；載入中與錯誤時頁首的主要按鈕停用。 */
function shellStateProblems(page: Page, state: 'normal' | 'loading' | 'error' | 'empty'): Promise<string[]> {
  return page.evaluate((want) => {
    const out: string[] = [];
    const root = document.querySelector('[data-template="shell"]');
    if (!root) return ['找不到外框'];
    for (const [state, slot] of Object.entries({ loading: 'skeleton', error: 'alert', empty: 'empty' })) {
      const found = root.querySelector(`[data-slot="shell-content"] [data-slot="${slot}"]`) !== null;
      if (found !== (state === want)) out.push(`${found ? '出現' : '沒有'}「${state}」的內容，應為「${want}」`);
    }
    const button = root.querySelector<HTMLButtonElement>('[data-slot="shell-header"] [data-variant="default"]');
    const off = want === 'loading' || want === 'error';
    if (!button || button.disabled !== off) out.push(`頁首的主要按鈕${off ? '應該停用' : '不該停用'}`);
    return out;
  }, state);
}

/**
 * 手機寬度（390）：頁首與工具列的每個控制項都在內容的左右緣裡面，頁面不橫向捲動。
 * 內容的右緣：資料列表是表格的外框，外框頁是頁首扣掉右邊的留白。
 */
function narrowEdgeProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) out.push(`頁面橫向溢出 ${doc.scrollWidth}px > ${doc.clientWidth}px`);
    const header = document.querySelector<HTMLElement>('[data-slot="shell-header"] > div');
    if (!header) return ['找不到頁首'];
    const table = document.querySelector<HTMLElement>('[data-slot="table-container"]')?.parentElement;
    const right = table ? table.getBoundingClientRect().right : header.getBoundingClientRect().right - parseFloat(getComputedStyle(header).paddingRight);
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="shell-header"] :is(a, button), [data-slot="filter-bar"] :is(a, button, input)'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 1 && rect.right > right + tolerance) out.push(`「${(el.textContent ?? '').trim() || el.getAttribute('aria-label')}」凸出內容右緣 ${(rect.right - right).toFixed(1)}px`);
    }
    return out;
  }, TOLERANCE);
}

/** 主要按鈕在滑鼠停留時，字和底色的對比至少 4.5:1（WCAG 1.4.3）。axe 只量沒有停留的樣子，抓不到。 */
async function hoverContrastProblems(page: Page): Promise<string[]> {
  const out: string[] = [];
  const buttons = page.locator('[data-template] .cn-button-variant-default:visible');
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

/** 列（Item）的文字不貼邊框：內容區離列的上緣與下緣至少 8px（容許 1px）。縮放預覽（inert）不量。 */
function itemPaddingProblems(page: Page): Promise<string[]> {
  return page.evaluate(
    ([min, tolerance]) => {
      const out: string[] = [];
      for (const item of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="item"]'))) {
        const rect = item.getBoundingClientRect();
        if (rect.width <= 1 || rect.height <= 1 || item.closest('[inert], nextjs-portal')) continue;
        const content = item.querySelector<HTMLElement>('[data-slot="item-content"]');
        if (!content) continue;
        const c = content.getBoundingClientRect();
        const top = c.top - rect.top;
        const bottom = rect.bottom - c.bottom;
        if (top < min - tolerance || bottom < min - tolerance) out.push(`列的內容離上緣 ${top}px、離下緣 ${bottom}px，至少 ${min}px：「${(item.textContent ?? '').trim().slice(0, 12)}」`);
      }
      return out;
    },
    [8, TOLERANCE] as const,
  );
}

/** 區塊開頭的說明文字，離上方（卡片標題的分隔線）與離下方（第一列的分隔線）的距離一致（差 1px 內）。 */
function noteSpacingProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const out: string[] = [];
    for (const note of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="card-content"] > p[data-type="hint"]'))) {
      const rect = note.getBoundingClientRect();
      const next = note.nextElementSibling;
      if (rect.width <= 1 || !next || note.closest('[inert]')) continue;
      // 文字上下各有 py-3 的內距：離上方 = 說明在內容區裡的位置加上內距，離下方 = 到下一列的距離加上內距
      const style = getComputedStyle(note);
      const above = rect.top - (note.parentElement as HTMLElement).getBoundingClientRect().top + parseFloat(style.paddingTop);
      const below = next.getBoundingClientRect().top - rect.bottom + parseFloat(style.paddingBottom);
      if (Math.abs(above - below) > tolerance) out.push(`說明文字離上方 ${above}px、離下方 ${below}px：「${(note.textContent ?? '').trim().slice(0, 12)}」`);
    }
    return out;
  }, TOLERANCE);
}

/** 卡片裡的表格：第一格的文字左緣與卡片標題的文字左緣對齊（差 1px 內）。 */
function tableAlignProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const out: string[] = [];
    for (const card of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="card"]'))) {
      const title = card.querySelector<HTMLElement>('[data-slot="card-title"]');
      const cell = card.querySelector<HTMLElement>('table th, table td');
      if (!title || !cell || card.closest('[inert]') || cell.closest('[data-slot="specimen"]') || cell.getBoundingClientRect().width <= 1) continue;
      const left = cell.getBoundingClientRect().left + parseFloat(getComputedStyle(cell).paddingLeft);
      const delta = Math.abs(left - title.getBoundingClientRect().left);
      if (delta > tolerance) out.push(`表格第一格的文字左緣與卡片標題差 ${delta}px：「${(title.textContent ?? '').trim().slice(0, 12)}」`);
      // 後台沒有 preflight：表格預設是 border-collapse: separate 加 2px 的 border-spacing，第一格多內縮 2px，列的底線也畫不出來
      const table = cell.closest('table');
      if (table && getComputedStyle(table).borderCollapse !== 'collapse') out.push(`表格沒有合併邊框（${getComputedStyle(table).borderCollapse}，間距 ${getComputedStyle(table).borderSpacing}）：「${(title.textContent ?? '').trim().slice(0, 12)}」`);
    }
    return out;
  }, TOLERANCE);
}

/** 代號頁「文字」的示範：寫「一般字重」的那行是 400、寫「加粗字重」的那行是 600（示範標示的字重等於渲染值）。 */
function weightLabelProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const wanted: Record<string, number> = { 一般字重: 400, 加粗字重: 600 };
    let found = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="token-demo"] p[data-type]'))) {
      const label = Object.keys(wanted).find((name) => (el.textContent ?? '').startsWith(name));
      if (!label) continue;
      found += 1;
      const actual = Number(getComputedStyle(el).fontWeight);
      if (actual !== wanted[label]) out.push(`示範寫「${label}」，渲染出來字重是 ${actual}，應為 ${wanted[label]}`);
    }
    if (found < 2) out.push('找不到「一般字重」與「加粗字重」的示範');
    return out;
  });
}

/** 代號頁的示範區塊：有邊框的示範方塊離卡片四邊至少 16px（不貼邊、不和卡片的邊框疊成雙線）。 */
function demoInsetProblems(page: Page): Promise<string[]> {
  return page.evaluate(
    ([inset, tolerance]) => {
      const out: string[] = [];
      for (const demo of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="token-demo"]'))) {
        const d = demo.getBoundingClientRect();
        if (d.width <= 1 || demo.closest('[inert]')) continue;
        for (const child of Array.from(demo.children) as HTMLElement[]) {
          const style = getComputedStyle(child);
          if (!(parseFloat(style.borderTopWidth) > 0)) continue;
          const c = child.getBoundingClientRect();
          const gaps = { 左: c.left - d.left, 右: d.right - c.right, 上: c.top - d.top, 下: d.bottom - c.bottom };
          for (const [side, gap] of Object.entries(gaps)) if (gap < inset - tolerance) out.push(`示範方塊離卡片${side}緣 ${gap}px，至少 ${inset}px`);
        }
      }
      return out;
    },
    [16, TOLERANCE] as const,
  );
}

/** 同一欄相鄰的區塊（單欄的 section）間距相同，而且等於版型的區段間距（--section-gap）。 */
function sectionGapProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="single-section"]')).filter((s) => s.getBoundingClientRect().width > 1);
    if (sections.length < 2) return [];
    const column = sections[0].parentElement as HTMLElement;
    const want = parseFloat(getComputedStyle(column).rowGap);
    const out: string[] = [];
    sections.slice(1).forEach((section, i) => {
      const gap = section.getBoundingClientRect().top - sections[i].getBoundingClientRect().bottom;
      if (Math.abs(gap - want) > tolerance) out.push(`區塊「${(sections[i].querySelector('h2')?.textContent ?? '').trim()}」與「${(section.querySelector('h2')?.textContent ?? '').trim()}」之間 ${gap}px，應為 ${want}px`);
    });
    return out;
  }, TOLERANCE);
}

/** 卡片標題列有動作按鈕、沒有說明時：標題與按鈕垂直置中（中心差不超過 1px）。 */
function cardHeaderAlignProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const out: string[] = [];
    for (const header of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="card-header"]'))) {
      const action = header.querySelector<HTMLElement>('[data-slot="card-action"]');
      const title = header.querySelector<HTMLElement>('[data-slot="card-title"]');
      if (!action || !title || header.querySelector('[data-slot="card-description"]') || action.getBoundingClientRect().width <= 1 || header.closest('[inert]')) continue;
      const mid = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
      if (Math.abs(mid(title) - mid(action)) > tolerance) out.push(`卡片標題的中心 ${mid(title)}px，右側按鈕的中心 ${mid(action)}px：「${(title.textContent ?? '').trim().slice(0, 12)}」`);
    }
    return out;
  }, TOLERANCE);
}

/**
 * 總覽的元件卡片的留白：預覽區到標題必須 16px；說明到卡片底至少 16px（容許 1px）。
 * 同一排的卡片等高，說明較短的卡片底部本來就會多留白，所以另外要求同一排至少有一張剛好 16px（說明最長的那張）。
 * 只量卡片自己的標題列與預覽區，不量預覽區裡面的範例（範例裡也有卡片與標題）。
 */
function galleryCardSpacingProblems(page: Page): Promise<string[]> {
  return page.evaluate(
    ([want, tolerance]) => {
      const out: string[] = [];
      const rows = new Map<number, { title: string; below: number }[]>();
      for (const card of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="gallery-card"]'))) {
        const preview = card.querySelector<HTMLElement>(':scope > [data-slot="specimen"]');
        const title = card.querySelector<HTMLElement>(':scope > [data-slot="card-header"] [data-slot="card-title"]');
        const description = card.querySelector<HTMLElement>(':scope > [data-slot="card-header"] [data-slot="card-description"]');
        if (!preview || !title || !description || card.getBoundingClientRect().width <= 1) continue;
        const name = (title.textContent ?? '').trim().slice(0, 8);
        const above = title.getBoundingClientRect().top - preview.getBoundingClientRect().bottom;
        const below = card.getBoundingClientRect().bottom - description.getBoundingClientRect().bottom;
        if (Math.abs(above - want) > tolerance) out.push(`預覽區到標題 ${above}px，應為 ${want}px：「${name}」`);
        if (below < want - tolerance) out.push(`說明到卡片底 ${below}px，至少 ${want}px：「${name}」`);
        const key = Math.round(card.getBoundingClientRect().top);
        rows.set(key, [...(rows.get(key) ?? []), { title: name, below }]);
      }
      for (const cards of rows.values()) {
        if (!cards.some((c) => Math.abs(c.below - want) <= tolerance)) out.push(`同一排沒有一張的說明到卡片底剛好 ${want}px（最小 ${Math.min(...cards.map((c) => c.below))}px）：「${cards.map((c) => c.title).join('、')}」`);
      }
      return out;
    },
    [16, TOLERANCE] as const,
  );
}

/** 總覽卡片的預覽（縮小的範例）沒有被外框裁掉：範例縮放後的範圍不超出外框。外框沒有大小（還沒縮放，或縮放失敗）也算違規，不略過。 */
function previewClipProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const preview of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="gallery-card"] [data-slot="specimen"]'))) {
      const frame = preview.querySelector<HTMLElement>(':scope > div');
      const inner = frame?.firstElementChild as HTMLElement | null | undefined;
      if (!frame || !inner) continue;
      const f = frame.getBoundingClientRect();
      if (f.width <= 1 || f.height <= 1) {
        out.push(`預覽的外框沒有大小 ${f.width}x${f.height}px，範例看不到：「${(preview.closest('[data-slot="gallery-card"]')?.querySelector('[data-slot="card-title"]')?.textContent ?? '').trim().slice(0, 8)}」`);
        continue;
      }
      const i = inner.getBoundingClientRect();
      const over = Math.max(i.bottom - f.bottom, i.right - f.right);
      // 外框的寬高是縮放後的大小進位到整數，所以正常時內層不會超出；容許 0.05px 只吸收浮點誤差，半個像素的邊線被裁掉就要抓到
      if (over > 0.05) out.push(`預覽超出外框 ${over.toFixed(2)}px，邊線被裁掉：「${(preview.closest('[data-slot="gallery-card"]')?.querySelector('[data-slot="card-title"]')?.textContent ?? '').trim().slice(0, 8)}」`);
    }
    return out;
  });
}

/** 代號頁字級表：每一列寫的「字級／行高／字重」都與樣本實際渲染的值一致。 */
function typeRowProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('section[aria-labelledby="single-type"] [data-slot="setting-row"]'));
    if (rows.length === 0) return ['找不到字級表'];
    const out: string[] = [];
    for (const row of rows) {
      const spans = Array.from(row.querySelectorAll<HTMLElement>('span.truncate, span.tabular-nums')).filter((el) => el.textContent);
      const sample = row.querySelector<HTMLElement>('span.truncate');
      const text = (spans.find((el) => /px／/.test(el.textContent ?? ''))?.textContent ?? '').trim();
      const m = /^(\d+(?:\.\d+)?)px／(\d+(?:\.\d+)?)px／(\d+)$/.exec(text);
      if (!sample || !m) {
        out.push(`字級表的一列讀不出數值：「${(row.textContent ?? '').trim().slice(0, 20)}」`);
        continue;
      }
      const style = getComputedStyle(sample);
      const actual = [parseFloat(style.fontSize), parseFloat(style.lineHeight), Number(style.fontWeight)];
      const wanted = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (actual.some((v, i) => Math.abs(v - wanted[i]) > tolerance)) out.push(`字級表寫 ${text}，渲染出來是 ${actual[0]}px／${actual[1]}px／${actual[2]}：「${(row.textContent ?? '').trim().slice(0, 12)}」`);
    }
    return out;
  }, TOLERANCE);
}

/** 代號頁的尺寸示範（橫條、直條）：圖形的實際尺寸與旁邊寫的數值一致。圓角方塊固定 48px，不比。 */
function measureShapeProblems(page: Page): Promise<string[]> {
  return page.evaluate((tolerance) => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-slot="measure"]'))) {
      const svg = el.querySelector('svg');
      const text = (el.textContent ?? '').trim();
      if (!svg || el.closest('[inert]') || el.getBoundingClientRect().width <= 1) continue;
      const box = svg.getBoundingClientRect();
      if (svg.querySelector('rect[rx]')) continue;
      const px = parseFloat(text);
      if (!Number.isFinite(px)) continue;
      if (Math.abs(box.width - px) > tolerance && Math.abs(box.height - px) > tolerance) out.push(`寫 ${text}，圖形實際 ${box.width}x${box.height}px`);
    }
    return out;
  }, TOLERANCE);
}

/** axe 的違規，逐一寫出元素的選擇器；對比不足時寫出對比值與前景、背景色。 */
async function axeProblems(page: Page): Promise<string[]> {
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

/** 每一頁共有的量測。應用組合的 ReUI 版傳官方原樣的 frame（OFFICIAL_SHELL、OFFICIAL_LIST）。 */
async function commonProblems(page: Page, frame: Frame = REUI_FRAME): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {
    文字太小: await textSizeProblems(page, frame),
    字重: await fontWeightProblems(page, frame),
    標題三級: await headingProblems(page, frame),
    頁首右端的間距: await headerEdgeProblems(page, frame),
    頁首的對齊: await headerAlignProblems(page, frame),
    頁首的分隔線: await headerSeparatorProblems(page, frame),
    列的內距: await itemPaddingProblems(page),
    說明文字的上下留白: await noteSpacingProblems(page),
    表格與卡片文字對齊: await tableAlignProblems(page),
    尺寸示範的圖形: await measureShapeProblems(page),
    示範方塊的內縮: await demoInsetProblems(page),
    區塊之間的間距: await sectionGapProblems(page),
    卡片標題與按鈕的對齊: await cardHeaderAlignProblems(page),
    總覽卡片的留白: await galleryCardSpacingProblems(page),
    預覽被裁掉: await previewClipProblems(page),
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
  // 關掉所有轉場與動畫（只在測試端）：元件有 transition-all，改了樣式或切換密度後立刻量，量到的是轉場的起點，截圖也會拍到轉場中的畫面
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }' }).catch(() => undefined);
}

/** 一頁的流程：先截圖，再跑共同量測與這一頁的量測，最後一次比對。截圖失敗也記成違規。 */
async function checkPage(page: Page, route: string, ready: () => Promise<unknown>, shot: string, extra?: (found: Found) => Promise<void>, frame: Frame = REUI_FRAME): Promise<Found> {
  const found: Found = {};
  // 官方原樣的頁用和官方範例圖同寬的視窗，截圖才能並排比對
  if (frame !== REUI_FRAME) await page.setViewportSize(OFFICIAL.view);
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

/** 總覽載入完成：標題出現，而且縮放預覽已經算出大小。外框的寬高由瀏覽器端量完才寫上（FitToBox），伺服器先送來的畫面裡是 0，太早量會量不到。 */
async function overviewReady(): Promise<void> {
  await operator.getByRole('heading', { level: 2, name: '四層架構' }).waitFor();
  await operator.waitForFunction(() => {
    const frames = Array.from(document.querySelectorAll('[data-slot="gallery-card"] [data-slot="specimen"] > div'));
    return frames.length > 0 && frames.every((el) => el.getBoundingClientRect().width > 1);
  });
}

test('總覽（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}?${THEME}`, overviewReady, 'overview');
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
      await gather(f, '字級表的數值與渲染值', () => typeRowProblems(operator));
      await gather(f, '文字示範標示的字重', () => weightLabelProblems(operator));
    },
  );
  await gather(found, '緊密', async () => {
    await operator.getByRole('radio', { name: '緊密' }).click();
    await expect(operator.locator('[data-density="compact"]')).toHaveCount(1);
    const inner: Found = {};
    await gather(inner, '截圖失敗', async () => (await fullPageShot(operator, SHOT('tokens-compact')), []));
    await baselineCheck(inner, operator, 'tokens-compact');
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
    await baselineCheck(inner, operator, 'confirm-dialog', false);
    await gather(inner, '文字小於13px', () => textSizeProblems(operator));
    await gather(inner, '字重不是400或600', () => fontWeightProblems(operator));
    await gather(inner, '內部文字', () => internalTextProblems(operator));
    await operator.keyboard.press('Escape');
    return inner;
  });
  expect(found).toEqual({});
});

for (const [id, name, shot] of [
  ['button', '按鈕', 'component-button'],
  ['input', '輸入框', 'component-input'],
] as const) {
  test(`元件頁（${name}，ReUI 版）：量測與截圖`, async () => {
    const found = await checkPage(operator, `${BASE}/components/${id}?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '說明' }).waitFor(), shot);
    expect(found).toEqual({});
  });
}

test('單欄示範（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}/templates/single?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '組織資料' }).waitFor(), 'single');
  expect(found).toEqual({});
});

const TABLE_ROW = '[data-template="list"] tbody [data-slot="table-row"]';
const TABLE_CONTROLS = ['[data-slot="filter-bar"] input', '[data-facet="status"]', 'thead button', 'tbody a', '[data-step="next"]'] as const;

test('列表示範（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${BASE}/templates/list?${THEME}`, () => operator.locator(TABLE_ROW).first().waitFor(), 'list', async (f) => {
    await gather(f, '資料表', () => atWidths(operator, () => dataTableProblems(operator)));
    await gather(f, '鍵盤焦點', () => focusProblems(operator, TABLE_CONTROLS));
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

// ---- 應用組合（#1222）：細節照 docs/agents/ui.md 的「應用組合的自查表」 ----

const SHELL = `${BASE}/compositions/shell`;

const shellReady = (slot = 'shell-content') => () => operator.locator(`[data-template="shell"] [data-slot="${slot}"]`).first().waitFor();

test('應用組合「外框」（ReUI 版）：量測與截圖', async () => {
  const found = await checkPage(operator, `${SHELL}?${THEME}`, shellReady(), 'composition-shell', async (f) => {
    await gather(f, '外框的四個部分', () => atWidths(operator, () => shellProblems(operator)));
    await gather(f, '和官方同一個尺寸', () => atWidths(operator, () => officialPartProblems(operator, OFFICIAL_CARD_PARTS, '外框'), [1280, 1334, 1440]));
    await gather(f, '滑鼠停留時的對比', () => hoverContrastProblems(operator));
    await gather(f, '手機寬度', () => atWidths(operator, () => narrowEdgeProblems(operator), [390]));
    await gather(f, '主要動作', () => primaryProblems(operator, OFFICIAL_SHELL));
    await gather(f, '1280 與 1440 寬的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    // 桌面沒有側欄開關（官方範例圖）。用快速鍵收起後整條移出畫面、內容區變寬，頁首出現開關；按開關回來，焦點回到側欄
    await gather(f, '收合側欄', async () => {
      const out: string[] = [];
      const trigger = operator.locator('[data-slot="shell-header"] [data-slot="sidebar-trigger"]');
      const width = () => operator.locator('[data-slot="shell-content"]').evaluate((el) => el.getBoundingClientRect().width);
      const before = await width();
      await operator.keyboard.press('Control+b');
      await expect(operator.locator('[data-slot="sidebar"][data-state="collapsed"]')).toHaveAttribute('data-collapsible', 'offcanvas');
      const gap = await operator.locator('[data-slot="sidebar-gap"]').evaluate((el) => el.getBoundingClientRect().width);
      if (gap > TOLERANCE) out.push(`收合後側欄還佔 ${gap}px`);
      if (!((await width()) > before + OFFICIAL.sidebar - 2 * TOLERANCE - 16)) out.push(`收合後內容區沒有變寬：${before}px → ${await width()}px`);
      const collapsed = { ...OFFICIAL_SHELL, plain: false };
      out.push(...(await headerAlignProblems(operator, collapsed)), ...(await headerSeparatorProblems(operator, collapsed)));
      await trigger.click();
      await expect(operator.locator('[data-slot="sidebar"][data-state="expanded"]')).toHaveCount(1);
      await expect(trigger).toHaveCount(0);
      if (!(await operator.evaluate(() => Boolean(document.activeElement?.closest('[data-slot="sidebar"]'))))) out.push('按了開關之後焦點沒有回到側欄');
      return out;
    });
  }, OFFICIAL_SHELL);
  expect(found).toEqual({});
});

for (const [state, slot] of [
  ['loading', 'skeleton'],
  ['error', 'alert'],
  ['empty', 'empty'],
] as const) {
  test(`應用組合「外框」的狀態 ${state}（ReUI 版）`, async () => {
    const found: Found = {};
    await open(operator, `${SHELL}?state=${state}&${THEME}`, () => operator.locator(`[data-template="shell"] [data-slot="shell-content"] [data-slot="${slot}"]`).first().waitFor(), found);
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
const openList = (query = ''): Promise<void> => open(operator, `${LIST}?${query}${query && '&'}${THEME}`, () => operator.locator(TABLE_ROW).first().waitFor());

test('列表示範（ReUI 版）：搜尋、篩選、排序、換頁、兩種空狀態、點列進詳情', async () => {
  await open(operator, `${BASE}/templates/list?${THEME}`, () => operator.locator(TABLE_ROW).first().waitFor());
  await expect(footer()).toHaveText('共 26 筆，第 1 到 10 筆');
  const first = await titles();
  expect(first[0]).toBe('信義路三段 120 號 5 樓');

  // 換頁：第 3 頁是最後一頁，下一頁停用，焦點仍在按鈕上
  const next = operator.getByRole('button', { name: '下一頁' });
  await next.click();
  await expect(footer()).toHaveText('共 26 筆，第 11 到 20 筆');
  await next.click();
  await expect(operator.locator(TABLE_ROW)).toHaveCount(6);
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await expect(next).toBeFocused();

  // 排序：回到第 1 頁，再按一次反過來
  const byDate = operator.locator('thead th[data-kind="date"]');
  await expect(byDate).toHaveAttribute('aria-sort', 'descending');
  await byDate.getByRole('button').click();
  await expect(byDate).toHaveAttribute('aria-sort', 'ascending');
  await expect(footer()).toHaveText('共 26 筆，第 1 到 10 筆');
  const dates = await operator.locator(`${TABLE_ROW} td[data-kind="date"]`).allTextContents();
  expect(dates).toEqual([...dates].sort());
  await byDate.getByRole('button').click();
  await expect(byDate).toHaveAttribute('aria-sort', 'descending');
  expect(await titles()).toEqual(first);

  // 被截短的物件名稱：滑鼠移到那一列，提示寫出全文；沒有被截短的列沒有提示
  const long = operator.locator(TABLE_ROW).filter({ hasText: '平面車位編號 137' });
  await operator.setViewportSize({ width: 1280, height: 900 });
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
  await operator.setViewportSize({ width: 1440, height: 900 });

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
  await expect(footer()).toHaveText('共 4 筆，第 1 到 4 筆');
  expect(new Set(await operator.locator(`${TABLE_ROW} td[data-kind="status"]`).allTextContents())).toEqual(new Set(['草稿']));

  // 搜尋沒有結果：寫原因，清除篩選後焦點到搜尋框，全部的列回來
  const search = operator.getByRole('searchbox', { name: '搜尋物件或對象' });
  await search.fill('找不到的物件');
  await expect(operator.getByText('找不到符合的合約。')).toBeVisible();
  await expect(footer()).toHaveText('共 0 筆');
  await operator.locator('[data-slot="empty"]').getByRole('button', { name: '清除篩選' }).click();
  await expect(search).toBeFocused();
  await expect(footer()).toHaveText('共 26 筆，第 1 到 10 筆');
  await expect(operator.getByRole('button', { name: '清除篩選' })).toHaveCount(0);

  // 本來就沒有資料：寫原因與接下來做什麼，沒有清除篩選
  await operator.getByRole('tab', { name: /待審核/ }).click();
  await expect(operator.getByText('沒有等待審核的合約。')).toBeVisible();
  await expect(operator.getByRole('button', { name: '清除篩選' })).toHaveCount(0);
  await operator.getByRole('tab', { name: /全部/ }).click();

  // 記下的順序是符合條件的全部列，不只這一頁
  const stored = () => operator.evaluate(() => (JSON.parse(sessionStorage.getItem(`rent-poc:order:list:${location.pathname}`) ?? '[]') as string[]).length);
  await expect.poll(stored).toBe(26);
  await search.fill('信義路');
  await expect.poll(stored).toBe(1);

  // 點列的最右邊進詳情，不開對話框
  const row = (await operator.locator(TABLE_ROW).first().boundingBox())!;
  await operator.mouse.click(row.x + row.width - 20, row.y + row.height / 2);
  await operator.waitForURL((url) => url.pathname === `${BASE}/templates/info`);
  await expect(operator.locator('[role="dialog"]')).toHaveCount(0);
});

test('應用組合「資料列表」（ReUI 版）：合約與應收款項的量測與截圖', async () => {
  const found = await checkPage(operator, `${LIST}?${THEME}`, () => operator.locator(TABLE_ROW).first().waitFor(), 'composition-list', async (f) => {
    await gather(f, '資料表', () => atWidths(operator, () => dataTableProblems(operator, OFFICIAL.table)));
    await gather(f, '和官方同一個尺寸', () => atWidths(operator, () => officialPartProblems(operator, OFFICIAL_LIST_PARTS, '資料列表'), [1280, 1334, 1440]));
    await gather(f, '滑鼠停留時的對比', () => hoverContrastProblems(operator));
    await gather(f, '手機寬度', () => atWidths(operator, () => narrowEdgeProblems(operator), [390]));
    await gather(f, '1280 與 1440 寬的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    await gather(f, '鍵盤焦點', () => focusProblems(operator, [...TABLE_CONTROLS, 'tbody [data-slot="dropdown-menu-trigger"]']));
    await gather(f, '狀態與停用', () => listStateProblems(operator, 'normal'));
    await gather(f, '主要動作', () => primaryProblems(operator, OFFICIAL_LIST));
  }, OFFICIAL_LIST);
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
    // 資訊頁也有狀態標籤，一起比
    const both = [...colors, ...(await statusColors(operator))];
    await open(operator, `${BASE}/templates/info?${THEME}`, () => operator.locator('[data-slot="badge"][data-tone]').first().waitFor());
    return statusColorProblems([...both, ...(await statusColors(operator))]);
  });
  expect(found).toEqual({});
});

for (const [state, shot, ready] of [
  ['loading', 'composition-list-loading', '[data-slot="skeleton"]'],
  ['error', 'composition-list-error', '[role="alert"]'],
  ['empty', 'composition-list-empty', '[data-slot="empty"]'],
] as const) {
  test(`應用組合「資料列表」的狀態 ${state}（ReUI 版）：量測與截圖`, async () => {
    const found = await checkPage(operator, `${LIST}?state=${state}&${THEME}`, () => operator.locator(`[data-template="list"] ${ready}`).first().waitFor(), shot, async (f) => {
      await gather(f, '狀態與停用', () => listStateProblems(operator, state));
      await gather(f, '主要動作', () => primaryProblems(operator, OFFICIAL_LIST));
      // 載入中的列和載入後同高，資料出現時版面不跳動
      if (state === 'loading')
        await gather(f, '載入中的列高', async () => {
          const h = await operator.locator(TABLE_ROW).first().evaluate((el) => el.getBoundingClientRect().height);
          return Math.abs(h - OFFICIAL.table.row) > TOLERANCE ? [`列高 ${h}px，應為 ${OFFICIAL.table.row}px`] : [];
        });
      await gather(f, '1280 與 1440 寬的溢出', () => atWidths(operator, () => overflowProblems(operator)));
    }, OFFICIAL_LIST);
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
  await operator.waitForURL((url) => url.pathname === `${BASE}/templates/info`);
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
  await expect(operator.getByRole('alert')).toHaveText('沒有登出成功，請再試一次。');
  answer = 200;
  await item('登出').click();
  await operator.waitForURL((url) => url.pathname === '/login');
});

test('應用組合「資料列表」：勾選多筆、全選、批次操作與截圖', async () => {
  await operator.setViewportSize(OFFICIAL.view);
  // 照官方範例圖，每一列都有勾選框，不用切換
  await openList();
  await expect(operator.locator('[data-template="list"] [data-slot="checkbox"]')).toHaveCount(11);

  const all = operator.getByRole('checkbox', { name: '選取這一頁' });
  // 已選幾筆寫在分頁列左邊（dashboard-01 的「n of m row(s) selected.」），批次動作接在後面，有選的時候才出現（#1222）
  const bar = operator.getByRole('group', { name: '批次操作' });
  const one = operator.getByRole('checkbox', { name: '選取 信義路三段 120 號 5 樓' });
  const topBefore = (await operator.locator(TABLE_ROW).first().boundingBox())!.y;
  await one.click();
  // 點勾選框不進詳情；批次操作列出現時表格不往下跳
  expect(new URL(operator.url()).pathname).toBe(LIST);
  await expect(footer()).toContainText('已選 1 筆');
  await expect(all).toHaveAttribute('aria-checked', 'mixed');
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

const openTokens = (): Promise<void> => open(operator, `${BASE}/tokens?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '層次' }).waitFor());
const openOverview = (): Promise<void> => open(operator, `${BASE}?${THEME}`, overviewReady);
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
      // 條件與 controlProblems 的完全相同（可見：寬高大於 1、不是 visibility:hidden 或 display:none），否則挑到量測不看的按鈕，改了高度也抓不到
      const shown = (b: HTMLElement) => {
        const rect = b.getBoundingClientRect();
        const style = getComputedStyle(b);
        return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
      };
      const el = Array.from(document.querySelectorAll<HTMLElement>('.cn-button-size-default')).find((b) => shown(b) && !b.closest('[inert], [data-density], nextjs-portal') && !header?.contains(b));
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
        document.querySelector('[data-slot="single-section"]')!.append(box);
      }, labelCss);
    const removeRadio = () => operator.evaluate(() => document.getElementById('selfcheck-radio')?.remove());
    await addRadio('height:20px;width:60px');
    expect.soft((await controlProblems(operator)).some((p) => p.includes('單選鈕的標籤')), '標籤只有 20px 高時沒被抓到').toBe(true);
    await removeRadio();
    await addRadio('height:24px;width:60px');
    expect.soft((await controlProblems(operator)).some((p) => p.includes('單選鈕') || p.includes('點擊目標 16x16')), '標籤 24px 高的單選鈕不該被抓').toBe(false);
    await removeRadio();
    await addRadio(null);
    expect.soft((await controlProblems(operator)).some((p) => p.includes('點擊目標 16x16')), '沒有標籤的 16px 單選鈕沒被抓到').toBe(true);
    await removeRadio();
  });

  test('只有圖示的按鈕與預設按鈕同高', async () => {
    await open(operator, `${BASE}/components/button?${THEME}`, () => operator.getByRole('heading', { level: 2, name: '尺寸' }).waitFor());
    expect.soft((await controlProblems(operator)).filter((p) => p.includes('只有圖示')), '正常的頁面不該有違規').toEqual([]);
    const count = await operator.locator('.cn-button-size-icon').count();
    expect.soft(count, '按鈕的尺寸段找不到只有圖示的按鈕（自我檢查的前提）').toBeGreaterThan(0);
    await setStyle('.cn-button-size-icon', 'height:30px;width:30px');
    expect.soft((await controlProblems(operator)).some((p) => p.includes('只有圖示')), '只有圖示的按鈕高度不對沒被抓到').toBe(true);
  });

  test('代號頁的版面細節：字重標示、示範方塊內縮、區塊間距、標題與按鈕對齊、表格合併邊框', async () => {
    await openTokens();
    expect.soft(await weightLabelProblems(operator), '正常的字重示範不該有違規').toEqual([]);
    expect.soft(await demoInsetProblems(operator), '正常的示範方塊不該有違規').toEqual([]);
    expect.soft(await sectionGapProblems(operator), '正常的區塊間距不該有違規').toEqual([]);
    expect.soft(await cardHeaderAlignProblems(operator), '正常的卡片標題列不該有違規').toEqual([]);
    expect.soft(await tableAlignProblems(operator), '正常的表格不該有違規').toEqual([]);

    await setStyle('p[data-type="body-strong"]', 'font-weight:400');
    expect.soft((await weightLabelProblems(operator)).length, '寫加粗卻渲染成一般字重沒被抓到').toBeGreaterThan(0);
    await setStyle('[data-layer="page"]', 'margin:-16px');
    expect.soft((await demoInsetProblems(operator)).length, '示範方塊貼著卡片邊緣沒被抓到').toBeGreaterThan(0);
    await setStyle('[data-slot="single-section"]', 'margin-bottom:30px');
    expect.soft((await sectionGapProblems(operator)).length, '區塊間距不一致沒被抓到').toBeGreaterThan(0);
    await setStyle('[data-slot="card-action"]', 'margin-top:12px');
    expect.soft((await cardHeaderAlignProblems(operator)).length, '標題與按鈕沒有垂直置中沒被抓到').toBeGreaterThan(0);
    await setStyle('[data-density] table', 'border-collapse:separate;border-spacing:2px');
    expect.soft((await tableAlignProblems(operator)).some((p) => p.includes('合併邊框')), '表格沒有合併邊框沒被抓到').toBe(true);
  });

  test('總覽卡片的留白與預覽不被裁掉', async () => {
    await openOverview();
    expect.soft(await galleryCardSpacingProblems(operator), '正常的卡片留白不該有違規').toEqual([]);
    expect.soft(await previewClipProblems(operator), '正常的預覽不該有違規').toEqual([]);
    await setStyle('[data-slot="gallery-card"] > [data-slot="card-header"]', 'padding-top:40px');
    expect.soft((await galleryCardSpacingProblems(operator)).length, '卡片上下留白不一致沒被抓到').toBeGreaterThan(0);
    const clipped = await operator.evaluate(() => {
      const frame = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="gallery-card"] [data-slot="specimen"] > div')).find((el) => el.getBoundingClientRect().width > 1);
      // 只改高度（外框的寬度是縮放時寫上去的，一起拿掉外框寬度會是 0，量測就略過它）
      frame?.style.setProperty('height', '2px');
      return Boolean(frame);
    });
    expect.soft(clipped, '總覽找不到縮放預覽的外框（自我檢查的前提）').toBe(true);
    expect.soft((await previewClipProblems(operator)).some((p) => p.includes('超出外框')), '預覽被外框裁掉沒被抓到').toBe(true);
    await setStyle('[data-slot="gallery-card"] [data-slot="specimen"] > div', 'width:0;height:0');
    expect.soft((await previewClipProblems(operator)).some((p) => p.includes('沒有大小')), '預覽沒有大小沒被抓到').toBe(true);
  });

  test('頁首的垂直中線', async () => {
    await openTokens();
    expect.soft(await headerAlignProblems(operator), '正常的頁首不該有違規').toEqual([]);
    await setStyle('[data-slot="sidebar-trigger"]', 'transform:translateY(4px)');
    expect.soft((await headerAlignProblems(operator)).length, '側欄開關偏離中線沒被抓到').toBeGreaterThan(0);
  });

  test('頁首的分隔線', async () => {
    await openTokens();
    const line = '[data-slot="page-header"] > [data-slot="separator"]';
    expect.soft(await headerSeparatorProblems(operator), '正常的頁首不該有違規').toEqual([]);
    await setStyle(line, 'height:30px');
    expect.soft((await headerSeparatorProblems(operator)).some((p) => p.includes('1x16')), '分隔線高度不對沒被抓到').toBe(true);
    await clearStyle(line);
    await setStyle(line, 'transform:translateX(-60px)');
    expect.soft((await headerSeparatorProblems(operator)).some((p) => p.includes('之間')), '分隔線不在中間沒被抓到').toBe(true);
    await clearStyle(line);
    await operator.evaluate((sel) => document.querySelector(sel)?.remove(), line);
    expect.soft(await headerSeparatorProblems(operator), '少了分隔線沒被抓到').toEqual(['頁首沒有分隔線']);
  });

  test('外框（官方 dashboard-01 整頁）：四個部分與寬度', async () => {
    await open(operator, `${SHELL}?${THEME}`, shellReady());
    expect.soft(await shellProblems(operator), '正常的外框不該有違規').toEqual([]);
    const has = async (needle: string) => (await shellProblems(operator)).some((p) => p.includes(needle));
    const part = (slot: string) => `[data-slot="${slot}"]`;
    await setStyle(part('shell-aside'), 'display:none');
    expect.soft(await has('沒有全部看得到'), '少了右欄沒被抓到').toBe(true);
    await clearStyle(part('shell-aside'));
    await setStyle(part('shell-aside'), 'width:200px');
    expect.soft(await has('右欄寬'), '右欄寬度不對沒被抓到').toBe(true);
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

  test('官方原樣的頁：頁首兩端、分隔線、主要按鈕、輸入框與圖示按鈕照官方的值', async () => {
    await open(operator, `${SHELL}?${THEME}`, shellReady());
    expect.soft(await headerEdgeProblems(operator, OFFICIAL_SHELL), '正常的頁首不該有違規').toEqual([]);
    expect.soft(await headerSeparatorProblems(operator, OFFICIAL_SHELL), '正常的頁首不該有側欄開關與分隔線').toEqual([]);
    expect.soft(await controlProblems(operator, OFFICIAL_SHELL), '正常的外框不該有違規').toEqual([]);
    await setStyle('[data-slot="shell-header"] > div', 'padding-right:12px');
    expect.soft((await headerEdgeProblems(operator, OFFICIAL_SHELL)).length, '頁首右端離邊緣不是 24px 沒被抓到').toBeGreaterThan(0);
    await clearStyle('[data-slot="shell-header"] > div');
    // 展示站其他頁的規則（頁首有側欄開關與分隔線）套在官方頁首上會報錯：兩種基準確實不同
    expect.soft((await headerSeparatorProblems(operator, { ...OFFICIAL_SHELL, plain: false })).length, '頁首沒有側欄開關，當成有也不報錯').toBeGreaterThan(0);
    await setStyle('[data-slot="shell-header"] .cn-button-variant-default', 'height:40px');
    expect.soft((await controlProblems(operator, OFFICIAL_SHELL)).some((p) => p.includes('應為 28px')), '頁首主要按鈕用舊的 40px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="shell-header"] .cn-button-variant-default');

    await openList();
    expect.soft(await controlProblems(operator, OFFICIAL_LIST), '正常的資料列表不該有違規').toEqual([]);
    await setStyle('[data-slot="filter-bar"] input', 'height:36px');
    expect.soft((await controlProblems(operator, OFFICIAL_LIST)).some((p) => p.includes('應為 32px')), '搜尋框用舊的 36px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="filter-bar"] input');
    await setStyle('[data-slot="list-footer"] .cn-button-size-icon', 'width:36px;height:36px');
    expect.soft((await controlProblems(operator, OFFICIAL_LIST)).some((p) => p.includes('只有圖示')), '分頁按鈕用舊的 36px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="list-footer"] .cn-button-size-icon');
    await setStyle('[data-slot="filter-bar"] .cn-button-variant-default', 'height:40px');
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
      ['[data-slot="tabs-list"]', 'height:32px', '分頁籤列：高', '分頁籤列高度不對'],
      ['[data-slot="filter-bar"] [data-facet]', 'font-size:12.8px', '篩選按鈕：字級', '小按鈕用舊的 12.8px'],
      ['tbody [data-slot="badge"]', 'height:20px', '狀態標籤：高', '狀態標籤用舊的 20px'],
    ] as const) {
      await setStyle(selector, css);
      expect.soft(await has(needle), `${why}沒被抓到`).toBe(true);
      await clearStyle(selector);
    }
    // 滑鼠停留的對比與手機寬度的右緣：改回原本的錯，要抓得到
    expect.soft(await hoverContrastProblems(operator), '正常的按鈕不該有違規').toEqual([]);
    await setStyle('[data-slot="filter-bar"] .cn-button-variant-default', 'background-color:rgb(126, 136, 219)');
    expect.soft((await hoverContrastProblems(operator)).length, '停留時對比 3.27 沒被抓到').toBe(1);
    await clearStyle('[data-slot="filter-bar"] .cn-button-variant-default');
    await operator.setViewportSize({ width: 390, height: 900 });
    expect.soft(await narrowEdgeProblems(operator), '正常的手機寬度不該有違規').toEqual([]);
    await setStyle('[data-slot="filter-bar"] .cn-button-variant-default', 'margin-right:-11px');
    expect.soft((await narrowEdgeProblems(operator)).some((p) => p.includes('凸出')), '按鈕凸出 11px 沒被抓到').toBe(true);
    await clearStyle('[data-slot="filter-bar"] .cn-button-variant-default');
    await operator.setViewportSize(OFFICIAL.view);
    expect.soft(await officialPartProblems(operator, [{ name: '不存在', selector: '[data-slot="nope"]' }]), '找不到的元素沒被抓到').toEqual([expect.stringContaining('找不到')]);
    // 官方的根字級只在官方原樣的頁，展示站其他頁維持 14px
    await openTokens();
    expect.soft(await operator.evaluate(() => getComputedStyle(document.documentElement).fontSize), '展示站其他頁的根字級變了').toBe('14px');
  });

  test('區塊說明的上下留白、表格與卡片文字對齊、字級表的數值、尺寸示範的圖形', async () => {
    await openTokens();
    expect.soft(await noteSpacingProblems(operator), '正常的說明留白不該有違規').toEqual([]);
    expect.soft(await tableAlignProblems(operator), '正常的表格不該有違規').toEqual([]);
    expect.soft(await typeRowProblems(operator), '正常的字級表不該有違規').toEqual([]);
    expect.soft(await measureShapeProblems(operator), '正常的尺寸示範不該有違規').toEqual([]);

    await setStyle('[data-slot="card-content"] > p[data-type="hint"]', 'padding-bottom:2px');
    expect.soft((await noteSpacingProblems(operator)).length, '說明離下方比離上方近沒被抓到').toBeGreaterThan(0);
    await setStyle('[data-density] th', 'padding-left:50px');
    expect.soft((await tableAlignProblems(operator)).length, '表格第一格的文字左緣沒對齊沒被抓到').toBeGreaterThan(0);
    await setStyle('section[aria-labelledby="single-type"] span.truncate', 'font-size:40px');
    expect.soft((await typeRowProblems(operator)).length, '字級表的數值與渲染值不一致沒被抓到').toBeGreaterThan(0);
    await operator.evaluate(() => {
      const svg = document.querySelector('[data-slot="measure"] svg:not(:has(rect[rx]))');
      svg?.setAttribute('width', '99');
      svg?.setAttribute('height', '99');
    });
    expect.soft((await measureShapeProblems(operator)).length, '尺寸示範的圖形與數值不一致沒被抓到').toBeGreaterThan(0);
  });

  test('表格列高、內部文字、溢出、axe', async () => {
    await openTokens();
    expect.soft(await tableRowProblems(operator, 'comfortable'), '正常的寬鬆列高不該有違規').toEqual([]);
    await setStyle('[data-density] tbody td', 'height:70px');
    expect.soft((await tableRowProblems(operator, 'comfortable')).length, '資料列高度不對沒被抓到').toBeGreaterThan(0);
    await clearStyle('[data-density] tbody td');
    await operator.getByRole('radio', { name: '緊密' }).click();
    expect.soft((await tableRowProblems(operator, 'comfortable')).length, '緊密的列高被當成寬鬆沒被抓到').toBeGreaterThan(0);
    expect.soft(await tableRowProblems(operator, 'compact'), '緊密時的列高與表格內按鈕（28px）不該有違規').toEqual([]);
    await setStyle('[data-density] table .cn-button-size-default', 'height:40px');
    expect.soft((await tableRowProblems(operator, 'compact')).some((p) => p.includes('按鈕')), '緊密時表格內按鈕高度不對沒被抓到').toBe(true);
    await clearStyle('[data-density] table .cn-button-size-default');
    await operator.getByRole('radio', { name: '寬鬆' }).click();
    expect.soft((await tableRowProblems(operator, 'comfortable')).filter((p) => p.includes('按鈕')), '寬鬆時表格內按鈕（36px）不該有違規').toEqual([]);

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
    const axe = await axeProblems(operator);
    expect.soft(axe.length, 'axe 違規沒被抓到').toBeGreaterThan(0);
    expect.soft(axe.some((line) => line.includes('axe:image-alt') && line.includes('#noalt')), 'axe 的結果要寫出元素的選擇器').toBe(true);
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

  test('列的內距', async () => {
    await open(operator, `${BASE}/components/item?${THEME}`, () => operator.locator('[data-slot="item"]').first().waitFor());
    const marked = await operator.evaluate(() => {
      const el = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="item"]')).find((i) => i.getBoundingClientRect().width > 1 && !i.closest('[inert]') && i.querySelector('[data-slot="item-content"]'));
      el?.setAttribute('data-selfcheck', 'item');
      return Boolean(el);
    });
    expect.soft(marked, '找不到可以量測的列（自我檢查的前提）').toBe(true);
    expect.soft(await itemPaddingProblems(operator), '正常的列內距不該有違規').toEqual([]);
    await setStyle('[data-selfcheck="item"]', 'padding:0;min-height:0;height:20px');
    expect.soft((await itemPaddingProblems(operator)).length, '文字貼著列的邊框沒被抓到').toBeGreaterThan(0);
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
    // 舊的基準（版型示範的 44px 列、工具列左緣對齊表頭文字）套在官方原樣的表格上會報錯：兩種基準確實不同
    expect.soft((await dataTableProblems(operator)).some((p) => p.includes('應為 44px')), '官方的 49px 列被當成 44px 也不報錯').toBe(true);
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
    expect.soft((await primaryProblems(operator)).some((p) => p.includes('不在')), '主要動作在工具列卻當成頁首也不報錯').toBe(true);
    // 平常的頁面當成別的狀態來量，每一種都要抓得到
    for (const state of ['loading', 'error', 'empty'] as const) expect.soft((await listStateProblems(operator, state)).length, `沒有「${state}」的內容沒被抓到`).toBeGreaterThan(0);
    await operator.locator('[data-slot="filter-bar"] input').evaluate((el) => { (el as HTMLInputElement).disabled = true; });
    expect.soft(await listStateProblems(operator, 'normal'), '搜尋框被停用沒被抓到').toEqual(['搜尋與篩選不該停用']);
    await operator.evaluate(() => {
      const extra = document.createElement('button');
      extra.className = 'cn-button-variant-default';
      extra.textContent = '多出來的';
      document.querySelector('[data-slot="list-footer"]')!.append(extra);
    });
    expect.soft((await primaryProblems(operator, OFFICIAL_LIST)).length, '第二個主要動作沒被抓到').toBe(2);

    await openList('state=loading');
    await operator.locator('[data-facet]').first().evaluate((el) => { (el as HTMLButtonElement).disabled = false; });
    expect.soft(await listStateProblems(operator, 'loading'), '載入中時篩選沒有停用沒被抓到').toEqual(['搜尋與篩選應該停用']);

    await open(operator, `${SHELL}?${THEME}`, shellReady());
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
    expect.soft((await focusProblems(operator, ['[data-slot="page-name"]'])).length, '不能聚焦沒被抓到').toBe(1);
    await operator.addStyleTag({ content: '*, *::before, *::after { box-shadow: none !important; outline: none !important; }' });
    expect.soft((await focusProblems(operator, TABLE_CONTROLS)).length, '焦點看不見沒被抓到').toBe(TABLE_CONTROLS.length);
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

  test('截圖比對：樣式改了抓得到，沒有基準會失敗，開發機不比對', async () => {
    await openTokens();
    const file = 'selfcheck-baseline.png';
    const path = test.info().snapshotPath(file);
    mkdirSync(dirname(path), { recursive: true });
    const failure = async (buffer: Buffer): Promise<string> => compareToSnapshot(buffer, file).then(() => '', (error: Error) => error.message.split('\n')[0]);
    try {
      const before = await toCssScale(operator, await pageShot(operator));
      writeFileSync(path, before);
      expect.soft(await failure(before), '同一張圖比對不該有差異').toBe('');
      // 改一個元素的樣式：標題放大、變紅。比對必須抓得到
      await setStyle('[data-slot="card-title"] h2', 'font-size:28px;color:#ff0000');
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
