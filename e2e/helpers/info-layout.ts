import type { Page } from '@playwright/test';

// 資訊頁版型（InfoTemplate）的區塊主從量測（#1132）。用這個版型的頁登記在 e2e/helpers/info-layout-coverage.ts，共用這一份，不複製。

/**
 * 資訊頁：右欄與內容區可分；頁首標題字級大於區塊標題，區塊標題大於內文。
 * 區塊沒有容器，靠留白分開：區塊之間的距離必須大於區塊標題到內容的距離。
 */
export function infoLayoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const root = document.querySelector<HTMLElement>('[data-template="info"]');
    if (!root) return ['找不到資訊頁'];
    const sections = Array.from(root.querySelectorAll<HTMLElement>('section[aria-labelledby]')).filter((s) => s.getBoundingClientRect().width > 1);
    if (sections.length === 0) out.push('找不到區塊');
    for (const [i, section] of sections.entries()) {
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
