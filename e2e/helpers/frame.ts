import type { Page } from '@playwright/test';

// 後台外框的捲動結構檢查（對齊 Linear，規格在 docs/ui/linear-parity.md 的「捲動結構」）。
// 只看渲染後的 DOM 與 computed style，不依賴 class 名稱：工作區卡片是 <main> 地標，捲動區是卡片內可捲動且內容超出的元素。
// 回傳「規則 → 違規數」，規則名稱以 frame: 開頭，和可用性基準一起比對；基準全部是 0。

/** 卡片離視窗邊的距離（Linear 量到 8px），容許 1px 的誤差。 */
const CARD_INSET = 8;

export async function frameViolations(page: Page): Promise<Record<string, number>> {
  const before = await page.evaluate((inset) => {
    const counts: Record<string, number> = {};
    const add = (key: string) => (counts[key] = (counts[key] ?? 0) + 1);
    const se = document.scrollingElement ?? document.documentElement;
    // L1 視窗不捲動
    if (se.scrollHeight > se.clientHeight + 1) add('frame:document-scrolls');

    const main = document.querySelector('main');
    if (!main) return { counts, chrome: [] as number[], hasScroller: false };
    const card = main.getBoundingClientRect();
    // L2 卡片四邊可見（桌機寬度才有外距）
    if (innerWidth >= 768) {
      if (card.top < inset - 1 || card.bottom > innerHeight - inset + 1) add('frame:card-edge-hidden');
    }

    // L3 卡片內只有一個主要捲動區：寬度過半的、內容超出的捲動元素。窄的側欄、資訊區自己捲動不算
    const scrollers = Array.from(main.querySelectorAll<HTMLElement>('*')).filter((el) => {
      const style = getComputedStyle(el);
      return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1 && el.clientWidth > card.width * 0.4;
    });
    if (scrollers.length > 1) counts['frame:multiple-scroll-regions'] = scrollers.length - 1;
    const scroller = scrollers[0];
    if (!scroller) return { counts, chrome: [] as number[], hasScroller: false };
    // L5 捲軸不改變內容寬度
    if (getComputedStyle(scroller).scrollbarGutter !== 'stable' && !getComputedStyle(scroller).scrollbarGutter.startsWith('stable')) add('frame:scrollbar-gutter');

    // L4 頁首、底部按鈕列、資訊區（捲動區以外的卡片內元素）捲到底時不動：先記下位置，捲到底再比
    const chromeEls = Array.from(main.querySelectorAll<HTMLElement>('header, footer, [aria-label="進度與摘要"]')).filter((el) => !scroller.contains(el));
    (window as unknown as { __frameChrome: HTMLElement[] }).__frameChrome = chromeEls;
    (window as unknown as { __frameScroller: HTMLElement }).__frameScroller = scroller;
    const chrome = [card.top, card.bottom, ...chromeEls.map((el) => el.getBoundingClientRect().top)];
    scroller.scrollTop = scroller.scrollHeight;
    return { counts, chrome, hasScroller: true };
  }, CARD_INSET);

  if (!before.hasScroller) return before.counts;
  // 等一個 frame，讓捲動與 sticky 的位置更新
  const after = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) =>
        requestAnimationFrame(() => {
          const w = window as unknown as { __frameChrome: HTMLElement[]; __frameScroller: HTMLElement };
          const card = document.querySelector('main')!.getBoundingClientRect();
          const tops = [card.top, card.bottom, ...w.__frameChrome.map((el) => el.getBoundingClientRect().top)];
          w.__frameScroller.scrollTop = 0;
          resolve(tops);
        }),
      ),
  );
  const counts = { ...before.counts };
  const moved = before.chrome.filter((top, i) => Math.abs(top - after[i]) > 1).length;
  if (moved > 0) counts['frame:chrome-moved'] = moved;
  return counts;
}
