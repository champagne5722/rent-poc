import type { Page } from '@playwright/test';

// 資訊頁的區塊主從量測（#1132）。展示站的資訊頁與引導式建立（e2e/flows/design-system-reui.e2e.ts）、
// 已遷移的真實資訊頁（e2e/helpers/info-layout-coverage.ts 登記的測試）共用同一份，不複製。

/**
 * 資訊頁：右欄與內容區可分；頁首標題字級大於區塊標題，區塊標題大於內文。區塊之間怎麼分開依主題（InfoTemplate.tsx 的 Section）：
 * - ReUI 版（data-theme="reui"）：每個區塊在有邊框或底色與頁面底不同的容器內。
 * - Linear 版：沒有容器，靠留白。區塊之間的距離必須大於區塊標題到內容的距離。
 * 真實頁面換成 ReUI 版時，容器的規則自動套用。
 */
export function infoLayoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const root = document.querySelector<HTMLElement>('[data-template="info"]');
    if (!root) return ['找不到資訊頁'];
    const transparent = (color: string) => color === 'transparent' || /rgba\(.*,\s*0\)$/.test(color);
    const pageBg = getComputedStyle(root).backgroundColor;
    const sections = Array.from(root.querySelectorAll<HTMLElement>('section[aria-labelledby]')).filter((s) => s.getBoundingClientRect().width > 1);
    if (sections.length === 0) out.push('找不到區塊');
    const reui = document.querySelector('[data-theme="reui"]') !== null;
    for (const section of reui ? sections : []) {
      // 版型有兩種寫法：card 包住 section，或 section 包住 card。標題一定在 card 裡，所以從標題往上找包住它的 card
      const heading = section.getAttribute('aria-labelledby') ? document.getElementById(section.getAttribute('aria-labelledby') as string) : null;
      const container = (heading?.closest('[data-slot="card"]') ?? section.closest('[data-slot="card"]') ?? section) as HTMLElement;
      const style = getComputedStyle(container);
      const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0 && style.getPropertyValue(`border-${side.toLowerCase()}-style`) !== 'none');
      const hasRing = style.boxShadow !== 'none';
      const differentBg = !transparent(style.backgroundColor) && style.backgroundColor !== pageBg;
      if (!hasBorder && !hasRing && !differentBg) out.push(`區塊「${section.getAttribute('aria-labelledby')}」不在有邊框或底色的容器內`);
    }
    for (const [i, section] of (reui ? [] : sections).entries()) {
      const next = sections[i + 1];
      const inner = parseFloat(getComputedStyle(section).rowGap) || 0;
      if (!next || next.parentElement !== section.parentElement) continue;
      const between = next.getBoundingClientRect().top - section.getBoundingClientRect().bottom;
      if (!(between > inner)) out.push(`區塊「${section.getAttribute('aria-labelledby')}」和下一個區塊的間距 ${between}px 不大於區塊內的間距 ${inner}px`);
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
    const body = root.querySelector<HTMLElement>('[data-slot="card-content"]') ?? sections[0]?.querySelector<HTMLElement>('dd, td, label');
    if (!h1) out.push('找不到頁首標題（h1）');
    if (sections.length > 0 && !h2) out.push('找不到區塊標題（h2）');
    if (sections.length > 0 && !body) out.push('找不到區塊的內文');
    if (h1 && h2 && body) {
      const [t, s, b] = [h1, h2, body].map((el) => parseFloat(getComputedStyle(el).fontSize));
      if (!(t > s)) out.push(`頁首標題 ${t}px 不大於區塊標題 ${s}px`);
      if (!(s > b)) out.push(`區塊標題 ${s}px 不大於內文 ${b}px`);
    }
    return out;
  });
}
