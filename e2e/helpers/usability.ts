import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

// 可用性基準（.claude/skills/usability-baseline）的渲染檢查。框架無關：只看渲染後的 DOM。
// 回傳「規則 → 違規的節點數」，由測試和基準比對。條目編號對應 usability-baseline 的 references/checklist.md。

/** WCAG 2.2 的 A 與 AA。axe 的 target-size 屬於 wcag22aa（U7-1）。 */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** axe 的違規：規則 id → 節點數（U2、U3、U8 的自動化條目）。 */
export async function axeCounts(page: Page): Promise<Record<string, number>> {
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return Object.fromEntries(result.violations.map((v) => [`axe:${v.id}`, v.nodes.length]));
}

/**
 * 觸控為主的畫面（前台）裡，按鈕與連結小於 44px 的數量（U7-1，front-site-ui C3）。
 * 後台的 24px 下限由 axe 的 target-size 規則檢查（WCAG 2.5.8，含間距的例外），不在這裡量。
 * 只量按鈕與連結本身：輸入框、下拉選單的可點範圍是外框，量內層元素會誤報。段落內的行內連結是例外。
 */
export async function smallTouchTargetCount(page: Page, min = 44): Promise<number> {
  return page.evaluate((minSize) => {
    let count = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('a[href], button, [role="button"], [role="link"]'))) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden') continue;
      if (el.tagName === 'A' && style.display === 'inline' && el.closest('p, li')) continue;
      if (rect.width < minSize || rect.height < minSize) count += 1;
    }
    return count;
  }, min);
}

/**
 * 用 Tab 走過前 limit 個焦點，數焦點看不到的次數（U8-3，WCAG 2.4.7 與 2.4.11）。
 * 看不到：沒有 outline 也沒有 box-shadow，或焦點元素的中心被別的元素蓋住（固定的頂部列、底部按鈕列）。
 */
export async function invisibleFocusCount(page: Page, limit = 30): Promise<number> {
  await page.locator('body').click({ position: { x: 1, y: 1 } }).catch(() => undefined);
  let count = 0;
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press('Tab');
    const invisible = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = getComputedStyle(el);
      const hasRing = (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
      // 有些元件把焦點框畫在外層（例如 antd 的輸入框外框），往上找三層
      let wrapperRing = false;
      let node: HTMLElement | null = el.parentElement;
      for (let depth = 0; node && depth < 3 && !wrapperRing; depth += 1, node = node.parentElement) {
        const s = getComputedStyle(node);
        wrapperRing = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none';
      }
      const cx = Math.min(Math.max(rect.left + rect.width / 2, 0), window.innerWidth - 1);
      const cy = Math.min(Math.max(rect.top + rect.height / 2, 0), window.innerHeight - 1);
      const top = document.elementFromPoint(cx, cy);
      const covered = top !== null && top !== el && !el.contains(top) && !top.contains(el);
      return !(hasRing || wrapperRing) || covered;
    });
    if (invisible) count += 1;
  }
  return count;
}
