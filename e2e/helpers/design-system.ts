import type { Page } from '@playwright/test';

// 設計系統 v2 的渲染後量測（設計系統草案第七節「數值真的和設計系統一樣」）。
// 只看渲染後的尺寸與 computed style：頁首列、列表的列、按鈕的高度，外框的尺寸與底色，以及畫面上出現的字級。
// 數值的來源是 src/components/reui/theme-linear.css；這裡另寫一份，主題被改動而沒有同步時檢查才會失敗。
// 回傳違規的說明，一則一行；沒有違規是空陣列。

/** 字級只有七級：尺寸與字重的組合（px／weight）。 */
export const TYPE_SCALE = ['24/600', '20/600', '15/600', '15/400', '13/500', '13/400', '12/500'] as const;

export const DS_METRICS = {
  headerHeight: 44,
  rowHeight: 44,
  buttonHeight: 28,
  sidebarItemHeight: 28,
  sidebarWidth: 244,
  cardInset: 8,
  cardRadius: 12,
  windowBackground: 'rgb(239, 239, 240)',
  cardBackground: 'rgb(249, 249, 250)',
  brand: '#5e6ad2',
} as const;

export interface DesignSystemExpectation {
  /** 這一頁至少要有幾列（列表的列）。空狀態的頁面是 0。 */
  minRows: number;
  /** 內容欄的區段標題（h2），由上而下。空狀態的頁面是空的。 */
  sections: readonly string[];
}

export async function designSystemViolations(page: Page, expectation: DesignSystemExpectation): Promise<string[]> {
  return page.evaluate(
    ([metrics, scale, expected]) => {
      const out: string[] = [];
      const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
      const height = (el: Element) => el.getBoundingClientRect().height;
      const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 1 && rect.height > 1 && style.visibility !== 'hidden' && style.display !== 'none';
      };

      const main = document.querySelector('main');
      if (!main) return ['找不到工作區卡片（main）'];
      if (!document.querySelector('[data-ds="linear"]')) out.push('這一頁沒有用設計系統 v2 的頁面範本（找不到 data-ds="linear"）');

      // 主題：強調色只有一個變數
      const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim().toLowerCase();
      if (brand !== metrics.brand) out.push(`強調色 --brand 是「${brand}」，應為 ${metrics.brand}`);

      // 外框：視窗底色、卡片底色、卡片離視窗 8px、圓角 12px、側欄 244px
      const card = main.getBoundingClientRect();
      const cardStyle = getComputedStyle(main);
      const wrapper = main.parentElement;
      if (wrapper && getComputedStyle(wrapper).backgroundColor !== metrics.windowBackground) out.push(`視窗底色是 ${getComputedStyle(wrapper).backgroundColor}，應為 ${metrics.windowBackground}`);
      if (cardStyle.backgroundColor !== metrics.cardBackground) out.push(`工作區卡片底色是 ${cardStyle.backgroundColor}，應為 ${metrics.cardBackground}`);
      if (!near(card.top, metrics.cardInset) || !near(innerHeight - card.bottom, metrics.cardInset) || !near(innerWidth - card.right, metrics.cardInset)) {
        out.push(`工作區卡片離視窗上、下、右是 ${card.top}、${innerHeight - card.bottom}、${innerWidth - card.right}px，應為 ${metrics.cardInset}px`);
      }
      if (parseFloat(cardStyle.borderTopLeftRadius) !== metrics.cardRadius) out.push(`工作區卡片圓角是 ${cardStyle.borderTopLeftRadius}，應為 ${metrics.cardRadius}px`);
      if (!near(card.left, metrics.sidebarWidth)) out.push(`側欄寬 ${card.left}px，應為 ${metrics.sidebarWidth}px`);

      // 頁首列：卡片頂端那一列，高 44px，只有一個
      const headers = Array.from(main.querySelectorAll('header')).filter((el) => visible(el) && near(el.getBoundingClientRect().right, card.right - 1));
      if (headers.length !== 1) out.push(`卡片內滿寬的頁首列有 ${headers.length} 個，應為 1 個`);
      for (const el of headers) if (!near(height(el), metrics.headerHeight)) out.push(`頁首列高 ${height(el)}px，應為 ${metrics.headerHeight}px`);
      if (headers[0] && headers[0].querySelector('h1')) out.push('頁首列裡有 h1：頁首列只放 13px 的頁面名稱，大標題在內容欄');

      // 列表的列：高 44px
      const rows = Array.from(main.querySelectorAll('[data-slot="item"]')).filter(visible);
      if (rows.length < expected.minRows) out.push(`列表的列有 ${rows.length} 列，至少要 ${expected.minRows} 列`);
      for (const el of rows) if (!near(height(el), metrics.rowHeight)) out.push(`列高 ${height(el)}px，應為 ${metrics.rowHeight}px：「${(el.textContent ?? '').slice(0, 20)}」`);

      // 列上的事實、次要欄位與統計格的名稱不得被截斷：只有使用者自己的資料（地址、名稱，data-copy="data"）可以截短
      const clipped = (el: Element) => el.scrollWidth > el.clientWidth + 1;
      for (const el of Array.from(main.querySelectorAll('[data-slot="item"] [data-slot="badge"], [data-slot="item"] > span, [data-slot="overview-stat"] > div')).filter(visible)) {
        if (clipped(el)) out.push(`文字被截斷：「${(el.textContent ?? '').slice(0, 30)}」`);
      }

      // 捲動區必須能用鍵盤聚焦，內容沒有連結時才捲得動
      // 後台外框自己也有同名的標記（AppShell），這裡要的是範本裡真正會捲動的那一個
      const scroller = main.querySelector('[data-ds="linear"] [data-scroll-region="workspace"]');
      if (!scroller) out.push('找不到捲動區（data-scroll-region="workspace"）');
      else if ((scroller as HTMLElement).tabIndex !== 0) out.push('捲動區不能用鍵盤聚焦（tabindex 不是 0）');

      // 列表的列必須在 role="list" 的容器裡
      for (const el of Array.from(main.querySelectorAll('[role="listitem"]'))) {
        if (el.parentElement?.getAttribute('role') !== 'list') out.push(`列不在 role="list" 的容器裡：「${(el.textContent ?? '').slice(0, 20)}」`);
      }

      // 區段：標題與順序
      const titles = Array.from(main.querySelectorAll('section > div > h2')).filter(visible).map((el) => (el.textContent ?? '').trim());
      if (titles.join('｜') !== expected.sections.join('｜')) out.push(`區段是「${titles.join('、')}」，應為「${expected.sections.join('、')}」`);

      // 按鈕（卡片內）：高 28px。側欄項目：高 28px
      for (const el of Array.from(main.querySelectorAll('[data-slot="button"]')).filter(visible)) {
        if (!near(height(el), metrics.buttonHeight)) out.push(`按鈕高 ${height(el)}px，應為 ${metrics.buttonHeight}px：「${(el.textContent ?? '').slice(0, 20)}」`);
      }
      for (const el of Array.from(document.querySelectorAll('[data-sidebar="menu-button"]')).filter(visible)) {
        if (!near(height(el), metrics.sidebarItemHeight)) out.push(`側欄項目高 ${height(el)}px，應為 ${metrics.sidebarItemHeight}px：「${(el.textContent ?? '').slice(0, 20)}」`);
      }

      // 字級：整個畫面（側欄加卡片）看得到的文字，尺寸與字重只能是七級之一
      const found = new Map<string, string>();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const sample = (node.textContent ?? '').trim();
        const el = node.parentElement;
        if (!sample || !el || el.closest('script, style, noscript, nextjs-portal')) continue;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        // 只給報讀器的文字（sr-only）是 1px 的裁切盒，不算看得到
        if (rect.width <= 1 || rect.height <= 1 || style.visibility === 'hidden') continue;
        const key = `${parseFloat(style.fontSize)}/${style.fontWeight}`;
        if (!found.has(key)) found.set(key, sample.slice(0, 20));
      }
      for (const [key, sample] of found) if (!(scale as readonly string[]).includes(key)) out.push(`字級 ${key} 不在七級之內：「${sample}」`);

      return out;
    },
    [DS_METRICS, TYPE_SCALE, expectation] as const,
  );
}
