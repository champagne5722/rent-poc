import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { newUserContext, signIn } from '../baseline/session';
import { clickUntil } from '../helpers/ui';

// [DEBUG-1433] 暫時的量測第 4 版，合併前刪掉。同一次執行比兩組：
// 對照組：一般的瀏覽器，框架照預設把頁面標題延後送出。
// 實驗組：瀏覽器的 User-Agent 多一段 TitleProbeBlocking，next.config.ts 暫時設 htmlLimitedBots: /TitleProbeBlocking/，
//         所以伺服器對這一組不延後送出標題（和正式修法 htmlLimitedBots: /.*/ 對所有瀏覽器的效果相同）。
// 這一版多一個「分段到達」的情境：測試裡開一個轉送用的小伺服器，把換頁的回應一列一列隔 40 毫秒送給瀏覽器，
// 讓「內容先到、標題晚到」或「標題先到、內容晚到」每次都發生，不靠運氣。
// 只量測與記錄，沒有斷言：結果印在輸出的 [DEBUG-1433] 那幾行。

const OPERATOR_EMAIL = process.env.BASELINE_OPERATOR_EMAIL ?? 'e2e-operator@example.com';
const UPSTREAM = new URL(process.env.BASE_URL ?? 'http://localhost:3410');
const DETAIL = '/settings/design-system/prototypes/cases/case-1';
const LABELS = ['草稿', '簽署中', '生效中', '退租中', '結算中', '已結案', '已放棄', '已終止', '已到期'];
const TITLE_TEXT = '租房雲端管理平台';
const DRIP_MS = 40;
const DRIP_ITERATIONS = Number(process.env.PROBE_DRIP_ITERATIONS ?? 4);
const LAP_ITERATIONS = Number(process.env.PROBE_LAP_ITERATIONS ?? 60);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 轉送用的小伺服器：其他請求原樣轉送；換頁的請求（RSC: 1，不是預先載入）收完整個回應後，一列一列隔 DRIP_MS 送出。 */
async function startDripProxy() {
  const samples: string[] = [];
  let dripped = 0;
  const server = http.createServer((req, res) => {
    const navigation = req.method === 'GET' && req.headers.rsc === '1' && req.headers['next-router-prefetch'] === undefined;
    // host 改成應用程式自己的位址：伺服器看到的請求和平常一樣
    const headers = { ...req.headers, host: UPSTREAM.host };
    if (navigation) headers['accept-encoding'] = 'identity';
    const upstream = http.request({ host: UPSTREAM.hostname, port: UPSTREAM.port, method: req.method, path: req.url, headers }, (up) => {
      if (!navigation) {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      up.on('data', (chunk: Buffer) => chunks.push(chunk));
      up.on('end', () => {
        const body = Buffer.concat(chunks);
        const responseHeaders = { ...up.headers };
        delete responseHeaders['content-length'];
        res.writeHead(up.statusCode ?? 502, responseHeaders);
        // 依換行切成一列一列（換行留在每一列的結尾）
        const parts: Buffer[] = [];
        let start = 0;
        for (let i = 0; i < body.length; i++) {
          if (body[i] === 0x0a) {
            parts.push(body.subarray(start, i + 1));
            start = i + 1;
          }
        }
        if (start < body.length) parts.push(body.subarray(start));
        dripped++;
        if (samples.length < 3) {
          const titleRows = parts.map((p, i) => (p.toString('utf8').includes(TITLE_TEXT) ? i : -1)).filter((i) => i >= 0);
          const biggest = parts.reduce((best, p, i) => (p.length > parts[best].length ? i : best), 0);
          samples.push(`${(req.url ?? '').split('?')[0].split('/').pop()}：共 ${parts.length} 列、${body.length} 位元組，編碼 ${String(up.headers['content-encoding'] ?? '無')}，含標題文字的列 ${JSON.stringify(titleRows)}，最大的一列是第 ${biggest} 列（${parts[biggest].length} 位元組）`);
        }
        void (async () => {
          for (const part of parts) {
            res.write(part);
            await sleep(DRIP_MS);
          }
          res.end();
        })();
      });
    });
    upstream.on('error', () => {
      res.statusCode = 502;
      res.end();
    });
    req.pipe(upstream);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { origin: `http://localhost:${port}`, samples, count: () => dripped, close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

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

/** 這一頁載入以來，每一段沒有標題的長度（毫秒）。第一筆是首次載入，不算。shown：標題消失的那一刻，畫面上是不是已經是新頁的內容。 */
const gapsOf = async (page: Page) =>
  page.evaluate(() => {
    const log = (window as unknown as { __titleLog: { t: number; has: boolean; path: string; badge: string | null }[] }).__titleLog;
    const out: { ms: number; shown: boolean }[] = [];
    for (let i = 1; i < log.length - 1; i++)
      if (!log[i].has && log[i + 1].has) out.push({ ms: log[i + 1].t - log[i].t, shown: log[i].badge !== null && log[i].badge === log[i + 1].badge && log[i].path === log[i + 1].path });
    return out;
  });

async function probe(browser: Browser, name: string, options: { blocking: boolean; iterations: number; laps: number; origin?: string }) {
  const context = await newUserContext(browser, { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  await context.addInitScript(RECORDER);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  if (options.blocking) {
    const userAgent = `${await page.evaluate(() => navigator.userAgent)} TitleProbeBlocking`;
    await cdp.send('Emulation.setUserAgentOverride', { userAgent });
  }
  await signIn(page, OPERATOR_EMAIL);
  const empty = Array.from({ length: options.laps }, () => 0);
  const navs = Array.from({ length: options.laps }, () => 0);
  const emptyLabels: Record<string, number> = {};
  const gaps: { ms: number; shown: boolean }[] = [];
  let sentUserAgent = false;
  for (let iteration = 0; iteration < options.iterations; iteration++) {
    // 每一輪都重新開頁，和原測試相同：第 1 圈的每一頁都是這次開頁以來第一次到
    await page.goto(`${options.origin ?? ''}${DETAIL}`);
    await expect(page.locator('[data-official] [data-slot="prototype-banner"]')).toContainText('原型，假資料');
    sentUserAgent = await page.evaluate(() => navigator.userAgent.includes('TitleProbeBlocking'));
    for (let lap = 0; lap < options.laps; lap++) {
      for (const label of LABELS) {
        await switchTo(page, label);
        navs[lap]++;
        if ((await page.title()).trim() === '') {
          empty[lap]++;
          emptyLabels[label] = (emptyLabels[label] ?? 0) + 1;
        }
        // 等標題回來才換下一頁，每一次換頁的起點都相同
        await page.waitForFunction(() => document.title.trim() !== '', undefined, { timeout: 30_000 });
      }
    }
    gaps.push(...(await gapsOf(page)));
  }
  const group = `${options.blocking ? '實驗組（不延後送標題）' : '對照組（預設）'}${sentUserAgent === options.blocking ? '' : '【User-Agent 沒有照設定送出】'}`;
  const long = gaps.filter((g) => g.ms >= 100).map((g) => Math.round(g.ms)).sort((a, b) => a - b);
  const short = gaps.filter((g) => g.ms < 100);
  const perLap = navs.map((n, lap) => `第 ${lap + 1} 圈換頁 ${n} 次、內容出現時沒有標題 ${empty[lap]} 次`).join('；');
  console.log(
    `[DEBUG-1433] ${name}｜${group}：重新開頁 ${options.iterations} 次；${perLap}；各狀態 ${JSON.stringify(emptyLabels)}；` +
      `沒有標題 100 毫秒以上的區間 ${long.length} 段（最短 ${long[0] ?? 0}、中位數 ${long[Math.floor(long.length / 2)] ?? 0}、最長 ${long.at(-1) ?? 0} 毫秒），其中標題消失時新頁內容已出現的 ${gaps.filter((g) => g.ms >= 100 && g.shown).length} 段；` +
      `不到 100 毫秒的 ${short.length} 段，其中標題消失時新頁內容已出現的 ${short.filter((g) => g.shown).length} 段`,
  );
  await context.close();
}

test('[DEBUG-1433] 量測第 4 版：換頁的回應分段到達時，延後與不延後送出標題的差別', async ({ browser }) => {
  test.setTimeout(1_500_000);
  const proxy = await startDripProxy();
  try {
    await probe(browser, '一 回應分段到達', { blocking: false, iterations: DRIP_ITERATIONS, laps: 1, origin: proxy.origin });
    await probe(browser, '一 回應分段到達', { blocking: true, iterations: DRIP_ITERATIONS, laps: 1, origin: proxy.origin });
    console.log(`[DEBUG-1433] 轉送伺服器：分段送出的換頁回應 ${proxy.count()} 個；前三個的內容：${proxy.samples.join('｜')}`);
  } finally {
    await proxy.close();
  }
  await probe(browser, '二 一般情況，重新開頁後走兩圈', { blocking: false, iterations: LAP_ITERATIONS, laps: 2 });
  await probe(browser, '二 一般情況，重新開頁後走兩圈', { blocking: true, iterations: LAP_ITERATIONS, laps: 2 });
});
