// 狀態兩兩組合的核對。用法（在專案根目錄）：node prototype/owner-first-version/原始碼/pairs.mjs（瀏覽器位置用環境變數 CHROMIUM 指定）
// 九種狀態：欠租、代管中、代管剛結束、快到期、過期沒搬、續約已簽、已搬走沒結清、賣房進行中、已過戶，兩兩 36 組。
// 每一組：
//   1. 用畫面背後同一套動作，照日期走到那個狀態（不直接捏造資料）。同一戶能同時成立的放在同一戶，另外再各放一戶。
//   2. 在瀏覽器打開真正的頁面，讀總覽、租約頁、賣房頁、正在辦的事、現金帳。應該看到什麼由這支腳本自己推，不問原型的規則。
//   3. 每一件待辦都真的按下去做完，做到待辦清空（賣掉的做到「交接都辦完了」，再算一次錢）。
// 只看幾組：ONLY=欠租×代管中。印出讀到的畫面：SHOW=1。先弄壞再核對，看這支腳本抓不抓得到：BREAK=1。
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundle } from './bundle.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const { ONLY, SHOW } = process.env;
const TODAY = '2027-03-10';
const NAMES = ['欠租', '代管中', '代管剛結束', '快到期', '過期沒搬', '續約已簽', '已搬走沒結清', '賣房進行中', '已過戶'];
const PEOPLE = { u3: { who: '林小姐', rent: 22000, where: '3 樓', agent: '安心代管', next: '永信代管' }, u4: { who: '王先生', rent: 20000, where: '4 樓', agent: '好家代管', next: '大同代管' } };
const yuan = (n) => `${n.toLocaleString('en-US')} 元`;

/* ---------- 一戶在這幾種狀態下，租約與委託的日子 ---------- */
function plan(unit, states) {
  const on = (x) => states.includes(x);
  const p = { unit, ...PEOPLE[unit], on };
  p.to = on('快到期') ? '2027-04-30' : on('過期沒搬') || on('續約已簽') ? '2027-02-28' : '2027-08-31';
  p.from = { '2027-04-30': '2026-05-01', '2027-02-28': '2026-03-01', '2027-08-31': '2026-09-01' }[p.to];
  // 續約：還沒到期就簽好（到期隔天開始）；過期幾天才補簽的，從 03-20 開始；其他的 03-01 已經開始
  p.renew = on('續約已簽') ? { from: on('快到期') ? '2027-05-01' : on('過期沒搬') ? '2027-03-20' : '2027-03-01', to: '2028-02-29' } : null;
  p.started = !!p.renew && p.renew.from <= TODAY;
  p.gap = !!p.renew && !p.started && p.to < TODAY;
  p.gone = on('已搬走沒結清') ? '2027-03-05' : null;
  // 欠的是 2027-02 那一期。有代管時，委託從 02-15 開始，這一期就是委託以前欠的
  p.owed = on('欠租') ? p.rent : 0;
  p.managed = on('代管中') || on('代管剛結束');
  p.startedOn = p.owed ? '2027-02-15' : '2026-02-20';
  p.atAgent = p.managed && !p.owed; // 委託在前、入住在後的，押金約定由業者保管
  p.deposit = p.rent * 2;
  // 業者代收、還沒交給屋主的
  p.collects = p.managed && !(p.owed && p.to === '2027-02-28' && !p.started);
  p.live = !p.gone;
  return p;
}

/** 在瀏覽器裡執行：照日期把動作一件一件做出來。回傳狀態，或被擋下的原因。 */
function build({ plans, sale, sold, today, stopOn }) {
  let s = window.__empty('2026-01-05');
  const todo = [];
  const at = (day, type, a = {}) => todo.push({ day, i: todo.length, type, a });
  const act = (type, a = {}) => {
    const r = window.__act(s, { type, ...a });
    if (r.blocked) throw new Error(`${s.today} ${type}：${r.blocked}`);
    s = r.state;
  };
  at('2026-01-05', 'submit', { name: '四層透天', address: '台北市大安區和平東路二段 100 號', count: 4, file: '建物謄本.pdf' });
  at('2026-01-08', 'approve');
  at('2026-01-08', 'use', { unit: 'u1', kind: 'self' });
  at('2026-01-08', 'use', { unit: 'u2', kind: 'lend', who: '弟弟', to: '2027-12-31' });
  for (const p of plans) {
    const mandate = (id, who, sign, from, to) => {
      at(sign, 'arrange', { kind: 'mandate', units: [p.unit], id });
      at(sign, 'agree', { id, who });
      at(sign, 'fillTerms', { id, from, to, fee: 2000 });
      at(sign, 'sendSign', { id });
      at(sign, 'signed', { id });
    };
    const ended = p.states.includes('代管剛結束');
    const running = p.states.includes('代管中');
    if (p.managed) mandate(`M${p.unit}`, p.agent, p.owed ? '2027-02-12' : '2026-02-19', p.startedOn, ended ? '2027-03-05' : '2027-12-31');
    if (ended && running) mandate(`N${p.unit}`, p.next, '2027-03-02', '2027-03-06', '2027-12-31');
    const id = `L${p.unit}`;
    at('2026-02-20', 'arrange', { kind: 'lease', units: [p.unit], id });
    at('2026-02-20', 'agree', { id, who: p.who });
    at('2026-02-20', 'fillTerms', { id, from: p.from, to: p.to, rent: p.rent, deposit: p.deposit });
    at('2026-02-20', 'sendSign', { id });
    at('2026-02-24', 'signed', { id });
    at(p.from, p.atAgent ? 'addDepositAtAgent' : 'collect', { id, date: p.from });
    at(p.from, 'moveIn', { id });
    if (p.owed) at('2027-02-02', '沒收到 2 月租金', { id });
    if (p.renew) {
      const n = `R${p.unit}`;
      const day = p.gap ? '2027-03-02' : '2027-02-18';
      at(day, 'renew', { id, newId: n });
      at(day, 'terms', { id: n, from: p.renew.from, to: p.renew.to, rent: p.rent, deposit: p.deposit, email: 'tenant@example.com' });
      at(day, 'sendSign', { id: n });
      at(day, 'renewSigned', { id: n });
    }
    if (p.gone) at(p.gone, 'moveOut', { id: p.started ? `R${p.unit}` : id, by: p.managed ? p.agent : undefined });
  }
  if (stopOn) for (const p of plans.filter((x) => x.managed)) at('2027-03-09', 'endMandate', { id: `M${p.unit}`, lastDay: stopOn });
  if (sale) at('2027-03-08', 'sell', { id: 'S', date: '2027-03-08' });
  todo.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.i - b.i));
  const pay = () => {
    for (const c of s.cases.filter((x) => x.type === 'lease')) for (const p of window.__rules.mineDue(s, c)) if (!(window.__skip ?? []).includes(c.id + p.key)) act('rent', { id: c.id, period: p.key, date: s.today, amount: p.left });
  };
  window.__skip = [];
  const go = (day) => {
    if (day > s.today) act('goto', { to: day, auto: true });
    pay();
  };
  for (const x of todo) {
    go(x.day);
    if (x.type.startsWith('沒收到')) {
      const e = s.entries.find((y) => y.caseId === x.a.id && y.period === '2027-02-01');
      window.__skip.push(`${x.a.id}2027-02-01`);
      act('voidEntry', { id: e.id });
    } else act(x.type, x.a);
  }
  go(today);
  let blocked = '';
  if (sold) {
    const r = window.__act(s, { type: 'transfer', date: today });
    blocked = r.blocked;
    s = r.state;
  }
  return { s, blocked };
}

/** 在瀏覽器裡執行：把一頁讀成表格與清單。 */
function readPage() {
  const root = document.querySelector('[data-scroll-region]');
  const t = (el) => (el?.innerText ?? '').replace(/\u00a0/g, ' ').replace(/\s*\n\s*/g, '｜').trim();
  const acts = (el) => [...el.querySelectorAll('button, a')].map((b) => ({ name: b.getAttribute('aria-label') ?? t(b), off: !!b.disabled }));
  const parts = [...root.querySelectorAll('section')].filter((x) => x.querySelector(':scope > div > h2')).map((x) => ({
    title: t(x.querySelector('h2')),
    note: t(x.querySelector('h2 + span')),
    items: [...x.querySelectorAll('[role=listitem]')].map((i) => ({ title: t(i.querySelector('[data-slot=item-title]')), detail: t(i.querySelector('[data-slot=item-description]')), state: t(i.querySelector('[data-slot=item-actions] > span')), acts: acts(i) })),
    rows: [...x.querySelectorAll('tbody tr')].map((r) => ({ cells: [...r.cells].map(t), acts: acts(r) })),
  }));
  const facts = Object.fromEntries([...root.querySelectorAll('dt')].map((d) => [t(d), t(d.nextElementSibling)]));
  const rows = [...root.querySelectorAll('tbody tr')].map((r) => [...r.cells].map(t));
  return { h1: t(document.querySelector('h1')), text: t(root), parts, facts, rows, main: t(document.querySelector('[data-slot=button][data-variant=default]')), buttons: acts(root) };
}

/* ---------- 開測試用的那一份：同一套原始碼，只多了放進狀態與取出狀態的口 ---------- */
const BREAKS = [
  ['過戶後管到哪天變回還沒', '\0rules', "const mandateSettled = (s, c) => !!c.lastDay || mandateEnd(c) < s.today;", 'const mandateSettled = (s, c) => !!c.lastDay && (!s.transfer || !!c.endedAfterSale || c.lastDay < s.today);', ['代管中×已過戶']],
  ['欠租時續約不開始', 'owner-rules.ts', 'if (!c.movedIn) {\n      c.movedIn', 'if (!c.movedIn) {\n      if (dueOf(s, old).length) continue;\n      c.movedIn', ['欠租×續約已簽']],
  ['搬走後不能記租金', 'lease-acts.ts', 'const pay = owed ? [a.rent] : [];', 'const pay: Act[] = [];', ['欠租×已搬走沒結清']],
  ['一委託，以前欠的就不見', 'owner-rules.ts', 'filter((p) => !m || p.due < m.from)', 'filter(() => !m)', ['欠租×代管中']],
  ['換業者後押金寫成新的那一家', 'owner-rules.ts', '(keeperOf(s, d)?.who', "(s.cases.filter((c: Case) => c.type === 'mandate' && c.stage === 'signed' && share(c.units, d.units)).at(-1)?.who", ['代管中×代管剛結束']],
];
const open = async (browser, broken) => {
  let hit = !broken;
  const html = await bundle([{
    name: 'pairs',
    enforce: 'pre',
    transform(code, id) {
      if (broken && id.endsWith(broken[1]) && code.includes(broken[2])) {
        hit = true;
        code = code.replace(broken[2], () => broken[3]);
      }
      if (!id.endsWith('/main.tsx')) return code;
      return `import * as __rules from './owner-rules';\nimport { empty as __empty } from './seeds';\n${code.replace('const [store, set] = useState(() => initial());', (x) => `${x}\n  Object.assign(window, { __store: store, __set: set, __rules, __empty, __act: __rules.act });`)}`;
    },
  }]);
  if (!hit) throw new Error(`對不到要弄壞的地方：${broken[0]}`);
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  const file = join(dir, 'index.html');
  writeFileSync(file, html);
  const pages = await Promise.all(Array.from({ length: 8 }, async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })).newPage();
    page.setDefaultTimeout(3000);
    await page.goto(pathToFileURL(file).href);
    return page;
  }));
  return { pages, done: () => rmSync(dir, { recursive: true, force: true }) };
};

/* ---------- 一種擺法：讀畫面、和自己推的比、每一件都按完 ---------- */
async function check(page, name, units, sale, sold, stopOn) {
  const bad = [];
  const say = (text) => bad.push(`${name}：${text}`);
  const same = (what, got, want) => JSON.stringify(got) === JSON.stringify(want) || say(`${what}是 ${JSON.stringify(got)}，應該是 ${JSON.stringify(want)}`);
  const onError = (e) => say(`錯誤 ${e.message}`);
  page.on('pageerror', onError);
  const settle = () => page.evaluate(() => new Promise((ok) => setTimeout(() => setTimeout(ok, 4), 4)));
  const load = async (s) => {
    await page.evaluate((state) => window.__set({ state, forms: { asked: { yes: '1' } }, others: [], notice: '', rewind: null }), s);
    await settle();
  };
  const to = async (path) => {
    await page.evaluate((h) => (location.hash = h), path);
    await settle();
  };
  const at = async (path) => {
    await to(`/properties/house${path}`);
    const r = await page.evaluate(readPage);
    const odd = r.text.match(/undefined|NaN|\[object|你你|。。|，。|9999|-\d+ 天/);
    if (odd) say(`${path || '總覽'} 出現「${odd[0]}」`);
    if (SHOW) console.log(`\n[${name}] ${path || '總覽'}\n${r.text}`);
    return r;
  };
  const state = () => page.evaluate(() => window.__store.state);
  const part = (r, title) => r.parts.find((x) => x.title === title) ?? { note: '', items: [], rows: [] };

  /** 按一顆按鈕，做到底：對話框照預設值填好送出；去別頁的，按那一頁的主要按鈕。回傳有沒有真的記下東西。 */
  const press = async (label, deep = 0) => {
    const before = JSON.stringify(await state());
    const box = page.locator('[role=dialog], [role=alertdialog]');
    const hits = page.locator('[data-scroll-region]').getByRole('button', { name: label, exact: true }).or(page.locator('[data-scroll-region]').getByRole('link', { name: label, exact: true }));
    const from = await page.evaluate(() => location.hash);
    await hits.first().click();
    await settle();
    if (await box.count()) {
      const radios = box.getByRole('radio');
      if (await radios.count()) await radios.last().check(); // 續約或換房客：選「不續租，先不找人」
      for (const input of await box.locator('input[type=text], input:not([type])').all()) {
        if (await input.inputValue()) continue;
        const what = await input.evaluate((el) => el.labels?.[0]?.innerText ?? '');
        if (/選填/.test(what)) continue;
        await input.fill(/哪一天|日/.test(what) ? '2027-03-31' : '說好的');
      }
      await box.locator('[data-slot=button][type=submit], [data-slot=alert-dialog-action]').click();
      await page.waitForTimeout(30);
      await settle();
      if (await box.count()) {
        const why = (await box.innerText()).replace(/\n+/g, '｜');
        await page.keyboard.press('Escape');
        return `按了「${label}」做不下去：${why}`;
      }
    } else if (deep < 2 && (await page.evaluate(() => location.hash)) !== from) {
      const r = await page.evaluate(readPage);
      if (!r.main) return `「${label}」去的那一頁沒有主要按鈕（${r.h1}）`;
      return press((await page.locator('[data-scroll-region], header').locator('[data-slot=button][data-variant=default]').first().evaluate((b) => b.getAttribute('aria-label') ?? b.innerText)).trim(), deep + 1);
    }
    return JSON.stringify(await state()) === before ? `按了「${label}」沒有記下任何東西` : '';
  };

  const plans = units.map(([u, states]) => ({ ...plan(u, states), states, on: { soon: states.includes('快到期') && !states.includes('續約已簽'), over: states.includes('過期沒搬') && !states.includes('續約已簽'), ended: states.includes('代管剛結束'), running: states.includes('代管中') } }));
  const wait = plans.find((p) => p.gone);
  const { s, blocked } = await page.evaluate(build, { plans, sale, sold, stopOn, today: TODAY });
  await load(s);

  /* 過戶以前要先結清：應該擋下，而且說得出原因、有地方去 */
  if (sold && wait) {
    if (!blocked.includes('還沒結清')) say(`還沒結清就過戶，應該擋下，結果是「${blocked}」`);
    const r = await at('/sale');
    if (!r.text.includes(`${wait.where}和${wait.who}的錢還沒結清`)) say('賣房頁沒有說為什麼不能過戶');
    if (r.main !== '去結清') say(`賣房頁的主要按鈕是「${r.main}」，應該是「去結清」`);
    sold = false;
  } else if (blocked) say(`過戶被擋：${blocked}`);

  /* ---------- 應該看到什麼：從日子推，不問原型 ---------- */
  const use = plans.map((p) => (p.gone ? '沒有人用' : p.to < TODAY && !p.renew ? '租期過了還沒搬' : '出租'));
  const count = (k) => use.filter((x) => x === k).length;
  const who = ['自己住 1', '借人 1', ...['出租', '租期過了還沒搬', '沒有人用'].filter(count).map((k) => `${k} ${count(k)}`)].join('、');
  const todos = plans.flatMap((p) => [
    p.owed && p.live && `${p.where} 2027-02 的租金還沒記`,
    p.on.soon && p.live && `${p.where}租約剩 51 天`,
    p.on.over && p.live && `${p.where}租期過了，${p.who}還沒搬`,
    p.gone && (p.atAgent ? `${p.where}：押金還在${p.agent}` : `${p.where}：${p.who}搬走了，退還押金`),
    p.on.ended && `${p.where}：委託在 2027-03-05 結束了，還有`,
    p.on.running && !p.on.ended && p.collects && `${p.where}：${p.agent}代收了租金，要交給你`,
  ]).filter(Boolean);
  const deposits = plans.map((p) => [p.where, p.who, p.atAgent ? p.agent : '你', yuan(p.deposit)]);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const all = sum(plans.map((p) => p.deposit));

  /* ---------- 總覽 ---------- */
  const home = await at('');
  same('總覽的「誰在用」', home.facts['誰在用'], who);
  if (!home.text.includes(`另外保管押金 ${yuan(all)}`)) say(`總覽的押金合計不是 ${yuan(all)}`);
  const list = part(home, '要處理的事');
  if (!sold) {
    const want = [...todos, ...(sale ? ['整棟：簽了買賣契約，等過戶'] : [])];
    const got = list.items.map((x) => x.title);
    for (const t of want) if (got.filter((g) => g.startsWith(t)).length !== 1) say(`總覽要有一件「${t}」，現在是 ${JSON.stringify(got)}`);
    for (const g of got) if (!want.some((t) => g.startsWith(t))) say(`總覽多了一件「${g}」`);
    same('總覽寫的件數', Number(list.note.match(/^(\d+) 件/)?.[1] ?? 0), got.length);
    for (const x of list.items) if (!x.acts.some((a) => !a.off)) say(`總覽的「${x.title}」沒有按鈕`);
    for (const p of plans.filter((x) => x.gone && x.owed)) if (!list.items.find((x) => x.title.startsWith(p.where + '：') && x.detail.includes('租金沒收'))) say(`總覽沒有說${p.where}還有租金沒收`);
    // 不用處理的單位：一句話要說對誰住著、到哪天
    for (const p of plans) {
      const line = part(home, '現在不用處理').rows.find((r) => r.cells[0] === p.where)?.cells[1];
      const to = p.gap ? `租給${p.who}，續約 ${p.renew.from} 開始，到 ${p.renew.to}` : `租給${p.who}，到 ${p.started ? p.renew.to : p.to}`;
      if (line && p.live && !line.startsWith(to)) say(`總覽寫${p.where}「${line}」，應該是「${to}」`);
    }
    for (const r of part(home, '接下來 90 天會到期').rows) if (plans.some((p) => p.renew && r.cells[1].includes(p.where) && r.cells[1].includes('租'))) say(`續約簽好了，還列在快到期：${r.cells[1]}`);
  }

  /* ---------- 租約頁：每一份都打開；押金、欠租、搬走日只能記在一個地方 ---------- */
  const pages = {};
  for (const p of plans) {
    const L = (pages[`L${p.unit}`] = await at(`/rent/L${p.unit}`));
    const R = p.renew && (pages[`R${p.unit}`] = await at(`/rent/R${p.unit}`));
    const holder = p.atAgent ? `${p.agent}保管` : '你保管';
    const now = `${yuan(p.deposit)}，${holder}`;
    // 續約開始、上一份收齊了，押金才在續約那一份
    if (p.started && !p.owed) {
      same(`${p.where}續約的押金`, R.facts['押金'], now);
      if (!L.facts['押金'].includes('轉到續約')) say(`${p.where}上一份的押金寫「${L.facts['押金']}」`);
    } else {
      same(`${p.where}租約頁的押金`, L.facts['押金'], now);
      if (R) same(`${p.where}續約頁的押金`, R.facts['押金'], p.started ? `${now}，還記在上一份租約` : `${yuan(p.deposit)}，開始時從上一份轉來`);
    }
    const last = p.started ? R : L;
    if (p.gone) same(`${p.where}租約頁的搬走日`, last.facts['搬走'], p.gone);
    // 欠租：記得進去
    if (p.owed) {
      const here = p.gone ? last : L;
      if (!here.buttons.some((b) => b.name.startsWith('記下收到租金') && !b.off)) say(`${p.where}欠租，租約頁沒有「記下收到租金」`);
    } else for (const r of [L, R].filter(Boolean)) if (r.buttons.some((b) => b.name.startsWith('記下收到租金'))) say(`${p.where}沒有欠租，租約頁卻有「記下收到租金」`);
    if (p.renew && /還沒搬/.test(L.text + R.text)) say(`${p.where}續約簽好了，租約頁還寫沒搬`);
    if (p.on.over && !p.renew && p.live && !sold && !L.text.includes('租期過了還沒搬')) say(`${p.where}過期沒搬，租約頁沒有寫`);
  }

  /* ---------- 現金帳：押金在誰手上、業者手上多少 ---------- */
  const money = await at('/money');
  same('現金帳的押金', part(money, '押金').rows.map((r) => [r.cells[0], r.cells[1], r.cells[3], r.cells[4]]).sort(), deposits.slice().sort());
  const atAgent = sum(plans.filter((p) => p.collects).map((p) => (money.rows.filter((r) => r[1]?.includes(`${p.agent}代收`) || (p.on.ended && r[1]?.includes(`${p.next}代收`))).length ? 1 : 0)));
  if (!!atAgent !== /還在.*手上，還沒交給你/.test(money.text)) say(`現金帳${atAgent ? '沒有說業者手上還有錢' : '說業者手上還有錢，其實沒有'}`);

  /* ---------- 賣房頁 ---------- */
  const sell = await at('/sale');
  const table = part(sell, sold ? '每個單位後來怎樣' : '賣掉之後，每個單位會怎樣').rows;
  for (const p of plans) {
    const mine = table.filter((r) => r.cells[0] === p.where);
    const want = p.gone ? null : p.to < TODAY && !p.started ? '還要確認' : sold && p.renew && !p.started ? '續約等買方同意' : '租約跟著房子';
    if (mine.length !== 1) say(`賣房頁把${p.where}列成 ${mine.length} 列`);
    if (want) same(`賣房頁的${p.where}`, mine[0]?.cells[1], want);
    else if (/租約跟著房子|還要確認|等買方/.test(mine[0]?.cells[1])) say(`${p.where}搬走了，賣房頁還寫「${mine[0].cells[1]}」`);
  }
  same('賣房頁的押金', part(sell, sold ? '押金' : '押金怎麼交').rows.map((r) => [r.cells[0], r.cells[1], r.cells[2].split(/保管/)[0], r.cells[3]]).sort(), deposits.slice().sort());
  const jobs = part(sell, sale ? '要辦的事' : '到時候要辦的事').items;
  for (const p of plans) {
    const has = (re) => jobs.filter((x) => x.title.startsWith(p.where) && re.test(x.title)).length;
    same(`賣房頁${p.where}欠租的件數`, has(/租金/), p.owed && p.live ? 1 : 0);
    same(`賣房頁${p.where}結清的件數`, has(/結清/), p.gone ? 1 : 0);
    same(`賣房頁${p.where}決定管到哪天的件數`, has(/管到哪一天/), p.on.running ? 1 : 0);
    if (stopOn && p.managed) same(`賣房頁${p.where}管到哪天`, jobs.filter((x) => /管到哪一天/.test(x.title)).map((x) => [x.state, x.detail]), [['好了', `管到 ${stopOn}`]]);
  }
  if (sale) {
    const open = jobs.filter((x) => x.state === '還沒');
    for (const x of open) if (!x.acts.some((a) => !a.off) && sell.main === '') say(`賣房頁的「${x.title}」沒有地方可以按`);
    const held = sold ? deposits.length : 0;
    const waits = sold ? plans.filter((p) => p.renew && !p.started && !(p.to < TODAY)).length : 0;
    const n = Number(sell.text.match(/還有 (\d+) 件/)?.[1] ?? 0);
    same('賣房頁寫的件數', n, open.length + held + waits);
    if (sold) for (const [where, r] of [['總覽', home], ['正在辦的事', await at('/matters')]]) same(`${where}寫的交接件數`, Number(r.text.match(/還有 (\d+) 件要交接/)?.[1] ?? 0), n);
  }

  /* ---------- 正在辦的事 ---------- */
  const matters = await at('/matters');
  const rows = matters.rows.filter((r) => r.length === 4);
  for (const p of plans) {
    const mine = rows.filter((r) => r[2] === p.who);
    same(`正在辦的事裡${p.who}的份數`, mine.length, p.renew ? 2 : 1);
    const now = mine.find((r) => r[0].includes(p.started ? '續約' : '出租'));
    const want = p.gone ? '已搬走，還沒結清' : sold ? (p.to < TODAY && !p.started ? '等買方決定' : '房東換成買方了') : p.gap ? `續約 ${p.renew.from} 開始` : p.to < TODAY && !p.renew ? '租期過了還沒搬' : '出租中';
    same(`正在辦的事裡${p.where}的狀況`, now?.[1], want);
    if (p.gone && !now[3].endsWith(p.gone)) say(`正在辦的事裡${p.where}的期間寫「${now[3]}」，搬走是 ${p.gone}`);
    if (p.started && p.owed && !sold) same(`正在辦的事裡${p.where}上一份的狀況`, mine.find((r) => r[0].includes('出租'))[1], p.gone ? '已續約，還沒結束' : '已續約，還有租金沒收');
  }

  /* ---------- 每一件都按下去做完 ---------- */
  const total = () => page.evaluate(() => window.__store.state.entries.filter((e) => e.cat !== '押金').reduce((t, e) => t + e.in - e.out, 0));
  const income = await total();
  const NOT_YET = /沒有人用|簽了買賣契約/;
  const drain = async (path, title, left) => {
    for (let i = 0; i < 30; i++) {
      const r = await at(path);
      const items = left(r);
      if (!items.length) return r;
      const why = await press(items[0].name);
      if (why) return void say(`${title}「${items[0].title}」${why}`);
    }
    say(`${title}按了 30 次還沒做完`);
  };
  if (!sold)
    await drain('', '總覽', (r) => part(r, '要處理的事').items.filter((x) => !NOT_YET.test(x.title)).map((x) => ({ title: x.title, name: x.acts.at(-1)?.name })));
  if (wait && sale) {
    // 結清之後就能過戶
    const r = await page.evaluate((d) => window.__act(window.__store.state, { type: 'transfer', date: d }), TODAY);
    if (r.blocked) say(`結清之後還是不能過戶：${r.blocked}`);
    else await load(r.state);
    sold = !r.blocked;
  }
  if (sold) {
    const end = await drain('/sale', '賣房頁', (r) => {
      if (/交接都辦完了/.test(r.text)) return [];
      const rows = part(r, '押金').rows.concat(part(r, '每個單位後來怎樣').rows).flatMap((x) => x.acts.filter((a) => /^記下/.test(a.name)).map((a) => ({ title: x.cells.join('，'), name: a.name })));
      const items = part(r, '要辦的事').items.filter((x) => x.state === '還沒').flatMap((x) => x.acts.map((a) => ({ title: x.title, name: a.name })));
      return [r.main && { title: r.main, name: r.main }, ...rows, ...items].filter(Boolean).concat(r.main || rows.length || items.length ? [] : [{ title: '還有沒辦完的', name: '（沒有按鈕）' }]);
    });
    if (end) {
      for (const d of part(end, '押金').rows) if (!d.cells[2].includes('交給買方了')) say(`交接辦完了，${d.cells[0]}的押金還寫「${d.cells[2]}」`);
      const m = await at('/matters');
      if (/件要交接/.test(m.text)) say('交接辦完了，正在辦的事還寫著');
    }
  }
  // 錢：搬走的有從押金抵；其他欠租照數收到。收支只多了欠的那一期
  const got = (await total()) - income;
  same('做完之後多收的租金', got, sum(plans.map((p) => p.owed)));
  const over = await at('/money');
  if (/還在.*手上，還沒交給你/.test(over.text) && sold) say('都辦完了，現金帳還說業者手上有錢');
  page.off('pageerror', onError);
  return bad;
}

/* ---------- 36 組 ---------- */
const SALE = ['賣房進行中', '已過戶'];
/** 同一戶不可能同時成立的。 */
const APART = { '快到期×過期沒搬': '租約只有一個到期日' };
const jobs = [];
for (let i = 0; i < NAMES.length; i++)
  for (let j = i + 1; j < NAMES.length; j++) {
    const [a, b] = [NAMES[i], NAMES[j]];
    const name = `${a}×${b}`;
    const sale = SALE.includes(a) || SALE.includes(b);
    const sold = b === '已過戶' || a === '已過戶';
    const own = [a, b].filter((x) => !SALE.includes(x));
    if (!APART[name]) jobs.push({ name, way: '同一戶', units: [['u3', own], ['u4', []]], sale, sold });
    if (own.length === 1 && own[0] === '代管中') jobs.push({ name, way: '先記好管到哪天', units: [['u3', own], ['u4', []]], sale, sold, stopOn: '2027-03-31' });
    if (own.length === 2) {
      jobs.push({ name, way: '各一戶', units: [['u3', [a]], ['u4', [b]]], sale, sold });
      // 兩種狀態都在時，再賣房、再過戶
      for (const [way, isSold] of [['再加賣房', false], ['再加過戶', true]]) jobs.push({ name, way, units: APART[name] ? [['u3', [a]], ['u4', [b]]] : [['u3', own], ['u4', []]], sale: true, sold: isSold });
    }
  }

async function all(broken, few) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const { pages, done } = await open(browser, broken);
  const list = jobs.filter((x) => (few ? few.includes(x.name) : !ONLY || x.name === ONLY));
  const queue = [...list];
  const bad = [];
  await Promise.all(pages.map(async (page) => {
    for (let x; (x = queue.shift()); ) x.bad = await check(page, `${x.name}（${x.way}）`, x.units, x.sale, x.sold, x.stopOn).catch((e) => [`${x.name}（${x.way}）：停住 ${e.message.split('\n').slice(0, 3).join(' ')}`]);
  }));
  for (const x of list) bad.push(...x.bad);
  await browser.close();
  done();
  return { list, bad };
}

if (process.env.BREAK) {
  // 每次弄壞一個地方，只看會受影響的幾組，每一個都要被抓到
  let missed = 0;
  for (const b of BREAKS) {
    const { bad } = await all(b, b[4]);
    if (!bad.length) missed++;
    console.log(`${bad.length ? '抓到' : '沒抓到'}「${b[0]}」：${bad.length} 個問題${bad[0] ? `，例如 ${bad[0]}` : ''}`);
  }
  process.exit(missed ? 1 : 0);
}
const { list, bad } = await all();
const pairs = [...new Set(list.map((x) => x.name))];
for (const p of pairs) {
  const mine = list.filter((x) => x.name === p);
  console.log(`${mine.some((x) => x.bad.length) ? '不一致' : '一致'}　${p}（${mine.map((x) => x.way).join('、')}）${APART[p] ? `　同一戶不會發生：${APART[p]}` : ''}`);
}
if (bad.length) console.log(`\n${bad.join('\n')}`);
console.log(`\n${pairs.length} 組、${list.length} 種擺法，${bad.length} 個問題`);
process.exit(bad.length ? 1 : 0);
