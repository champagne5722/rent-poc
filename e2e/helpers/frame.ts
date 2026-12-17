import type { Page } from '@playwright/test';

// 後台外框的捲動結構檢查（對齊 Linear，規格在 docs/ui/linear-parity.md 的「捲動結構」）。
// 只看渲染後的 DOM 與 computed style，不依賴 class 名稱：工作區卡片是 <main> 地標，捲動區是卡片內可捲動且內容超出的元素。
// 回傳「規則 → 違規數」，規則名稱以 frame: 開頭，和可用性基準一起比對；基準全部是 0。

/** 卡片離視窗邊的距離（Linear 量到 8px），容許 1px 的誤差。 */
const CARD_INSET = 8;

/** 量捲動前後時用的矮視窗：內容短的頁面也會超出，L4 才量得到。量完恢復原尺寸。 */
const SHORT_VIEWPORT_HEIGHT = 480;

export async function frameViolations(page: Page): Promise<Record<string, number>> {
  const original = page.viewportSize();
  if (original) await page.setViewportSize({ width: original.width, height: SHORT_VIEWPORT_HEIGHT });
  try {
    return await measureFrame(page);
  } finally {
    if (original) await page.setViewportSize(original);
  }
}

async function measureFrame(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async (inset) => {
    const counts: Record<string, number> = {};
    const add = (key: string, n = 1) => (counts[key] = (counts[key] ?? 0) + n);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

    // L1 視窗不捲動
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc.scrollHeight > doc.clientHeight + 1) add('frame:document-scrolls');

    // 找不到工作區卡片或捲動區時算違規，不讓檢查空轉通過
    const main = document.querySelector('main');
    if (!main) {
      add('frame:no-main');
      return counts;
    }
    const card = main.getBoundingClientRect();
    // L2 卡片四邊可見（桌機寬度才有外距）
    if (innerWidth >= 768 && (card.top < inset - 1 || card.bottom > innerHeight - inset + 1)) add('frame:card-edge-hidden');

    // L3 卡片內只有一個主要捲動區：寬度過半、內容超出的捲動元素。窄的側欄、資訊區自己捲動不算
    const scrollers = Array.from(main.querySelectorAll<HTMLElement>('*')).filter(
      (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1 && el.clientWidth > card.width * 0.5,
    );
    if (scrollers.length > 1) add('frame:multiple-scroll-regions', scrollers.length - 1);
    const scroller = scrollers[0];
    if (!scroller) {
      add('frame:no-scroll-region');
      return counts;
    }

    // L5 捲軸不改變內容寬度
    if (!getComputedStyle(scroller).scrollbarGutter.startsWith('stable')) add('frame:scrollbar-gutter');

    // L4 卡片邊、頁首、底部按鈕列、資訊區（捲動區以外的卡片內元素）捲到底時不動
    const chrome = Array.from(main.querySelectorAll<HTMLElement>('header, footer, [aria-label="進度與摘要"]')).filter((el) => !scroller.contains(el));
    const tops = () => [main.getBoundingClientRect().top, main.getBoundingClientRect().bottom, ...chrome.map((el) => el.getBoundingClientRect().top)];
    const before = tops();
    scroller.scrollTop = scroller.scrollHeight;
    await nextFrame();
    const after = tops();
    scroller.scrollTop = 0;
    const moved = before.filter((top, i) => Math.abs(top - after[i]) > 1).length;
    if (moved > 0) add('frame:chrome-moved', moved);
    return counts;
  }, CARD_INSET);
}
