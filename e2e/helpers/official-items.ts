import type { Page } from '@playwright/test';

// 清單元件（Item、ItemGroup）的量測（#1709）。給 e2e/flows/design-system-official-items.e2e.ts 用。
// 官方值取自官方元件檔 src/components/reui/official/ui/item.tsx 的類別與官方設定（theme-official.css 的 --radius 0.625rem、--spacing 0.25rem）：
// size="sm"：px-3.5 py-3（14px、12px）、gap-3.5（14px）、rounded-2xl（18px）、border 四邊 1px；variant="outline" 的邊框色是 --border，"muted" 是透明。
// ItemGroup 裡有 sm 的列時 gap-2.5（10px）。官方元件沒有最小高。
// 沒有 data-official 的頁沒有 data-theme="reui"（全站帶 data-theme="reui" 的根節點都帶 data-official），那四條規則本來就對不到它，
// 這些頁的清單由 theme-linear.css 決定；量測看的是「有沒有排除條件都一樣」。

/** 展示站裡有清單的原型頁。 */
export const OFFICIAL_ITEM_PROTOTYPES: readonly string[] = [
  '/settings/design-system/prototypes/cases/case-1',
  '/settings/design-system/prototypes/cases/case-4',
  '/settings/design-system/prototypes/case-owner-view?who=owner&way=1&phase=before',
  '/settings/design-system/prototypes/asset-home?start=managed',
  '/settings/design-system/prototypes/asset-sale',
  '/settings/design-system/prototypes/asset-money',
  '/settings/design-system/prototypes/asset-docs',
  '/settings/design-system/prototypes/asset-matters',
];

/** 展示站裡沒有清單的原型頁：整頁是表單。ready 是打開後一定看得到的主要按鈕，用來確認頁面真的打開了。 */
export const NO_ITEM_PROTOTYPES: readonly { path: string; ready: string }[] = [
  { path: '/settings/design-system/prototypes/asset-entry', ready: '記下來' },
];

/** 修改前後差在這段排除條件。 */
const EXCLUDE = ':where(:not(:has([data-official])))';

/**
 * 對建置出的樣式裡那四條清單規則改選擇器；回改了幾條。
 * restore-old：拿掉排除條件（等於修改前）。unscoped：連「頁面有 data-theme="reui"」的前提也拿掉，對每一頁都生效。
 */
async function rewriteItemRules(page: Page, mode: 'restore-old' | 'unscoped'): Promise<number> {
  return page.evaluate(
    ([exclude, how]) => {
      let count = 0;
      const walk = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule) {
            const text = rule.selectorText;
            // 只認清單本身的 data-slot：dropdown-menu-item 之類的不算
            if (/\[data-slot=["']?item(-group)?["']?\]/.test(text) && text.includes(exclude)) {
              const old = text.split(exclude).join('');
              rule.selectorText = how === 'unscoped' ? old.replace(/:root:has\(\[data-theme=["']?reui["']?\]\)/g, '').trim() : old;
              count += 1;
            }
          }
          if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules);
        }
      };
      for (const sheet of Array.from(document.styleSheets)) walk(sheet.cssRules);
      return count;
    },
    [EXCLUDE, mode] as const,
  );
}

async function expectFourRules(page: Page, mode: 'restore-old' | 'unscoped'): Promise<void> {
  const count = await rewriteItemRules(page, mode);
  if (count !== 4) throw new Error(`帶排除條件的清單規則應有 4 條，實際 ${count} 條`);
}

/** 把排除條件拿掉，等於修改前的樣式。規則不是四條時丟錯：樣式檔改了，這支量測要跟著看。 */
export const restoreOldItemRules = (page: Page) => expectFourRules(page, 'restore-old');

/** 讓四條清單規則對每一頁都生效（沒有 data-official 的頁的自我檢查）。頁面要是剛載入的，沒有先改過規則。 */
export const unscopeItemRules = (page: Page) => expectFourRules(page, 'unscoped');

interface Measured {
  label: string;
  inGroup: boolean;
  last: boolean;
  size: string;
  variant: string;
  padding: string;
  columnGap: string;
  borders: string[];
  borderStyle: string;
  borderColor: string;
  radius: string;
  minHeight: string;
}

async function measure(page: Page): Promise<{ items: Measured[]; groupGaps: string[]; border: string }> {
  return page.evaluate(() => {
    const visible = (el: Element) => el.getBoundingClientRect().width > 0.5;
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="item"]'))
      .filter(visible)
      .map((el) => {
        const style = getComputedStyle(el);
        const group = el.closest('[data-slot="item-group"]');
        return {
          label: (el.textContent ?? '').trim().slice(0, 20),
          inGroup: group !== null,
          last: group !== null && Array.from(group.querySelectorAll('[data-slot="item"]')).at(-1) === el,
          size: el.dataset.size ?? '',
          variant: el.dataset.variant ?? '',
          padding: style.padding,
          columnGap: style.columnGap,
          borders: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
          borderStyle: style.borderTopStyle,
          borderColor: style.borderBottomColor,
          radius: style.borderTopLeftRadius,
          minHeight: style.minHeight,
        };
      });
    const groupGaps = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="item-group"]'))
      .filter(visible)
      .map((el) => getComputedStyle(el).rowGap);
    const probe = document.createElement('div');
    probe.style.borderBottom = '1px solid var(--border)';
    (document.querySelector('[data-official]') ?? document.body).appendChild(probe);
    const border = getComputedStyle(probe).borderBottomColor;
    probe.remove();
    return { items, groupGaps, border };
  });
}

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/** 官方頁：每一列與每一組清單等於官方元件的值。 */
export async function officialItemProblems(page: Page): Promise<string[]> {
  const { items, groupGaps, border } = await measure(page);
  const out: string[] = [];
  if (items.length === 0) out.push('找不到任何清單列');
  for (const item of items) {
    const say = (what: string, actual: string, want: string) => {
      if (actual !== want) out.push(`${item.label}：${what} ${actual}，官方 ${want}`);
    };
    say('size', item.size, 'sm');
    say('內距', item.padding, '12px 14px');
    say('欄間距', item.columnGap, '14px');
    say('邊框寬', item.borders.join(' '), '1px 1px 1px 1px');
    say('邊框樣式', item.borderStyle, 'solid');
    say('邊框色', item.borderColor, item.variant === 'muted' ? TRANSPARENT : border);
    say('圓角', item.radius, '18px');
    if (!['auto', '0px'].includes(item.minHeight)) out.push(`${item.label}：最小高 ${item.minHeight}，官方沒有`);
  }
  for (const gap of groupGaps) if (gap !== '10px') out.push(`清單：列距 ${gap}，官方 10px`);
  return out;
}

/** 清單列與清單組算出來的樣式，不含文字內容。給沒有 data-official 的頁比對修改前後用。 */
export async function itemStyles(page: Page): Promise<{ items: string[]; groupGaps: string[] }> {
  const { items, groupGaps } = await measure(page);
  return {
    items: items.map((item) => [item.padding, item.minHeight, item.borders.join(' '), item.radius, item.borderColor].join(' | ')),
    groupGaps,
  };
}

/** 版面：整頁不橫向捲動、清單列不超出自己、列與列不重疊、清單外面沒有另一層框。 */
export async function itemLayoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth) out.push('整頁橫向捲動');
    const framed = (el: Element) => {
      const s = getComputedStyle(el);
      const sides = [
        [s.borderTopWidth, s.borderTopColor],
        [s.borderRightWidth, s.borderRightColor],
        [s.borderBottomWidth, s.borderBottomColor],
        [s.borderLeftWidth, s.borderLeftColor],
      ];
      return sides.filter(([width, color]) => width !== '0px' && color !== 'rgba(0, 0, 0, 0)').length >= 3;
    };
    const items = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="item"]')).filter((el) => el.getBoundingClientRect().width > 0.5);
    items.forEach((item, i) => {
      const label = (item.textContent ?? '').trim().slice(0, 20);
      const box = item.getBoundingClientRect();
      if (item.scrollWidth > item.clientWidth + 1) out.push(`${label}：內容超出清單列`);
      for (const child of Array.from(item.querySelectorAll<HTMLElement>('*'))) {
        const rect = child.getBoundingClientRect();
        if (rect.width > 1 && rect.height > 1 && getComputedStyle(child).position !== 'absolute' && (rect.left < box.left - 1 || rect.right > box.right + 1 || rect.bottom > box.bottom + 1)) {
          out.push(`${label}：${child.tagName.toLowerCase()} 超出清單列`);
          break;
        }
      }
      for (const other of items.slice(i + 1)) {
        const b = other.getBoundingClientRect();
        if (box.left < b.right - 1 && b.left < box.right - 1 && box.top < b.bottom - 1 && b.top < box.bottom - 1) out.push(`${label}：和另一列重疊`);
      }
      for (let up = item.parentElement; up && up.tagName !== 'MAIN' && up !== document.body; up = up.parentElement) {
        if (framed(up)) out.push(`${label}：清單外面另有一層框（${up.tagName.toLowerCase()} ${up.getAttribute('data-slot') ?? ''}）`);
      }
      if (item.querySelector('[data-slot="item"], [data-slot="card"], [data-slot="alert"]')) out.push(`${label}：清單列裡另有一層框`);
    });
    return out;
  });
}
