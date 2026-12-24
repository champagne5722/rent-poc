import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { FIXED_ENVIRONMENT, newUserContext, signIn } from '../baseline/session';
import { clickUntil } from '../helpers/ui';

// [DEBUG-1433] 暫時的量測，合併前刪掉。量「切換案件狀態後，頁面有多久沒有標題」，以及照原測試的寫法掃描時抓到幾次 document-title。
// 只量測與記錄，沒有斷言：結果印在輸出的 [DEBUG-1433] 那幾行。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const DETAIL = '/settings/design-system/prototypes/cases/case-1';
const LABELS = ['草稿', '簽署中', '生效中', '退租中', '結算中', '已結案', '已放棄', '已終止', '已到期'];
const ROUNDS = Number(process.env.PROBE_ROUNDS ?? 20);
const AXE_ROUNDS = Number(process.env.PROBE_AXE_ROUNDS ?? 10);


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

/** 從頁面的紀錄算出每一段沒有標題的長度（毫秒）與發生在哪一頁。 */
const gapsOf = async (page: Page) =>
  page.evaluate(() => {
    const log = (window as unknown as { __titleLog: { t: number; has: boolean; path: string; badge: string | null }[] }).__titleLog;
    const out: { ms: number; path: string; badge: string | null }[] = [];
    for (let i = 0; i < log.length - 1; i++) if (!log[i].has && log[i + 1].has) out.push({ ms: log[i + 1].t - log[i].t, path: log[i + 1].path.split('/').pop() ?? '', badge: log[i + 1].badge });
    return out;
  });

const describeGaps = (gaps: { ms: number; path: string; badge: string | null }[]) => {
  const sorted = gaps.map((g) => g.ms).sort((a, b) => a - b);
  const byPage: Record<string, number> = {};
  for (const g of gaps) byPage[`${g.path}(${g.badge ?? '?'})`] = (byPage[`${g.path}(${g.badge ?? '?'})`] ?? 0) + 1;
  const mid = sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : 0;
  return `頁面記到沒有標題的區間 ${gaps.length} 段，長度最短 ${Math.round(sorted[0] ?? 0)}、中位數 ${mid}、最長 ${Math.round(sorted.at(-1) ?? 0)} 毫秒；各頁 ${JSON.stringify(byPage)}`;
};

async function probe(name: string, context: BrowserContext, options: { rounds: number; axe: boolean; cpu?: number }) {
  await context.addInitScript(RECORDER);
  const page = await context.newPage();
  await signIn(page, OPERATOR_EMAIL);
  if (options.cpu) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: options.cpu });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(DETAIL);
  await expect(page.locator('[data-official] [data-slot="prototype-banner"]')).toContainText('原型，假資料');
  let emptyAtScan = 0;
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
        emptyAtScan++;
        emptyLabels[label] = (emptyLabels[label] ?? 0) + 1;
        await page.waitForFunction(() => document.title.trim() !== '', undefined, { timeout: 10_000 });
      }
    }
  }
  const gaps = await gapsOf(page);
  if (options.axe) {
    const titleHits = axeHits.filter((h) => h.includes('axe:document-title'));
    console.log(`[DEBUG-1433] ${name}：換頁後照原測試掃描 ${navs} 次；document-title ${titleHits.length} 次（${((titleHits.length / navs) * 100).toFixed(1)}%）；其他違規 ${axeHits.length - titleHits.length} 次；${describeGaps(gaps)}；${JSON.stringify(titleHits.slice(0, 12))}`);
  } else {
    console.log(`[DEBUG-1433] ${name}：換頁 ${navs} 次；內容出現時沒有標題 ${emptyAtScan} 次（${((emptyAtScan / navs) * 100).toFixed(1)}%），各狀態 ${JSON.stringify(emptyLabels)}；${describeGaps(gaps)}`);
  }
  await context.close();
}

test('[DEBUG-1433] 量測：切換案件狀態後頁面沒有標題的時間', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const size = { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } };
  await probe('甲 固定時鐘（和原測試相同），內容出現就讀標題', await newUserContext(browser, size), { rounds: ROUNDS, axe: false });
  await probe('乙 真實時鐘，內容出現就讀標題', await browser.newContext({ ...FIXED_ENVIRONMENT, ...size }), { rounds: ROUNDS, axe: false });
  await probe('丙 固定時鐘，處理器放慢 4 倍，內容出現就讀標題', await newUserContext(browser, size), { rounds: ROUNDS, axe: false, cpu: 4 });
  await probe('丁 固定時鐘，照原測試掃描', await newUserContext(browser, size), { rounds: AXE_ROUNDS, axe: true });
  await probe('戊 固定時鐘，處理器放慢 4 倍，照原測試掃描', await newUserContext(browser, size), { rounds: Math.ceil(AXE_ROUNDS / 2), axe: true, cpu: 4 });
});
