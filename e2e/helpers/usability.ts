import AxeBuilder from '@axe-core/playwright';
import { errors, type Page } from '@playwright/test';

// 可用性基準（usability-baseline skill）的渲染檢查。框架無關：只看渲染後的 DOM。
// 回傳「規則 → 違規的節點數」，由測試和基準比對。條目編號對應 usability-baseline 的 references/checklist.md。

/** WCAG 2.2 的 A 與 AA。axe 的 target-size 屬於 wcag22aa（U7-1）。 */
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * 等換頁的過場結束（頁面有標題）才往下（#1433）。
 * 用戶端換頁時，框架先畫出新頁的內容，標題可能晚一點才補上：CI 量到 300 毫秒以上（換頁約 4000 次出現 3 次），
 * 有預先載入的頁每次約一個畫格。在這段時間掃描，會把過場當成「頁面沒有標題」。
 * 等到逾時不丟出例外（其他錯誤照常丟出）：照常往下掃描，由 document-title 規則回報，所以頁面真的沒有標題時測試仍然失敗。
 */
export async function waitForDocumentTitle(page: Page, timeout = 5_000): Promise<void> {
  await page.waitForFunction(() => document.title.trim() !== '', undefined, { timeout }).catch((error: unknown) => {
    if (!(error instanceof errors.TimeoutError)) throw error;
  });
}

/** 掃描整頁的 WCAG 2.2 A 與 AA，每個違規的元素一行（`axe:規則 選擇器`）。先等換頁的過場結束。 */
export async function axeViolations(page: Page, options: { titleTimeout?: number } = {}): Promise<string[]> {
  await waitForDocumentTitle(page, options.titleTimeout);
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  return violations.flatMap((v) => v.nodes.map((node) => `axe:${v.id} ${node.target.join(' ')}`));
}

/** axe 的違規：規則 id → 節點數（U2、U3、U8 的自動化條目）。 */
export async function axeCounts(page: Page, findings?: string[]): Promise<Record<string, number>> {
  await waitForDocumentTitle(page);
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  // 失敗訊息要看得出是哪個元素：節點的選擇器，color-contrast 另附前景色、背景色與對比值（和 focus-not-visible 的元素清單同一個用意）
  if (findings) {
    for (const v of result.violations) {
      for (const node of v.nodes) {
        const data = node.any.map((check) => check.data as { fgColor?: string; bgColor?: string; contrastRatio?: number; expectedContrastRatio?: string } | null).find((d) => d?.fgColor);
        const detail = data ? `（前景 ${data.fgColor}，背景 ${data.bgColor}，對比 ${data.contrastRatio}，要求 ${data.expectedContrastRatio}）` : '';
        findings.push(`axe:${v.id} ${node.target.join(' ')}${detail}`);
      }
    }
  }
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
 * 看得到的定義：同一個元素在有焦點與沒有焦點時，它自己或往上三層的外框、陰影、邊框色、底色有差別。
 * 沒有焦點的樣子用 Shift+Tab 移走焦點後量，再 Tab 回來，全程用鍵盤，所以 :focus-visible 的樣式會出現。
 * 另外，焦點元素的中心被別的元素蓋住（固定的頂部列、底部按鈕列）也算看不到。
 * 同一個元素只算一次（焦點少的頁面 Tab 會繞回來）。next dev 的開發工具按鈕（nextjs-portal）不是頁面的一部分，不算。
 */
export async function invisibleFocusCount(page: Page, limit = 30, found?: string[]): Promise<number> {
  /** 把目前焦點元素寫成一行字（標籤、名稱、class 前段），給 found 收集。只用在失敗時指出是哪個元件，不影響計數 */
  const describe = (reason: string) =>
    page.evaluate((why) => {
      const el = (window as unknown as { __uFocus?: HTMLElement | null }).__uFocus;
      if (!el) return `${why}：（沒有焦點元素）`;
      const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
      return `${why}：<${el.tagName.toLowerCase()}> 「${name}」 class=${(el.getAttribute('class') ?? '').slice(0, 80)}`;
    }, reason);
  const snapshot = () =>
    page.evaluate(() => {
      const w = window as unknown as { __uFocus?: HTMLElement | null };
      const el = w.__uFocus ?? null;
      if (!el) return '';
      const parts: string[] = [];
      let node: HTMLElement | null = el;
      for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
        const s = getComputedStyle(node);
        parts.push([s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.borderColor, s.backgroundColor].join('|'));
      }
      return parts.join('#');
    });
  // 量之前關掉轉場與動畫：antd 的焦點樣式有約 0.2 秒的轉場，轉場中途讀到的計算樣式取決於機器快慢，
  // 同一頁在不同機器會得到不同的數字。關掉後讀到的是最終樣式，結果固定。
  // 同時藏起 next dev 的開發工具按鈕（nextjs-portal，做法同 e2e/visual/screenshot.css）：它浮在左下角，會蓋住側欄的帳號按鈕，
  // 出現的時間又不固定，同一頁有時算「被蓋住」、有時不算。它不是產品畫面。
  await page.addStyleTag({
    content: '*, *::before, *::after { transition: none !important; animation: none !important; } nextjs-portal { display: none !important; }',
  });
  await page.locator('body').click({ position: { x: 1, y: 1 } }).catch(() => undefined);
  let count = 0;
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const w = window as unknown as { __uFocus?: HTMLElement | null; __uSeen?: Set<Element> };
      w.__uSeen ??= new Set();
      const el = document.activeElement as HTMLElement | null;
      w.__uFocus = el && el !== document.body ? el : null;
      if (!el || el === document.body || el.closest('nextjs-portal') || el.tagName.toLowerCase() === 'nextjs-portal') return 'none';
      if (w.__uSeen.has(el)) return 'none';
      w.__uSeen.add(el);
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return 'none';
      const covered = ([fx, fy]: number[]) => {
        const x = Math.min(Math.max(rect.left + rect.width * fx, 0), window.innerWidth - 1);
        const y = Math.min(Math.max(rect.top + rect.height * fy, 0), window.innerHeight - 1);
        const top = document.elementFromPoint(x, y);
        return top !== null && top !== el && !el.contains(top) && !top.contains(el);
      };
      // 地圖（canvas）很大，上面本來就有標籤，中心剛好有一個標籤不算看不到，四個角落的內側也都被蓋住才算。其他元素只看中心
      const points = el.tagName === 'CANVAS' ? [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] : [[0.5, 0.5]];
      return points.every(covered) ? 'covered' : 'ok';
    });
    if (state === 'none') continue;
    if (state === 'covered') {
      count += 1;
      found?.push(await describe('被別的元素蓋住'));
      continue;
    }
    const focused = await snapshot();
    await page.keyboard.press('Shift+Tab');
    const unfocused = await snapshot();
    await page.keyboard.press('Tab');
    if (focused === unfocused) {
      count += 1;
      found?.push(await describe('聚焦前後樣式相同'));
    }
  }
  return count;
}
