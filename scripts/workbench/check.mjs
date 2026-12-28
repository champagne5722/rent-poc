// 換上去之前的檢查。check() 不開瀏覽器，inspectPage() 真的把頁面打開。任何一項不過，看板就不換。
//   node scripts/workbench/check.mjs --stage <剛產生的資料夾> [--previous <上次成功.json>] [--accept-smaller]
// 結果寫到 <stage>/check.json。結束碼：0 全過；1 有一項不過；其他是檢查程式自己壞了。
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { redact } from './text.mjs';

// 少於上次成功的這個比例就不換：GitHub 只回一部分、清單被清空、紀錄的格式換了，都會先在這裡看到。
export const KEEP_AT_LEAST = 0.7;
export const COUNTS = { tickets: '票與改動', needs: '使用者做得到的事', examples: '驗收例子', decisions: '你說過的事', designs: '設計圖', adrs: '決策', checks: '查得到的自動檢查', walked: '示範站自動走查的項目' };
const clock = (iso) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hourCycle: 'h23', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)).replace(/\s/g, ' ');
const KINDS = { can: '做得到', walk: '做好了，差走一次', half: '做一部分', bug: '有已知的錯', todo: '還沒做', broken: '壞了' };

export function readData(html) {
  const text = html.match(/<script type="application\/json" id="board-data">([\s\S]*?)<\/script>/)?.[1];
  if (!text || !html.trimEnd().endsWith('</html>')) throw new Error('看板的檔案不完整');
  return JSON.parse(text);
}

/** previous 是上次成功時記下的件數；history、oldHistory 是更新後與更新前的歷史。 */
export function check({ files, counts, previous = null, history = null, oldHistory = null, acceptSmaller = false }) {
  const results = [];
  const add = (name, bad, good) => results.push({ name, ok: !bad.length, detail: bad.length ? bad.join('；') : good });

  const leaks = Object.entries(files).flatMap(([name, text]) => Object.entries(redact(text).found).map(([kind, n]) => `${name} 有 ${kind} ${n} 處`));
  add('沒有電子郵件、金鑰、本機路徑與個資', leaks, `掃過 ${Object.keys(files).join('、')} 全文，0 處`);

  let board = null;
  try { board = readData(files['看板.html']); } catch (error) { add('看板的檔案完整', [error.message]); return { results, board }; }

  const less = Object.entries(COUNTS).flatMap(([k, name]) => {
    const [now, was] = [counts[k] ?? 0, previous?.counts?.[k] ?? 0];
    if (!now) return [`${name}是 0`];
    return !acceptSmaller && now < was * KEEP_AT_LEAST ? [`${name}從 ${was} 變成 ${now}`] : [];
  });
  add('件數合理', less, `${Object.entries(COUNTS).map(([k, name]) => `${name} ${counts[k]}`).join('、')}${previous ? '' : '（沒有上一次可以比）'}`);

  const all = board.features.flatMap((f) => f.abilities);
  const sums = Object.entries(board.scopes).flatMap(([key, s]) => {
    const mine = all.filter((a) => a.scope === key);
    const wrong = Object.keys(KINDS).filter((k) => (s.kinds[k] ?? 0) !== mine.filter((a) => a.gate.kind === k).length);
    return s.total !== mine.length || wrong.length ? [`「${s.name}」的總數和逐件數出來的不同`] : [];
  });
  add('總數和逐件數出來的相同', sums, `${all.length} 件`);

  const late = previous && Date.parse(board.takenAt) < Date.parse(previous.takenAt) ? ['這份資料比現在看板上的還舊'] : [];
  if (Date.parse(board.takenAt) > Date.now() + 5 * 60_000) late.push('資料的時間在未來');
  add('資料比現在看板上的新', late, previous ? `這一份 ${clock(board.takenAt)}，原本 ${clock(previous.takenAt)}` : clock(board.takenAt));

  if (oldHistory) {
    const kept = Object.keys(history?.days ?? {}).sort();
    const lost = Object.keys(oldHistory.days).filter((d) => !kept.includes(d) && d > (kept[0] ?? ''));
    add('歷史沒有變少', [...(lost.length ? [`少了 ${lost.length} 天`] : []), ...(Object.keys(oldHistory.passed).some((k) => !history?.passed?.[k]) ? ['少了以前通過的紀錄'] : [])], `${kept.length} 天`);
  }
  return { results, board };
}

/** 真的打開頁面。斷網開，確定不靠外面的東西。 */
export async function inspectPage(file, board) {
  const { chromium } = await import('@playwright/test');
  // 測試用的瀏覽器會隨套件換版而不見，不見時用這台電腦的 Chrome
  const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  const url = pathToFileURL(file).href;
  const results = [];
  const all = board.features.flatMap((f) => f.abilities);
  const taken = clock(board.takenAt);
  const at = (hours) => new Date(Date.parse(board.takenAt) + hours * 36e5);
  const errors = [];
  const open = async (hours) => {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true, locale: 'zh-TW' })).newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.setFixedTime(at(hours));
    await page.goto(url);
    await page.locator('main h1, main dl').first().waitFor();
    return page;
  };
  const move = (page, hash) => page.evaluate((h) => { window.location.hash = h; return new Promise((done) => { setTimeout(done, 40); }); }, hash);
  const attempt = async (name, fn) => { try { const { bad, good } = await fn(); results.push({ name, ok: !bad.length, detail: bad.length ? bad.slice(0, 3).join('；') : good }); } catch (error) { results.push({ name, ok: false, detail: errors.length ? `頁面出錯：${errors[0]}` : `檢查做不下去：${error.message.split('\n')[0]}` }); } };

  try {
    await Promise.all([
      attempt('五個頁面都打得開', async () => {
        const page = await open(0.01);
        const bad = [];
        for (const v of ['overview', 'product', 'features', 'time', 'decisions']) {
          await move(page, `#/${v}`);
          if ((await page.locator('main').innerText()).trim().length < 80) bad.push(`${v} 是空的`);
        }
        return { bad: [...bad, ...errors.map((e) => `頁面出錯：${e}`)], good: '沒有錯誤，也沒有空白頁' };
      }),
      attempt('清單和詳情一致', async () => {
        const page = await open(0.01);
        const bad = [];
        for (const [key, s] of Object.entries(board.scopes)) {
          if (!s.total) continue;
          await move(page, `#/features?scope=${key}&by=gap`);
          const shown = await page.evaluate((names) => names.map((n) => document.querySelector(`main [role=group][aria-label="${n}"]`)?.querySelectorAll('[data-row]').length ?? 0), Object.values(KINDS));
          const want = Object.keys(KINDS).map((k) => s.kinds[k] ?? 0);
          if (shown.join() !== want.join()) bad.push(`「${s.name}」清單上是 ${shown.join('/')}，算出來是 ${want.join('/')}`);
        }
        for (const a of all) {
          await move(page, `#/features?scope=${a.scope}&open=${a.id}`);
          const r = await page.evaluate(() => {
            const row = document.querySelector('main [aria-current=true][data-row]'); const v = document.querySelector('[data-verdict]');
            return row && v && { id: row.dataset.row, row: row.lastElementChild.firstElementChild.textContent, verdict: v.textContent, mark: row.querySelector('svg').getAttribute('class') === v.querySelector('svg').getAttribute('class') };
          });
          const same = r && r.id === a.id && r.mark && (a.gate.ok ? r.row === '' && r.verdict.startsWith('可以給') : r.row.startsWith(a.gate.brief) && r.verdict.startsWith('還不能給'));
          if (!same) bad.push(`${a.id} 清單和詳情說的不同`);
        }
        return { bad, good: `${all.length} 件逐件打開，不一致 0 件` };
      }),
      attempt('看得出資料是幾點的，太久沒更新會自己標出來', async () => {
        const bad = [];
        const [fresh, old] = await Promise.all([open(board.staleHours - 0.1), open(board.staleHours + 0.1)]);
        await fresh.getByText(`資料時間 ${taken}`).waitFor({ timeout: 5000 }).catch(() => bad.push('找不到資料時間'));
        if (await fresh.getByText('沒有更新').count()) bad.push('還沒到時間就標過期');
        await old.getByText(`這一頁已經 ${board.staleHours} 小時沒有更新`).waitFor({ timeout: 5000 }).catch(() => bad.push('過了時間沒有標出來'));
        return { bad, good: `資料時間 ${taken}；把時鐘撥到 ${board.staleHours} 小時後，頁面標出「沒有更新」` };
      }),
    ]);
  } finally { await browser.close(); }
  return results;
}

async function main() {
  const { values: opt } = parseArgs({ options: { stage: { type: 'string' }, previous: { type: 'string' }, 'old-history': { type: 'string' }, 'accept-smaller': { type: 'boolean', default: false } } });
  const text = (name) => readFileSync(path.join(opt.stage, name), 'utf8');
  const maybe = (file) => (file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
  const { results, board } = check({
    files: Object.fromEntries(['看板.html', 'leaks.md', 'leaks.json', 'history.json'].map((f) => [f, text(f)])), counts: JSON.parse(text('summary.json')).counts,
    previous: maybe(opt.previous), history: JSON.parse(text('history.json')), oldHistory: maybe(opt['old-history']), acceptSmaller: opt['accept-smaller'],
  });
  if (results.every((r) => r.ok)) results.push(...await inspectPage(path.join(opt.stage, '看板.html'), board));
  writeFileSync(path.join(opt.stage, 'check.json'), JSON.stringify(results));
  return results.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = 70;
  process.exitCode = await main();
}
