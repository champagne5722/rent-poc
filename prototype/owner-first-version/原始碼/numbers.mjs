// 兩頁樣本新寫的數字，一個一個和帳核對：頁首的收入扣掉支出、現金帳的加減、每月租金、押金（一句話、逐筆、現金帳下面那一句、賣掉這棟）、例行帳合成一筆的筆數與金額。
// 另一邊一律讀別頁的原始紀錄自己加（現金帳那一頁的每一列、租約頁、委託頁的經過），不拿這一頁自己的數字比自己。
// 用法（在專案根目錄，先打包）：
//   node prototype/owner-first-version/原始碼/numbers.mjs            每個起點，加上「快轉一個月」與「過戶之後」
//   node prototype/owner-first-version/原始碼/numbers.mjs --breaks   故意把一個數字改錯，每一種都要被抓到
// 走查（walk.mjs）的每一步也叫同一個 compareNumbers。環境變數：CHROMIUM、HTML。
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HOME = '/properties/house';
/** 帶正負號的金額。畫面上負數寫成「-1,500」或「− 22,400」。 */
const num = (x) => { const m = String(x ?? '').match(/([-−]?)\s*([\d,]+)/); return m ? (m[1] ? -1 : 1) * Number(m[2].replace(/,/g, '')) : 0; };
const plain = (x) => num(String(x ?? '').replace(/[-−]/g, ''));
const add = (list) => list.reduce((a, b) => a + b, 0);

/** 讀兩頁上新寫的數字。跑在瀏覽器裡。 */
const readHome = () => {
  const t = (el) => (el?.innerText ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const part = (name) => document.querySelector(`[data-calm] section[data-part="${name}"]`);
  const heads = [...(part('單位')?.querySelectorAll('thead th') ?? [])].map(t);
  const at = heads.indexOf('每月租金');
  const ledger = [...document.querySelectorAll('[data-slot="ledger"] > p')].map((p) => [...p.children].map(t));
  return {
    left: t(document.querySelector('[data-slot="money-line"] [data-value]')),
    away: t(document.querySelector('[data-slot="money-line"] [data-note]')),
    ledger,
    under: t(document.querySelector('[data-slot="ledger"]')?.nextElementSibling),
    units: [...(part('單位')?.querySelectorAll('tbody tr') ?? [])].map((r) => ({ name: t(r.cells[0]), now: t(r.cells[1]), rent: at < 0 ? '' : t(r.cells[at]), lease: [...r.querySelectorAll('a')].map((a) => a.getAttribute('href')).find((h) => /\/rent\/[^/]+$/.test(h)) ?? '' })),
    held: [...(part('要知道')?.querySelectorAll('li') ?? [])].filter((li) => t(li).startsWith('保管押金')).map((li) => ({ lead: t(li).match(/^保管押金 ([\d,]+) 元/)?.[1], each: [...li.querySelectorAll('[data-slot="collapsible-content"] p')].map(t) }))[0] ?? null,
  };
};

/**
 * page 停在哪一頁都可以，看完回到原本那一頁。回傳不一致的地方（空的就是都對）。
 * spoil：故意做壞用，讀主頁以前先在畫面上動手腳。
 */
export async function compareNumbers(page, spoil) {
  const bad = [];
  const eq = (what, got, want) => JSON.stringify(got) === JSON.stringify(want) || bad.push(`${what}：是 ${JSON.stringify(got)}，應該是 ${JSON.stringify(want)}`);
  const was = await page.evaluate(() => location.hash);
  const go = async (h) => { await page.evaluate((x) => (location.hash = x), h.replace(/^#/, '')); await page.waitForTimeout(80); };
  const tab = async (name) => { const el = page.getByRole('tab', { name: new RegExp(`^${name}`) }); if (!(await el.count())) return false; for (let i = 0; i < 3 && (await el.first().getAttribute('aria-selected')) !== 'true'; i++) { await el.first().click(); await page.waitForTimeout(60 * (i + 1)); } return true; };
  const openAll = async () => { const closed = page.locator('[data-more][data-state="closed"]'); for (let i = await closed.count(); i > 0; i--) await closed.first().click(); };
  const seen = { rents: 0, held: 0, routine: 0, left: 0 };

  await go(HOME);
  if (!(await page.locator('[data-calm]').count())) { await go(was); return { bad, seen }; }
  await openAll();
  await tab('現金帳');
  if (spoil) await page.evaluate(spoil);
  const h = await page.evaluate(readHome);
  await tab('經過');
  if (spoil) await page.evaluate(spoil);
  const merged = await page.evaluate(() => [...document.querySelectorAll('[data-slot="timeline"] li')].map((li) => ({ text: li.innerText.replace(/\s+/g, ' ').trim(), href: li.querySelector('a')?.getAttribute('href') })).filter((x) => x.text.includes('每個月的帳')));

  /* 現金帳那一頁：每一列自己加。記錯的和抵掉的是灰字，不算；「不算進收益」的類別也不算 */
  await go(`${HOME}/money`);
  const all = page.getByRole('button', { name: /^看全部/ });
  if (await all.count()) await all.click();
  const book = await page.evaluate(() => {
    const t = (el) => (el?.innerText ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    const of = (word) => [...document.querySelectorAll('table')].find((x) => [...x.querySelectorAll('th')].some((y) => t(y) === word));
    const rows = (x) => [...(x?.querySelectorAll('tbody tr') ?? [])];
    const away = [...document.querySelectorAll('p')].map(t).find((x) => x.startsWith('業者代收的租金裡，還有')) ?? '';
    return {
      away: [...away.matchAll(/([\d,]+) 元在/g)].map((m) => Number(m[1].replace(/,/g, ''))),
      entries: rows(of('付出')).filter((r) => !r.className.includes('text-muted-foreground')).map((r) => ({ item: t(r.cells[1]), cat: t(r.cells[2]), in: t(r.cells[4]), out: t(r.cells[5]) })),
      deposits: rows(of('誰保管')).map((r) => ({ unit: t(r.cells[0]), who: t(r.cells[1]), by: t(r.cells[3]), amount: t(r.cells[4]) })),
    };
  });
  const of = (cat) => book.entries.filter((e) => e.cat === cat);
  // 分給買方、退回的，記在同一類的「付出」：收入那一類要減掉它
  const income = add(of('持有的收入').map((e) => plain(e.in) - plain(e.out)));
  const expense = add(of('持有的支出').map((e) => plain(e.out) - plain(e.in)));
  const agent = add(of('付給業者').map((e) => plain(e.out) - plain(e.in)));
  const none = !of('持有的收入').length && !of('持有的支出').length && !of('付給業者').length;

  if (h.ledger.length === 1) eq('現金帳寫還沒有收支，帳上真的沒有', [none, h.left], [true, '']);
  else {
    seen.left++;
    const [a, b, c] = h.ledger;
    eq('現金帳的收入＝每一列的收入加起來', [a?.[0], num(a?.[1])], ['收入', income]);
    eq('現金帳的支出＝持有的支出加付給業者', num(b?.[1]), -(expense + agent) || 0);
    eq('現金帳寫的「其中付給業者」', num(b?.[0].match(/其中付給業者 (-?[\d,]+) 元/)?.[1]), agent);
    eq('收入扣掉支出＝收入減支出', [c?.[0], num(c?.[1])], ['收入扣掉支出', income - expense - agent]);
    eq('頁首寫還在業者那裡的＝現金帳那一頁寫的', num(h.away), add(book.away));
    eq('頁首的收入扣掉支出＝現金帳的', num(h.left), income - expense - agent);
  }

  /* 押金：每一筆在誰手上、多少，加起來 */
  const deps = book.deposits.map((d) => `${d.unit}${d.who} ${plain(d.amount)}，${d.by}保管`.replace(/\s+/g, '')).sort();
  const total = add(book.deposits.map((d) => plain(d.amount)));
  // 過戶之後主頁沒有「要知道」：押金寫在現金帳下面那一句
  const sold = await (async () => { await go(HOME); return (await page.locator('[data-slot="page-heading"]').innerText()).includes('以前持有的'); })();
  if (!sold) {
    eq('要知道寫的保管押金＝每一筆加起來', plain(h.held?.lead), total);
    eq('細節裡逐筆的押金', (h.held?.each ?? []).map((x) => x.replace(/[\s,]/g, '').replace(/元，/, '，').replace(/。$/, '')).sort(), deps);
  }
  eq('現金帳下面寫的保管押金', plain(h.under.match(/另外保管押金 ([\d,]+)/)?.[1]), total);
  if (total) seen.held++;

  /* 每月租金：租約頁寫的。沒有租金的那幾列，要真的不是租期內 */
  for (const u of h.units) {
    if (!u.rent) {
      if (/^租給/.test(u.now) && !/租期(過了|滿了)/.test(u.now)) bad.push(`${u.name}租出去了，卻沒寫每月租金：「${u.now}」`);
      continue;
    }
    if (!u.lease) { bad.push(`${u.name}有每月租金，卻沒有租約可以看`); continue; }
    await go(u.lease);
    const lease = await page.evaluate(() => ({ rent: [...document.querySelectorAll('dt')].find((x) => x.innerText.trim() === '每月租金')?.nextElementSibling?.innerText, title: document.querySelector('h1')?.innerText ?? '' }));
    eq(`${u.name}的每月租金＝租約上寫的`, plain(u.rent), plain(lease.rent));
    // 一份租約租好幾個單位時，每一列都是同一個總數：一定要寫「共」，不會被看成一戶的租金
    eq(`${u.name}的每月租金有沒有寫「共」`, u.rent.startsWith('共'), h.units.filter((x) => x.lease === u.lease).length > 1);
    seen.rents++;
  }

  /* 例行帳合成一筆：筆數與金額，和委託頁的經過一筆一筆數的一樣 */
  for (const m of merged) {
    await go(m.href);
    const log = (await page.locator('[data-scroll-region]').innerText()).replace(/\u00a0/g, ' ');
    const lines = log.slice(log.lastIndexOf('\n經過\n') + 1).split('\n');
    const tally = (re) => { const hit = lines.map((x) => x.match(re)).filter(Boolean); return [hit.length, add(hit.map((x) => num(x[1])))]; };
    const said = (word) => { const x = m.text.match(new RegExp(`${word} (\\d+) 筆共 (-?[\\d,]+) 元`)); return x ? [Number(x[1]), num(x[2])] : [0, 0]; };
    eq('合成一筆的：交來租金', said('交來租金'), tally(/交來 (-?[\d,]+) 元$/));
    eq('合成一筆的：記代管費', said('，?記代管費'), tally(/記了 \d{4}-\d{2} 的代管費 (-?[\d,]+) 元/));
    eq('合成一筆的：你付代管費', said('你付代管費'), tally(/^你付給.+代管費 ?(-?[\d,]+) 元/));
    seen.routine++;
  }

  /* 賣掉這棟：還在手上的押金，合計與逐筆 */
  await go(`${HOME}/sale`);
  if (await page.locator('[data-calm]').count()) {
    await openAll();
    const sale = await page.evaluate(readHome);
    const sold2 = (await page.locator('[data-part="走到哪一步"]').innerText()).includes('已過戶');
    if (!sold2) eq('賣掉這棟有沒有寫保管押金', !!sale.held, total > 0);
    if (sale.held) {
      eq('賣掉這棟寫的保管押金＝每一筆加起來', plain(sale.held.lead), total);
      const each = [...(sale.held.each[0] ?? '').matchAll(/([\d,]+) 元/g)].map((x) => plain(x[1])).sort();
      const by = [...new Set(book.deposits.map((d) => d.by))].map((who) => add(book.deposits.filter((d) => d.by === who).map((d) => plain(d.amount)))).sort();
      // 不只一個人保管時，前面多寫一次合計
      if (by.length > 1) by.push(total);
      by.sort();
      eq('賣掉這棟的細節，依誰保管分開的金額', each, by);
      // 要退給搬走的承租人的：和「押金」頁籤標「要退給」的那幾列一樣
      await tab('押金');
      const back = await page.evaluate(() => [...document.querySelectorAll('[data-name="deposits"] tbody tr')].filter((r) => r.cells[2].innerText.includes('要退給')).map((r) => r.cells[3].innerText));
      eq('賣掉這棟的細節，要退給承租人的金額', sale.held.each.slice(1).map((x) => plain(x.match(/的 ?([\d,]+) 元/)?.[1])).sort(), back.map(plain).sort());
    }
  }
  await go(was);
  return { bad, seen };
}

/* ---------- 單獨跑 ---------- */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { chromium } = require('playwright');
  const FILE = pathToFileURL(process.env.HTML ?? resolve(dirname(fileURLToPath(import.meta.url)), '../兩頁樣本.html')).href;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const started = Date.now();
  const at = async (start, more, spoil) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei' });
    context.setDefaultTimeout(5000);
    const page = await context.newPage();
    await page.addInitScript((s) => (window.__START__ = s), start);
    await page.goto(`${FILE}#${HOME}`);
    await page.waitForTimeout(150);
    if (more) await more(page);
    const r = await compareNumbers(page, spoil);
    await context.close();
    return r;
  };
  /** 同時開 4 頁，一次全開會慢到逾時。 */
  const pool = async (list, one) => { const out = []; let i = 0; await Promise.all([1, 2, 3, 4].map(async () => { while (i < list.length) { const k = i++; out[k] = await one(list[k]); } })); return out; };
  let failed = 0;
  if (process.argv.includes('--breaks')) {
    const swap = (sel, from, to) => `(() => { const w = document.createTreeWalker(document.querySelector('${sel}') ?? document.createElement('i'), NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) if (n.data.includes('${from}')) { n.data = n.data.replace('${from}', '${to}'); return; } })()`;
    const BREAKS = [
      ['頁首的收入扣掉支出多一千', swap('[data-slot="money-line"]', '351,600', '352,600'), '頁首的收入扣掉支出'],
      ['還在業者那裡的寫錯', swap('[data-slot="money-line"]', '20,000', '22,000'), '頁首寫還在業者那裡的'],
      ['現金帳的收入少一期', swap('[data-slot="ledger"]', '374,000', '352,000'), '現金帳的收入'],
      ['現金帳的支出漏了付給業者', swap('[data-slot="ledger"]', '22,400', '8,400'), '現金帳的支出'],
      ['其中付給業者寫錯', swap('[data-slot="ledger"]', '14,000', '12,000'), '其中付給業者'],
      ['保管押金少算一戶', swap('[data-part="要知道"]', '84,000', '40,000'), '要知道寫的保管押金'],
      ['逐筆的押金寫錯保管的人', swap('[data-part="要知道"]', '安心代管保管', '你保管'), '逐筆的押金'],
      ['每月租金寫成別戶的', swap('[data-part="單位"]', '22,000', '20,000'), '每月租金'],
      ['合成一筆的筆數少一筆', swap('[data-slot="timeline"]', '交來租金 5 筆', '交來租金 4 筆'), '交來租金'],
      ['合成一筆的金額寫錯', swap('[data-slot="timeline"]', '記代管費 7 筆共 14,000', '記代管費 7 筆共 12,000'), '記代管費'],
    ];
    const out = await pool(BREAKS, async ([name, js, want]) => { const { bad } = await at('managed', null, js); return { name, line: bad.find((x) => x.includes(want)), bad }; });
    for (const x of out) { if (!x.line) failed++; console.log(`${x.line ? '擋下' : '沒擋到'}｜${x.name}｜${x.line ?? (x.bad.join('；') || '沒有回報')}`); }
    console.log(`\n故意把數字改錯 ${BREAKS.length} 種，${failed ? `有 ${failed} 種沒抓到` : '每一種都抓到'}。${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  } else {
    const press = (page, name) => page.getByRole('button', { name, exact: true }).first().click();
    const month = async (page) => {
      await press(page, '快轉日期');
      await page.getByRole('menuitem', { name: /一個月/ }).first().click();
      await page.getByRole('menu').waitFor({ state: 'detached' });
      const ok = page.getByRole('dialog').or(page.getByRole('alertdialog'));
      await ok.waitFor({ timeout: 800 }).catch(() => {});
      if (await ok.count()) await ok.getByRole('button', { name: '快轉', exact: true }).click();
      await page.waitForTimeout(150);
    };
    const transfer = async (page) => {
      await page.evaluate((h) => (location.hash = h), `${HOME}/sale`);
      await page.waitForTimeout(100);
      await press(page, '記下過戶');
      await page.getByRole('dialog').or(page.getByRole('alertdialog')).getByRole('button').last().waitFor();
      await page.locator('[data-slot="dialog-content"] [data-variant="default"], [data-slot="alert-dialog-content"] [data-variant="default"]').first().click();
      await page.waitForTimeout(200);
    };
    const CASES = [...['begin', 'fresh', 'renting', 'soon', 'managed', 'sale', 'waiting', 'many', 'none'].map((k) => [k, k]), ['managed 快轉一個月', 'managed', month], ['soon 快轉一個月', 'soon', month], ['waiting 過戶之後', 'waiting', transfer]];
    const out = await pool(CASES, async ([name, start, more]) => ({ name, ...(await at(start, more).catch((e) => ({ bad: [`走不下去 ${e.message.split('\n')[0]}`], seen: {} }))) }));
    for (const { name, bad, seen } of out) {
      failed += bad.length;
      console.log(`${name}：${bad.length ? `${bad.length} 處對不上` : '都對得上'}（收支 ${seen.left ?? 0}、每月租金 ${seen.rents ?? 0} 列、押金 ${seen.held ?? 0}、合成一筆 ${seen.routine ?? 0}）`);
      for (const x of bad) console.log(`  ${x}`);
    }
    console.log(`\n${failed ? `有 ${failed} 處對不上` : '沒有對不上的'}。${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  }
  await browser.close();
  process.exit(failed ? 1 : 0);
}
