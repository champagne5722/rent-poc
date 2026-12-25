import type { Page } from '@playwright/test';

// 官方外框的尺寸量測（#1222，#1392 抽出共用）：展示站的「外框」「資料列表」（e2e/flows/design-system-reui.e2e.ts）
// 與換成官方外觀的正式頁（e2e/flows/case-list-official.e2e.ts）用同一份目標值與同一個量法。

/** 根字級（px）。 */
const ROOT_FONT = 16;
/** 寬與高容許的差（px）。 */
const TOLERANCE = 1;

/** 一個元素要量的值。寬只在官方是固定寬時寫；沒寫的不量。單位 px，字重是數字，內距照 CSS 的寫法。 */
export interface PartSize {
  name: string;
  selector: string;
  w?: number;
  h?: number;
  font?: number;
  weight?: number;
  pad?: string;
  /** 元素的最後一個子元素是圖示時的內距（官方的切換鈕帶展開圖示，右內距縮成 10px）；沒寫就和 pad 相同。 */
  padTrailingIcon?: string;
  gap?: number;
  radius?: number;
}
/** 外框的元素：兩頁都有。側欄的內容寬 255：256 扣掉 1px 的線。 */
export const OFFICIAL_SHELL_PARTS: readonly PartSize[] = [
  { name: '側欄', selector: '[data-slot="sidebar-container"]', w: 256, pad: '0px' },
  { name: '工作區（貼齊，沒有圓角）', selector: '[data-slot="sidebar-inset"]', radius: 0 },
  // 組織按鈕用 data-sidebar 找：業者身分的切換組織按鈕外面包著 DropdownMenuTrigger，它的 data-slot 會蓋掉按鈕自己的 data-slot，data-sidebar 不會被蓋掉。
  { name: '組織', selector: '[data-slot="sidebar-header"] [data-sidebar="menu-button"]', w: 239, h: 48, font: 14, pad: '8px 12px', padTrailingIcon: '8px 10px 8px 12px', gap: 8, radius: 19.6 },
  { name: '組織標誌', selector: '[data-slot="sidebar-header"] .aspect-square', w: 32, h: 32, radius: 14 },
  { name: '組織名稱', selector: '[data-slot="sidebar-header"] span.font-medium', font: 14, weight: 500 },
  { name: '選單群組', selector: '[data-slot="sidebar-group"]', w: 255, pad: '8px' },
  { name: '選單群組標題', selector: '[data-slot="sidebar-group-label"]', w: 239, h: 32, font: 12, weight: 500, pad: '0px 12px', radius: 19.6 },
  { name: '選單項目', selector: '[data-slot="sidebar-content"] [data-slot="sidebar-menu-button"]:not([data-active="true"])', w: 239, h: 32, font: 14, weight: 400, gap: 8, radius: 19.6 },
  { name: '選單圖示', selector: '[data-slot="sidebar-content"] [data-slot="sidebar-menu-button"] svg', w: 16, h: 16 },
  { name: '使用者', selector: '[data-slot="sidebar-footer"] button', w: 239, h: 48, font: 14, weight: 400, pad: '8px 10px 8px 12px', gap: 8, radius: 14 },
  { name: '頁首', selector: '[data-slot="shell-header"]', h: 64, gap: 8 },
  { name: '側欄開關', selector: '[data-slot="shell-header"] [data-slot="sidebar-trigger"]', w: 28, h: 28, radius: 18 },
  { name: '頁首的分隔線', selector: '[data-slot="shell-header"] [data-slot="separator"]', w: 1, h: 16 },
  { name: '麵包屑的上一層', selector: '[data-slot="breadcrumb-link"]', font: 14, weight: 400 },
  { name: '麵包屑的這一頁', selector: '[data-slot="breadcrumb-page"]', h: 20, font: 14, weight: 400 },
  { name: '頁面標題', selector: '[data-slot="page-heading"] h1', h: 32, font: 24, weight: 600 },
  { name: '標題下的說明', selector: '[data-slot="page-heading"] p', h: 24, font: 16, weight: 400 },
];

/**
 * 官方原樣的頁（#1222）：每個元素的寬、高、字級、字重、內距、間距、圓角等於官方頁量到的值，根字級是 16px。
 * 同一種元素有很多個時量第一個看得到的；找不到也算違規。給 report 時把量到的值印在測試輸出，審閱時拿來和官方的值並排（CI 的 usability 工作）。
 */
export async function officialPartProblems(page: Page, parts: readonly PartSize[], report?: string): Promise<string[]> {
  const { problems, rows } = await page.evaluate(
    ([list, root, tolerance]) => {
      const out: string[] = [];
      const measured: string[] = [];
      const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
      if (rootSize !== root) out.push(`根字級 ${rootSize}px，應為 ${root}px`);
      for (const part of list) {
        const el = Array.from(document.querySelectorAll<HTMLElement>(part.selector)).find((e) => e.getBoundingClientRect().width > 0.5);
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
        const wantPad = part.padTrailingIcon !== undefined && el.lastElementChild?.tagName.toLowerCase() === 'svg' ? part.padTrailingIcon : part.pad;
        if (wantPad !== undefined && style.padding !== wantPad) out.push(`${part.name}：內距 ${style.padding}，官方 ${wantPad}`);
      }
      return { problems: out, rows: measured };
    },
    [parts, ROOT_FONT, TOLERANCE] as const,
  );
  if (report) console.log([`【尺寸】${report}（${page.viewportSize()?.width} 寬）：名稱 | 寬x高 | 字級 | 字重 | 內距 | 間距 | 圓角`, ...rows].join('\n'));
  return problems;
}
