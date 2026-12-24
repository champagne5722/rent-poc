import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { clickUntil } from '../helpers/ui';

// [DEBUG-1433] 暫時的量測第 3 版（加大次數），合併前刪掉。同一次執行比兩組：
// 對照組：一般的瀏覽器，框架照預設把頁面標題延後送出。
// 實驗組：瀏覽器的 User-Agent 多一段 TitleProbeBlocking，next.config.ts 暫時設 htmlLimitedBots: /TitleProbeBlocking/，
//         所以伺服器對這一組不延後送出標題（和正式修法 htmlLimitedBots: /.*/ 對所有瀏覽器的效果相同）。
// 只量測與記錄，沒有斷言：結果印在輸出的 [DEBUG-1433] 那幾行。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const DETAIL = '/settings/design-system/prototypes/cases/case-1';
const LABELS = ['草稿', '簽署中', '生效中', '退租中', '結算中', '已結案', '已放棄', '已終止', '已到期'];
// 前兩輪對照組合計換頁 900 次，內容出現時沒有標題 3 次（每次 300 毫秒）。這一輪每組換頁約 2000 次，才分得出兩組的差別。
const FAST_ROUNDS = Number(process.env.PROBE_FAST_ROUNDS ?? 223);
const AXE_ROUNDS = Number(process.env.PROBE_AXE_ROUNDS ?? 20);

/** 頁面內記錄「有沒有標題」每一次的變化。時間用動畫時間軸：Playwright 固定時鐘時它照常前進。 */
const RECORDER = () => {
  const log: { t: number; has: boolean; path: string; badge: string | null }[] = [];
  (window as unknown as { __titleLog: typeof log }).__titleLog = log;
  let has: boolean | null = null;
  const check = () => {
    const now = document.title.trim() !== '';
    if (now === has) return;
    has = now;
    log.push({ t: Number(document.timeline.currentTime), has: now, path: location.pathname, badge: document.querySelector('[data-slot="page-heading"] [data-slot="badge"]')?.textContent ?? null });
  };
  new MutationObserver(check).observe(document, { childList: true, subtree: true, characterData: true });
  check();
};

const stateGroup = (page: Page) => page.getByRole('radiogroup', { name: '切換案件狀態' });
const switchTo = async (page: Page, label: string) => {
  await clickUntil(stateGroup(page).getByRole('radio', { name: label }), stateGroup(page).getByRole('radio', { name: label, checked: true }));
  await expect(page.locator('[data-slot="page-heading"] [data-slot="badge"]')).toHaveText(label);
};

/** 從頁面的紀錄算出每一段沒有標題的長度（毫秒）。第一筆是首次載入，不算。shown：標題消失的那一刻，畫面上是不是已經是新頁的內容（狀態標籤和標題回來時相同）。 */
const gapsOf = async (page: Page) =>
  page.evaluate(() => {
    const log = (window as unknown as { __titleLog: { t: number; has: boolean; path: string; badge: string | null }[] }).__titleLog;
    const out: { ms: number; path: string; shown: boolean }[] = [];
    for (let i = 1; i < log.length - 1; i++)
      if (!log[i].has && log[i + 1].has) out.push({ ms: log[i + 1].t - log[i].t, path: log[i + 1].path.split('/').pop() ?? '', shown: log[i].badge !== null && log[i].badge === log[i + 1].badge && log[i].path === log[i + 1].path });
    return out;
  });

const describeGaps = (gaps: { ms: number; path: string; shown: boolean }[]) => {
  const sorted = gaps.map((g) => g.ms).sort((a, b) => a - b);
  const long = gaps.filter((g) => g.ms >= 100);
  const byPage: Record<string, number> = {};
  for (const g of long) byPage[g.path] = (byPage[g.path] ?? 0) + 1;
  const mid = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : 0;
  const short = gaps.filter((g) => g.ms < 100);
  return (
    `沒有標題的區間 ${gaps.length} 段（最短 ${Math.round(sorted[0] ?? 0)}、中位數 ${mid}、最長 ${Math.round(sorted.at(-1) ?? 0)} 毫秒）；` +
    `100 毫秒以上 ${long.length} 段 ${JSON.stringify(byPage)}，其中標題消失時新頁內容已出現的 ${long.filter((g) => g.shown).length} 段；` +
    `不到 100 毫秒 ${short.length} 段，其中標題消失時新頁內容已出現的 ${short.filter((g) => g.shown).length} 段`
  );
};

async function probe(browser: Browser, name: string, options: { blocking: boolean; rounds: number; axe: boolean }) {
  const context = await newUserContext(browser, { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  await context.addInitScript(RECORDER);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (options.blocking) {
    const userAgent = `${await page.evaluate(() => navigator.userAgent)} TitleProbeBlocking`;
    await cdp.send('Emulation.setUserAgentOverride', { userAgent });
  }
  await signIn(page, OPERATOR_EMAIL);
  await page.goto(DETAIL);
  await expect(page.locator('[data-official] [data-slot="prototype-banner"]')).toContainText('原型，假資料');
  const sentUserAgent = await page.evaluate(() => navigator.userAgent.includes('TitleProbeBlocking'));
  let emptyAtContent = 0;
  const emptyLabels: Record<string, number> = {};
  const axeHits: string[] = [];
  let navs = 0;
  for (let round = 0; round < options.rounds; round++) {
    for (const label of LABELS) {
      await switchTo(page, label);
      navs++;
      if (options.axe) {
        // 和原測試相同的寫法：內容換好就掃描
        const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        for (const v of violations) for (const node of v.nodes) axeHits.push(`${label} axe:${v.id} ${node.target.join(' ')}`);
      } else if ((await page.title()).trim() === '') {
        emptyAtContent++;
        emptyLabels[label] = (emptyLabels[label] ?? 0) + 1;
      }
      // 等標題回來才換下一頁，每一次換頁的起點都相同
      await page.waitForFunction(() => document.title.trim() !== '', undefined, { timeout: 30_000 });
    }
  }
  const gaps = await gapsOf(page);
  const group = `${options.blocking ? '實驗組（不延後送標題）' : '對照組（預設）'}${sentUserAgent === options.blocking ? '' : '【User-Agent 沒有照設定送出】'}`;
  if (options.axe) {
    const titleHits = axeHits.filter((h) => h.includes('axe:document-title'));
    console.log(`[DEBUG-1433] ${name}｜${group}：照原測試掃描 ${navs} 次；document-title ${titleHits.length} 次（${((titleHits.length / navs) * 100).toFixed(1)}%）；其他違規 ${axeHits.length - titleHits.length} 次；${describeGaps(gaps)}`);
  } else {
    console.log(`[DEBUG-1433] ${name}｜${group}：換頁 ${navs} 次；內容出現時沒有標題 ${emptyAtContent} 次（${((emptyAtContent / navs) * 100).toFixed(1)}%）${JSON.stringify(emptyLabels)}；${describeGaps(gaps)}`);
  }
  await context.close();
}

test('[DEBUG-1433] 量測第 3 版：延後與不延後送出標題，換頁後沒有標題的次數', async ({ browser }) => {
  test.setTimeout(1_500_000);
  await probe(browser, '一 內容出現就讀標題', { blocking: false, rounds: FAST_ROUNDS, axe: false });
  await probe(browser, '一 內容出現就讀標題', { blocking: true, rounds: FAST_ROUNDS, axe: false });
  await probe(browser, '二 照原測試掃描', { blocking: true, rounds: AXE_ROUNDS, axe: true });
  await probe(browser, '二 照原測試掃描', { blocking: false, rounds: Math.ceil(AXE_ROUNDS / 2), axe: true });
});
