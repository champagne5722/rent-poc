import type { Page } from '@playwright/test';

// 外框的捲動結構檢查，有兩種模式（FrameMode）：後台外框（workspace，對齊 Linear，規格在 docs/ui/linear-parity.md 的「捲動結構」）與官方外框（official，#1392）。
// 只看渲染後的 DOM 與 computed style，不依賴 class 名稱：workspace 模式的工作區卡片是 <main> 地標；official 模式的工作區從 [data-slot="sidebar-inset"] 量。主要捲動區都是工作區內最外層的寬捲動容器。
// 回傳「規則 → 違規數」，規則名稱以 frame: 開頭，和可用性基準一起比對；基準全部是 0。

/** 卡片離視窗邊的距離（Linear 量到 8px），容許 1px 的誤差。 */
const CARD_INSET = 8;

/** 主要捲動區的最小寬度：卡片寬度的一半（規格 L3 的「寬度過半」）。比它窄的是側欄或資訊區 */
const MAIN_SCROLLER_MIN_RATIO = 0.5;

/**
 * workspace：後台外框（浮起的工作區卡片），量 L1 到 L5。
 * official：官方外框（sidebar-07，#1392），工作區是 SidebarInset，沒有浮起的卡片、捲軸寬度照官方範例，所以只量 L1（視窗不捲動）、
 * L3（只有一個主要捲動區）、L4（頁首不動、不靠 sticky）。量法和 workspace 同一份。
 */
export type FrameMode = 'workspace' | 'official';

export async function frameViolations(page: Page, mode: FrameMode = 'workspace'): Promise<Record<string, number>> {
  return page.evaluate(async ([inset, minRatio, frameMode]) => {
    const official = frameMode === 'official';
    const counts: Record<string, number> = {};
    const add = (key: string, n = 1) => (counts[key] = (counts[key] ?? 0) + n);
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

    // L1 視窗不捲動
    const doc = document.scrollingElement ?? document.documentElement;
    if (doc.scrollHeight > doc.clientHeight + 1) add('frame:document-scrolls');

    // 找不到工作區卡片或捲動區時算違規，不讓檢查空轉通過
    const main = document.querySelector<HTMLElement>(official ? '[data-slot="sidebar-inset"]' : 'main');
    if (!main) {
      add('frame:no-main');
      return counts;
    }
    const card = main.getBoundingClientRect();
    // L2 卡片四邊可見（桌機寬度才有外距）
    if (!official && innerWidth >= 768 && (card.top < inset - 1 || card.bottom > innerHeight - inset + 1)) add('frame:card-edge-hidden');

    // L3 卡片內只有一個主要捲動區。主要捲動區是最外層的寬捲動容器（寬度過半、overflow 是 auto 或 scroll），
    // 不管內容現在有沒有超出；其他寬的捲動容器內容超出時算多一個。窄的側欄、資訊區自己捲動不算
    const wide = Array.from(main.querySelectorAll<HTMLElement>('*')).filter(
      (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.clientWidth > card.width * minRatio,
    );
    const scroller = wide[0];
    if (!scroller) {
      add('frame:no-scroll-region');
      return counts;
    }
    const extra = wide.slice(1).filter((el) => el.scrollHeight > el.clientHeight + 1).length;
    if (extra > 0) add('frame:multiple-scroll-regions', extra);

    // L5 捲軸不改變內容寬度
    if (!official && !getComputedStyle(scroller).scrollbarGutter.startsWith('stable')) add('frame:scrollbar-gutter');

    // L4 頁首與按鈕列不得放在捲動區裡靠 sticky 固定：黏在底部的元素，或黏在頂部且含頁面標題的元素
    for (const el of Array.from(scroller.querySelectorAll<HTMLElement>('*'))) {
      const style = getComputedStyle(el);
      if (style.position !== 'sticky') continue;
      if (style.bottom !== 'auto' || el.querySelector('h1')) add('frame:sticky-chrome');
    }

    // L4 卡片邊、頁首、底部按鈕列、資訊區（捲動區以外的卡片內元素）捲到底時不動。
    // 內容短的頁面先在捲動區尾端暫時放一塊高的空白，保證捲得動，量完移除
    const chrome = Array.from(main.querySelectorAll<HTMLElement>('header, footer, [aria-label="屬性"]')).filter((el) => !scroller.contains(el));
    const tops = () => [main.getBoundingClientRect().top, main.getBoundingClientRect().bottom, ...chrome.map((el) => el.getBoundingClientRect().top)];
    const spacer = document.createElement('div');
    spacer.style.cssText = 'height:2000px;flex:none';
    scroller.append(spacer);
    const original = scroller.scrollTop;
    const before = tops();
    scroller.scrollTop = scroller.scrollHeight;
    await nextFrame();
    const after = tops();
    if (scroller.scrollTop === 0) add('frame:not-scrollable');
    spacer.remove();
    scroller.scrollTop = original;
    await nextFrame();
    const moved = before.filter((top, i) => Math.abs(top - after[i]) > 1).length;
    if (moved > 0) add('frame:chrome-moved', moved);
    return counts;
  }, [CARD_INSET, MAIN_SCROLLER_MIN_RATIO, mode] as const);
}
