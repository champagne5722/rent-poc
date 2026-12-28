// 狀態兩兩組合的核對。用法（在專案根目錄）：node prototype/owner-first-version/原始碼/pairs.mjs（瀏覽器位置用環境變數 CHROMIUM 指定）
// 登記的狀態（共有、抵押塗銷了、查封、新謄本核對中、新謄本補件）再和九種狀態、和彼此兩兩組合；登錄還沒核對好的兩種另外看。
// 拆開同時跑：PART=1/4 到 PART=4/4。
// 狀態：期滿沒決定是租期滿了、對方還住著、屋主還沒說要不要續租。其他有欠租、代管中、代管剛結束、快到期、過期沒搬、續約已簽、已搬走沒結清、等承租人確認、承租人不同意、沒有 Email、賣房進行中、已過戶，兩兩組合。
// 等承租人確認：搬走點交寄出了，對方還沒回。承租人不同意：對方寫了原因，還沒談好。沒有 Email：從簽約到搬走都用紙本或當面。
// 每一組：
//   1. 用畫面背後同一套動作，照日期走到那個狀態（不直接捏造資料）。同一戶能同時成立的放在同一戶，另外再各放一戶。
//   2. 在瀏覽器打開真正的頁面，讀總覽、租約頁、賣房頁、正在辦的事、現金帳。應該看到什麼由這支腳本自己推，不問原型的規則。
//   3. 每一件待辦都真的按下去做完，做到待辦清空（賣掉的做到「交接都辦完了」，再算一次錢）。
// 只看幾組：ONLY=欠租×代管中。印出讀到的畫面：SHOW=1。先弄壞再核對，看這支腳本抓不抓得到：BREAK=1（也能用 PART 分段）。
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundle } from './bundle.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const { ONLY, SHOW } = process.env;
const TODAY = '2027-03-10';
const NAMES = ['欠租', '代管中', '代管剛結束', '快到期', '過期沒搬', '續約已簽', '已搬走沒結清', '等承租人確認', '承租人不同意', '沒有 Email', '沒有期限', '期滿沒決定', '還沒入住', '補登', '賣房進行中', '已過戶'];
const REG = ['共有', '抵押塗銷了', '查封', '新謄本核對中', '新謄本補件'];
const PEOPLE = { u3: { who: '林小姐', rent: 22000, where: '3 樓', agent: '安心代管', next: '永信代管' }, u4: { who: '王先生', rent: 20000, where: '4 樓', agent: '好家代管', next: '大同代管' } };
const yuan = (n) => `${n.toLocaleString('en-US')} 元`;

/* ---------- 一戶在這幾種狀態下，租約與委託的日子 ---------- */
function plan(unit, states) {
  const on = (x) => states.includes(x);
  const p = { unit, ...PEOPLE[unit], on };
  // 還沒入住：04-01 才開始，押金先收了。補登：登錄（2026-01）以前就住著，屋主自己補上，從 2026-02 起記租金
  p.future = on('還沒入住');
  p.imported = on('補登');
  p.to = p.future ? '2028-03-31' : on('快到期') ? '2027-04-30' : on('過期沒搬') || on('續約已簽') || on('沒有期限') || on('期滿沒決定') ? '2027-02-28' : '2027-08-31';
  p.from = p.imported ? '2025-09-01' : { '2027-04-30': '2026-05-01', '2027-02-28': '2026-03-01', '2027-08-31': '2026-09-01', '2028-03-31': '2027-04-01' }[p.to];
  p.recordFrom = p.imported ? '2026-02-01' : p.from;
  // 沒有期限：期滿後屋主自己又收了 3 月的租金。業者代收的不算屋主同意，所以有代管時仍是還沒決定。過期沒搬的，屋主 03-01 就請他搬走
  p.staying = on('期滿沒決定') || (on('沒有期限') && (on('代管中') || on('代管剛結束')));
  p.rolled = on('沒有期限') && !p.staying;
  p.asked = on('過期沒搬') && !on('續約已簽');
  // 續約：還沒到期就簽好（到期隔天開始）；過期幾天才補簽的，從 03-20 開始；其他的 03-01 已經開始
  p.renew = on('續約已簽') ? { from: on('快到期') ? '2027-05-01' : on('過期沒搬') ? '2027-03-20' : '2027-03-01', to: '2028-02-29' } : null;
  p.started = !!p.renew && p.renew.from <= TODAY;
  p.gap = !!p.renew && !p.started && p.to < TODAY;
  p.gone = on('已搬走沒結清') ? '2027-03-05' : null;
  // 欠的是 2027-02 那一期。有代管時，委託從 02-15 開始，這一期就是委託以前欠的
  p.owed = on('欠租') ? p.rent : 0;
  p.managed = on('代管中') || on('代管剛結束');
  p.startedOn = p.owed ? '2027-02-15' : '2026-02-20';
  p.atAgent = p.managed && !p.owed && !p.future && !p.imported; // 委託在前、入住在後的，押金約定由業者保管
  p.deposit = p.rent * 2;
  // 業者代收、還沒交給屋主的
  p.collects = p.managed && !p.future && !(p.owed && p.to === '2027-02-28' && !p.started && !p.rolled && !p.staying && !p.asked);
  p.live = !p.gone;
  // 搬走點交 03-08 送出，承租人還沒確認：住的還是原本的承租人
  p.objected = on('承租人不同意');
  p.wait = on('等承租人確認') || p.objected ? '2027-03-08' : null;
  p.byAgent = !p.managed ? undefined : on('代管中') ? (on('代管剛結束') ? p.next : p.agent) : undefined; // 今天是哪一家業者經手
  p.noMail = on('沒有 Email');
  // 業者代收了幾期：從委託開始到今天，每月 1 日一期
  const months = [];
  for (let m = '2026-01'; m <= '2027-03'; m = m.endsWith('-12') ? `${Number(m.slice(0, 4)) + 1}-01` : `${m.slice(0, 5)}${String(Number(m.slice(5)) + 1).padStart(2, '0')}`) months.push(`${m}-01`);
  p.months = months.filter((d) => d >= p.recordFrom && d >= p.from && (d <= p.to || p.rolled || ((p.asked || p.staying) && p.managed) || (p.renew && d >= p.renew.from)) && !(p.gone && d > p.gone));
  p.agentRent = p.managed ? p.months.filter((d) => d >= p.startedOn).length * p.rent : 0;
  // 期滿還沒決定、屋主也沒收過錢：搬走之後，期滿後住的那幾天才算進來。已經搬走的，擺好的時候就收了
  const out = p.gone ?? p.wait;
  p.tail = p.staying && !p.managed && out ? Math.round((p.rent * Number(out.slice(8))) / 31) : 0;
  return p;
}

/** 在瀏覽器裡執行：照日期把動作一件一件做出來。回傳狀態，或被擋下的原因。 */
function build({ plans, sale, sold, today, stopOn, reg }) {
  let s = window.__empty('2026-01-05');
  const todo = [];
  const at = (day, type, a = {}) => todo.push({ day, i: todo.length, type, a });
  const act = (type, a = {}) => {
    const r = window.__act(s, { type, ...a });
    if (r.blocked) throw new Error(`${s.today} ${type}：${r.blocked}`);
    s = r.state;
  };
  at('2026-01-05', 'submit', { name: '四層透天', address: '台北市大安區和平東路二段 100 號', count: 4, file: '建物謄本.pdf', gotOn: '2026-01-04', city: '台北市', town: '大安區', section: '示範段一小段', buildNo: '1234', claim: '陳先生' });
  at('2026-01-08', 'approve', { result: reg.includes('共有') ? 'half' : 'mortgage' });
  const copy = (day, change) => {
    at(day, 'newCopy', { file: '新謄本.pdf', gotOn: day });
    if (change) at(day, 'copyPass', { change });
  };
  if (reg.includes('抵押塗銷了')) copy('2027-03-03', 'clear');
  if (reg.includes('查封')) copy('2027-03-04', 'seized');
  if (reg.includes('新謄本核對中') || reg.includes('新謄本補件')) copy('2027-03-07');
  if (reg.includes('新謄本補件')) at('2027-03-07', 'copyFail', { why: 'number' });
  at('2026-01-08', 'mark', { mark: { lotNos: '56', area: '62.15', floors: '一層 62.15', use: '住家用', parking: '沒有' } });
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
    const email = p.noMail ? '' : 'tenant@example.com';
    // 沒有 Email：印出來簽、上傳，對方從你交給他的連結確認是自己簽的
    const sign = (day, done, x, type) => {
      at(day, 'sendSign', { id: x, paper: p.noMail });
      if (p.noMail) {
        at(done, 'scan', { id: x, file: '紙本租約.pdf', date: done });
        at(done, 'confirm', { id: x, how: 'link' });
      } else at(done, type, { id: x });
    };
    /** 點交：有 Email 從連結確認，沒有就當面或在紙本上簽名，由經手的一方代為記錄。 */
    const hand = (day, x, kind, by, how) => {
      at(day, 'handSend', { id: x, kind, date: day, by, direct: !by && p.noMail });
      if (how) at(day, 'confirm', { id: x, by, ...how });
    };
    if (p.imported) at('2026-01-08', 'existing', { unit: p.unit, who: p.who, email, from: p.from, to: p.to, rent: p.rent, deposit: p.deposit, file: '舊租約.pdf', written: 'yes', recordFrom: p.recordFrom, as: id });
    else if (p.future) {
      at('2027-02-20', 'arrange', { kind: 'lease', units: [p.unit], id });
      at('2027-02-20', 'terms', { id, who: p.who, from: p.from, to: p.to, rent: p.rent, deposit: p.deposit, email, early: 'yes' });
      sign('2027-02-20', '2027-02-24', id, 'signed');
      at('2027-02-24', 'collect', { id, date: '2027-02-24' });
    } else {
    at('2026-02-20', 'arrange', { kind: 'lease', units: [p.unit], id });
    at('2026-02-20', 'terms', { id, who: p.who, from: p.from, to: p.to, rent: p.rent, deposit: p.deposit, email, early: 'yes' });
    sign('2026-02-20', '2026-02-24', id, 'signed');
    at(p.from, p.atAgent ? 'addDepositAtAgent' : 'collect', { id, date: p.from });
    hand(p.from, id, 'in', p.atAgent ? p.agent : undefined, { how: p.noMail ? 'onsite' : 'link' });
    }
    // 過期沒搬：到期隔天就請他搬走，之後不再自己收租金
    if (p.asked) {
      at('2027-02-20', '到期後不自己收租金', { id });
      at('2027-03-01', 'ask', { id, date: '2027-03-01' });
    }
    // 期滿之後照收租金：先說過後果，選了「租金」才記得進去
    if (p.rolled) at('2027-03-01', 'rent', { id, period: 'gap-2027-03-01', date: '2027-03-01', amount: p.rent, as: 'rent' });
    if (p.managed && !p.future) at('2027-03-02', 'agentFee', { id: `M${p.unit}` });
    if (p.owed) at('2027-02-02', '沒收到 2 月租金', { id });
    if (p.renew) {
      const n = `R${p.unit}`;
      const day = p.gap ? '2027-03-02' : '2027-02-18';
      // 到期後那一期還沒收，續約才接得到 03-20；簽好之後補收中間 19 天
      if (p.gap) for (const d of ['2027-02-18', '2027-03-01']) at(d, '到期後不自己收租金', { id }); // 停在 03-01，快轉才不會順手收掉
      at(day, 'renew', { id, newId: n });
      at(day, 'terms', { id: n, from: p.renew.from, to: p.renew.to, rent: p.rent, deposit: p.deposit, email, early: 'no' });
      sign(day, day, n, 'renewSigned');
      if (p.gap) at(day, '補收中間那幾天', { id });
    }
    const last = p.started ? `R${p.unit}` : id;
    if (p.gone) hand(p.gone, last, 'out', p.managed ? p.agent : undefined, p.noMail ? { how: 'paper', file: '點交紀錄.jpg' } : { how: 'link' });
    if (p.wait) hand(p.wait, last, 'out', p.byAgent);
    if (p.wait) at(p.wait, 'opened', { id: last });
    if (p.objected) at('2027-03-09', 'object', { id: last, text: '電表度數抄錯了' });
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
    if (x.type.startsWith('補收')) window.__skip = window.__skip.filter((k) => k !== `${x.a.id}gap-2027-03-01`);
    else if (x.type.startsWith('到期後')) window.__skip.push(`${x.a.id}gap-2027-03-01`);
    else if (x.type === 'existing') {
      act(x.type, x.a);
      // 補登的編號是系統給的，換成和別的租約一樣的寫法，後面才對得到
      s = JSON.parse(JSON.stringify(s).replaceAll(`"${s.cases.at(-1).id}"`, `"${x.a.as}"`));
    } else if (x.type.startsWith('沒收到')) {
      const e = s.entries.find((y) => y.caseId === x.a.id && y.period === '2027-02-01');
      window.__skip.push(`${x.a.id}2027-02-01`);
      act('voidEntry', { id: e.id });
    } else {
      // 共有：沒有同意書、同意書還在核對，都不能送簽；核對過才行
      if (x.type === 'sendSign' && reg.includes('共有')) {
        const no = (when) => {
          const r = window.__act(s, { type: 'sendSign', ...x.a });
          if (!r.blocked.includes('還不夠')) throw new Error(`${s.today} ${x.a.id} ${when}就能送簽`);
        };
        no('沒有同意書');
        act('consent', { id: x.a.id, rows: ['0002 陳＊＊'], kind: '共有人同意書', file: '同意書.pdf' });
        no('同意書還沒核對');
        act('consentOk', { id: x.a.id });
      }
      act(x.type, x.a);
    }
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
  ['剛好一半也算同意夠了', 'title-rules.ts', 'people * 2 > all && share.num * 2 > share.den', 'people * 2 >= all && share.num * 2 >= share.den', ['欠租×共有']],
  ['有查封也能過戶', 'owner-rules.ts', 'return seizureOf(s) && !s.doneCopy ? ', 'return (false as boolean) ? ', ['已過戶×查封']],
  ['沒有抵押也要辦塗銷', '\0rules', "if (limitOf(s, 'mortgage')) add(", 'add(', ['賣房進行中×抵押塗銷了']],
  ['補件沒有列進要處理的事', 'unit-acts.ts', "s.recheck?.stage === 'failed'", "s.recheck?.stage === 'nope'", ['快到期×新謄本補件']],
  ['新謄本還沒核對就換上去', 'owner-rules.ts', "submittedOn: s.today, stage: 'review' };\n  },\n  dropCopy", "submittedOn: s.today, stage: 'review' };\n    s.title.printedOn = a.gotOn;\n  },\n  dropCopy", ['代管中×新謄本核對中']],
  ['寄出點交就算搬走', 'owner-rules.ts', "    if (!a.direct) log(s, c, `${a.by ? ", "    if (a.kind === 'out') { doMoveOut(s, a.id, a.date, a.by); return; }\n    if (!a.direct) log(s, c, `${a.by ? ", ['快到期×等承租人確認']],
  ['看不到承租人寫了什麼', 'owner-rules.ts', "if (a.text) x.notes.push(", "if (a.text === '') x.notes.push(", ['欠租×承租人不同意']],
  ['不同意之後沒有地方處理', 'confirm-acts.ts', "{ main: handAct(ui, c, x.kind as 'in' | 'out', x), second: [other]", '{ second: [other]', ['快到期×承租人不同意']],
  ['等確認時不能改用紙本', 'confirm-acts.ts', "{ second: [a.resend, other], more: [...(hand", '{ second: [a.resend], more: [...(hand', ['續約已簽×等承租人確認']],
  ['屋主能代業者確認', 'confirm-acts.ts', '  if (x.by) return out(', '  if (x.by && !x.sent) return out(', ['代管中×等承租人確認']],
  ['搬走確認後還能取消', 'lease-acts.ts', "'租金都收齊了，按「結清」就辦完了。'].filter(Boolean).join(''), { main: a.settle, second: [", "''].filter(Boolean).join(''), { main: a.settle, second: [{ ...a.settle, label: '更正：還沒搬走' }, ", ['快到期×已搬走沒結清']],
  ['沒結清就擋過戶', 'owner-rules.ts', "完成登記的，請上傳新謄本。' : ''", "完成登記的，請上傳新謄本。' : s.cases.some((c: Case) => c.movedOut && !c.closedOn) ? '還沒結清' : ''", ['已搬走沒結清×已過戶']],
  ['還沒確認，押金就能交給買方', 'sale.tsx', 'const busy = (s: State, d: Deposit) => !!s.transfer && ', 'const busy = (s: State, d: Deposit) => !s.transfer && ', ['等承租人確認×已過戶']],
  ['沒有 Email 也寫寄了信', 'owner-rules.ts', '  if (c.email) return `，寄信告訴', '  if (c.email || c.who) return `，寄信告訴', ['欠租×沒有 Email']],
  ['系統自動扣代管費', 'owner-rules.ts', '    net: rent - fee,', '    net: rent - fee - rents.length * 2000,', ['欠租×代管中']],
  ['期限清單只看 50 天', 'unit-acts.ts', 'x.days <= 90', 'x.days <= 50', ['欠租×快到期']],
  ['有查封還能送簽', 'owner-rules.ts', 'if (seized) return { state, blocked: seized };', '', ['欠租×查封']],
  ['有抵押，租約頁沒有說', 'lease.tsx', "(lived || c.stage === 'signed') && !c.closedOn", "c.stage === 'nope' && !c.closedOn", ['快到期×還沒入住', '欠租×快到期']],
  ['沒有反對也寫成逾期', '\0rules', 'const against = (c) => !!c.asked ||', 'const against = (c) => !!c ||', ['欠租×沒有期限']],
  ['還沒入住也寫成跟著房子走', '\0rules', "return { key: 'await', label: '等買方同意'", "return { key: 'follow', label: '租約跟著房子'", ['還沒入住×已過戶']],
  ['月中過戶不分租金', 'money-rules.ts', 'const theirs = p.from >= at ? total : days(at, p.to);', 'const theirs = 0;', ['補登×已過戶']],
  ['月中過戶少分交屋那一天', 'money-rules.ts', 'const theirs = p.from >= at ? total : days(at, p.to);', 'const theirs = p.from >= at ? total : days(at, p.to) - 1;', ['補登×已過戶']],
  ['補登寫成雙方都簽好', 'owner-rules.ts', '`補上登錄之前就有的租約。${OWN_WORD}`', "'雙方都簽好了'", ['欠租×補登']],
  ['搬走不退多收的租金', 'money-rules.ts', 'overLeft: over - swap', 'overLeft: 0', ['快到期×已搬走沒結清']],
  ['期滿隔天就當作沒有期限', '\0rules', 'const agreed = (s, c) => s.entries.some(', 'const agreed = (s, c) => s.today > c.to || s.entries.some(', ['期滿沒決定×補登']],
  ['業者代收就算屋主收了期滿後的租金', '\0rules', "e.in > 0 && e.by !== 'agent' && !e.stay", 'e.in > 0 && !e.stay', ['代管中×期滿沒決定']],
  ['期滿後的錢，沒決定就算欠租', 'owner-rules.ts', 'p.after && !c.refusedOn && staying(s, c)', 'p.after && !c.refusedOn && staying(s, c) && !s.today', ['期滿沒決定×補登']],
  ['買方還沒決定，也要通知換出租人', 'owner-rules.ts', "(R.leaseOutcome(s, c).key === 'follow' ||", "(R.leaseOutcome(s, c).key !== 'over' ||", ['還沒入住×已過戶']],
  ['買方後來接手的，不用再通知', 'owner-rules.ts', '!(s.notifiedTo ?? []).includes(tenantKey(c))', '!s.notified', ['還沒入住×已過戶']],
  ['舊謄本的提醒不在限制旁邊', 'asset.tsx', '(old && oldCopy(s) ?', '(old && !s.title ?', ['欠租×快到期']],
  ['代管費算成持有的支出', 'owner-rules.ts', "out: n, cat: '付給業者'", "out: n, cat: '持有的支出'", ['代管中×快到期']],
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
      return `import * as __rules from './owner-rules';\nimport { empty as __empty } from './seeds';\n${code.replace('const [store, set] = useState(() => initial(FIRST));', (x) => `${x}\n  Object.assign(window, { __store: store, __set: set, __rules, __empty, __act: __rules.act });`)}`;
    },
  }]);
  if (!hit) throw new Error(`對不到要弄壞的地方：${broken[0]}`);
  const dir = mkdtempSync(join(tmpdir(), 'pairs-'));
  const file = join(dir, 'index.html');
  writeFileSync(file, html);
  const pages = await Promise.all(Array.from({ length: 3 }, async () => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei', reducedMotion: 'reduce' })).newPage();
    page.setDefaultTimeout(10_000); // 四段同時跑時，3 秒有時點不到，不是畫面的錯
    await page.goto(pathToFileURL(file).href, { timeout: 30_000 }); // 好幾段同時跑時開得慢
    return page;
  }));
  return { pages, done: () => rmSync(dir, { recursive: true, force: true }) };
};

/* ---------- 一種擺法：讀畫面、和自己推的比、每一件都按完 ---------- */
async function check(page, name, units, sale, sold, stopOn, reg = []) {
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
      // 續約或換承租人：選「不續租，先不找人」。點交：寄連結，沒有 Email 就當面
      if (await radios.count()) {
        const link = box.getByRole('radio', { name: /寄連結給對方確認/ });
        const out = box.getByRole('radio', { name: /^已經請.*搬走$/ });
        if (await out.count()) await out.check();
        else if (!(await link.count())) await radios.last().check();
        else if (await link.isEnabled()) await link.check();
      }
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
  const { s, blocked } = await page.evaluate(build, { plans, sale, sold, stopOn, reg, today: TODAY });
  await load(s);
  const seized = reg.includes('查封');
  const mortgage = !reg.includes('共有') && !reg.includes('抵押塗銷了');

  /* 過戶是已經發生的事，沒結清、沒確認都記得下來（#1584）。只有查封會擋 */
  if (sold && seized) {
    if (!blocked.includes('查封登記')) say(`有查封就過戶，應該擋下，結果是「${blocked}」`);
    sold = false;
  } else if (blocked) say(`過戶被擋：${blocked}`);

  /* ---------- 應該看到什麼：從日子推，不問原型 ---------- */
  const use = plans.map((p) => (p.future ? '還沒登記' : p.gone ? '沒有人用' : p.staying ? '租期滿了還住著' : p.to < TODAY && !p.renew && !p.rolled ? '租期過了還沒搬' : '出租'));
  const count = (k) => use.filter((x) => x === k).length;
  const who = ['自己住 1', '借人 1', ...['出租', '租期滿了還住著', '租期過了還沒搬', '沒有人用', '還沒登記'].filter(count).map((k) => `${k} ${count(k)}`)].join('、');
  const todos = plans.flatMap((p) => [
    p.owed && p.live && `${p.where}欠 2027-02 的租金 ${yuan(p.rent)}，晚了 37 天`,
    p.on.soon && p.live && !p.wait && `${p.where}租約剩 51 天`,
    p.on.over && p.live && !p.wait && !p.byAgent && `${p.where}租期過了，${p.who}還沒搬`,
    // 屋主還沒表態：先問要不要續租，不說已經沒有期限。業者代收的不算你同意續住
    p.staying && p.live && !p.wait && `${p.where}租期滿了，${p.who}還住著`,
    // 對方寫了不同意，換你處理；業者經手的由業者談。只是在等，就不算要處理的事
    p.objected && !p.byAgent && `${p.where}：${p.who}不同意搬走點交`,
    p.noMail && !p.imported && new RegExp(`^${p.where}：\\d+ 份文件要印出來交給${p.who}$`),
    p.noMail && p.renew && new RegExp(`^${p.where}續約：\\d+ 份文件要印出來交給${p.who}$`),
    p.gone && (p.atAgent ? `${p.where}：押金還在${p.agent}` : `${p.where}：${p.who}搬走了，退還押金`),
    p.on.ended && `${p.where}：委託在 2027-03-05 結束了，還有`,
    p.on.running && !p.on.ended && p.collects && `${p.where}：${p.agent}代收了租金，還有 ${yuan(p.agentRent - 2000)}沒交給你`,
  ]).concat(seized && '房子有查封登記', reg.includes('新謄本補件') && '新謄本沒有通過核對，要補件').filter(Boolean);
  const deposits = plans.map((p) => [p.where, p.who, p.atAgent ? p.agent : '你', yuan(p.deposit)]);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const all = sum(plans.map((p) => p.deposit));

  /* ---------- 總覽 ---------- */
  const home = await at('');
  same('總覽的「誰在用」', home.facts['誰在用'], who);
  if (!home.text.includes(`另外保管押金 ${yuan(all)}`)) say(`總覽的押金合計不是 ${yuan(all)}`);
  same('總覽的「誰的」', home.facts['誰的'], reg.includes('共有') ? '你和其他 1 人共有，你有 2 分之 1' : '你一個人的');
  // 謄本舊了，提醒就寫在這一格
  const old = !sold && !seized && !reg.includes('抵押塗銷了') ? '。謄本超過 3 個月，可能已經不同' : '';
  same('總覽的限制', home.facts['有什麼限制'], `${mortgage ? '有房貸抵押' : '沒有抵押'}，${seized ? '有查封' : '沒有查封'}${old}`);
  /* 登記內容：新謄本核對好以前，仍是舊的那一份 */
  const deed = await at('/title');
  const printed = seized ? '2027-03-04' : reg.includes('抵押塗銷了') ? '2027-03-03' : '2026-01-04';
  if (sold) {
    if (!deed.text.includes(`${TODAY} 起，所有權人是買方`)) say('登記內容沒有寫買方是新的所有權人');
    if (deed.buttons.some((b) => /換新謄本|換一份|標示/.test(b.name))) say('賣掉之後，登記內容還能改');
    if (home.facts['登記完成日'] !== TODAY) say(`賣掉之後，總覽的登記完成日是「${home.facts['登記完成日']}」`);
  } else if (!home.text.includes(`依 ${printed} 的謄本`) || !deed.text.includes(printed)) say(`登記內容應該是 ${printed} 的那一份`);
  if (!sold && reg.includes('新謄本核對中') && !(deed.text.includes('正在核對新謄本') && home.text.includes('新謄本核對中'))) say('新謄本核對中，沒有寫出來');
  if (!sold) same('補件時的主要按鈕', deed.main, reg.includes('新謄本補件') ? '換一份再送' : '');
  same('登記內容列的限制', part(deed, '抵押與查封').rows.map((r) => r.cells[0]).sort(), [mortgage && '抵押', seized && '查封'].filter(Boolean).sort());
  same('登記內容列幾位所有權人', part(deed, '誰持有').rows.length, reg.includes('共有') ? 2 : 0);
  const list = part(home, '要處理的事');
  if (!sold) {
    const want = [...todos, ...(sale ? ['整棟：簽了買賣契約，等過戶'] : [])];
    const got = list.items.map((x) => x.title);
    const hits = (g, t) => (t instanceof RegExp ? t.test(g) : g.startsWith(t));
    for (const t of want) if (got.filter((g) => hits(g, t)).length !== 1) say(`總覽要有一件「${t}」，現在是 ${JSON.stringify(got)}`);
    for (const g of got) if (!want.some((t) => hits(g, t))) say(`總覽多了一件「${g}」`);
    same('總覽寫的件數', Number(list.note.match(/^(\d+) 件/)?.[1] ?? 0), got.length);
    for (const x of list.items) if (!x.acts.some((a) => !a.off)) say(`總覽的「${x.title}」沒有按鈕`);
    for (const p of plans.filter((x) => x.gone && x.owed)) if (!list.items.find((x) => x.title.startsWith(p.where + '：') && x.detail.includes('租金沒收'))) say(`總覽沒有說${p.where}還有租金沒收`);
    // 不用處理的單位：一句話要說對誰住著、到哪天
    for (const p of plans) {
      const line = part(home, '現在不用處理').rows.find((r) => r.cells[0] === p.where)?.cells[1];
      const to = p.wait ? `租給${p.who}，等對方確認搬走點交` : p.gap ? `租給${p.who}，續約 ${p.renew.from} 開始，到 ${p.renew.to}` : p.future ? `還沒登記誰在用。${p.byAgent ? `${p.byAgent}代管。` : ''}等到 2027-04-01 交屋` : p.rolled && !p.renew ? `租給${p.who}，沒有期限` : p.staying ? `租給${p.who}，2027-02-28 就到期了，還住著` : p.asked ? `租給${p.who}，2027-02-28 就到期了，還沒搬` : `租給${p.who}，到 ${p.started ? p.renew.to : p.to}`;
      if (line && p.live && !line.startsWith(to)) say(`總覽寫${p.where}「${line}」，應該是「${to}」`);
    }
    // 90 天內到期的都列出來，已經在「要處理的事」的也列（#1586）
    const ends = part(home, '接下來 90 天會到期').rows.map((r) => r.cells.join('｜'));
    for (const p of plans.filter((x) => x.on.soon && x.live)) if (ends.filter((x) => x.includes(p.where) && x.includes('2027-04-30')).length !== 1) say(`接下來 90 天沒有列${p.where}租約到期：${JSON.stringify(ends)}`);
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
    if (p.rolled && !p.renew && p.live && !p.wait && !sold && (!L.text.includes('出租中，沒有期限') || /還沒搬/.test(L.text))) say(`${p.where}屋主沒有反對，租約頁要寫沒有期限，不寫還沒搬`);
    if (p.staying && p.live && !p.wait && !sold) {
      if (!L.text.includes('租期滿了，對方還住著') || /出租中，沒有期限|是沒有期限的租約/.test(L.text)) say(`${p.where}屋主還沒決定，租約頁不能說已經沒有期限`);
      if (!L.buttons.some((b) => b.name === '續約')) say(`${p.where}期滿了，租約頁沒有直接看得到的續約`);
    }
    if (p.imported && (!L.text.includes('屋主自己填的，承租人沒確認') || L.text.includes('雙方都簽好了'))) say(`${p.where}補登的租約，沒有寫承租人沒確認`);
    // 房貸在 2015 年就登記了，租約都比它晚簽：要說可能被法院除去
    if (mortgage && !sold && !p.gone && !(p.started ? R : L).text.includes('可能被法院解除')) say(`${p.where}有抵押，租約頁沒有說`);
    if (p.renew && /還沒搬/.test(L.text + R.text)) say(`${p.where}續約簽好了，租約頁還寫沒搬`);
    if (p.on.over && !p.renew && p.live && !p.wait && !sold && !L.text.includes('租期過了還沒搬')) say(`${p.where}過期沒搬，租約頁沒有寫`);
  }

  /* ---------- 有查封就不能再簽：拿現在這一份辦續約、送簽，看擋不擋 ---------- */
  if (!sold && !reg.includes('共有')) for (const p of plans.filter((x) => x.live && !x.future && !x.renew && !x.wait && !x.asked)) {
    const why = await page.evaluate(([unit, email]) => {
      let s = window.__store.state;
      for (const a of [{ type: 'renew', id: `L${unit}`, newId: 'TRY' }, { type: 'terms', id: 'TRY', from: '', to: '2029-12-31', rent: 20000, deposit: 0, email, early: 'no' }, { type: 'sendSign', id: 'TRY' }]) {
        if (a.type === 'terms') a.from = window.__rules.renewFrom(s, s.cases.find((c) => c.id === `L${unit}`));
        const r = window.__act(s, a);
        if (r.blocked) return `${a.type}：${r.blocked}`;
        s = r.state;
      }
      return '';
    }, [p.unit, p.noMail ? '' : 'tenant@example.com']);
    if (seized ? !/sendSign：.*查封/.test(why) : /查封/.test(why) || why) say(`${p.where}${seized ? '有查封，續約送簽要擋下' : '沒有查封，續約要能送簽'}，結果是「${why}」`);
  }

  /* ---------- 承租人確認：寄了沒、寫了什麼、能不能取消 ---------- */
  for (const p of plans) {
    const page_ = pages[`${p.started ? 'R' : 'L'}${p.unit}`];
    const can = (re) => page_.buttons.some((b) => re.test(b.name) && !b.off);
    const ask = part(page_, '承租人確認');
    const text = page_.text;
    if (p.wait) {
      if (!text.includes('寄到 tenant@example.com') || !text.includes('2027-04-07 以前都能確認')) say(`${p.where}等確認，沒有寫寄到哪、到哪天`);
      if (p.objected !== text.includes('電表度數抄錯了')) say(`${p.where}${p.objected ? '看不到承租人寫了什麼' : '沒有人不同意，卻寫了'}`);
      if (/退押金並結清/.test(page_.buttons.map((b) => b.name).join())) say(`${p.where}還沒確認就能退押金`);
      if (!p.byAgent && !sold && !(can(/^改用當面或紙本確認$/) && (can(/^重寄連結$/) || p.objected))) say(`${p.where}等確認時，不能重寄或改用紙本：${page_.buttons.map((b) => b.name)}`);
      if (p.byAgent && can(/重寄|改用|更正：還沒搬走/)) say(`${p.where}由業者經手，屋主卻能代為確認`);
    }
    if (p.gone && can(/更正：還沒搬走|不搬了/)) say(`${p.where}雙方確認過搬走，還能取消`);
    if (p.gone || !p.started) if (!ask.rows.length && !p.renew && !p.future && !(p.imported && !p.gone)) say(`${p.where}看不到以前確認過的點交`);
    if (p.noMail) {
      if (!p.imported && !part(pages[`L${p.unit}`], '印出來交給承租人的').rows.length) say(`${p.where}沒有 Email，看不到要印出來交的文件`);
      if (/寄信告訴|寄給/.test(pages[`L${p.unit}`].text)) say(`${p.where}沒有 Email，卻寫寄了信`);
    }
  }

  /* ---------- 現金帳：押金在誰手上、業者手上多少 ---------- */
  const money = await at('/money');
  same('現金帳的押金', part(money, '押金').rows.map((r) => [r.cells[0], r.cells[1], r.cells[3], r.cells[4]]).sort(), deposits.slice().sort());
  const atAgent = sum(plans.filter((p) => p.collects).map((p) => (money.rows.filter((r) => r[1]?.includes(`${p.agent}代收`) || (p.on.ended && r[1]?.includes(`${p.next}代收`))).length ? 1 : 0)));
  const AWAY = /在[^，。]*那裡，沒交給你/;
  // 兩個數字自己加一遍：收入是收到的租金，付給業者是業者記的代管費（每家一筆 2,000）
  const n = (x) => Number((x ?? '').replace(/[^\d-]/g, '') || 0);
  const rentIn = sum(plans.map((p) => p.months.length * p.rent - p.owed + (p.gone ? p.tail : 0) + (p.gap ? Math.round((p.rent * 19) / 31) : 0))); // 補簽的續約 03-20 才開始，中間 19 天照原本的租金算
  const fees = plans.filter((p) => p.managed && !p.future).length * 2000;
  same('現金帳的四個數字', ['持有的收入', '持有的支出', '付給業者', '持有期間的收益'].map((k) => n(money.facts[k])), [rentIn, 0, fees, rentIn - fees]);
  for (const p of plans.filter((x) => x.managed && !x.future)) same(`${p.where}委託頁寫的代收與沒交`, part(await at(`/mandate/M${p.unit}`), `${p.agent}代收的錢`).note, `代收 ${yuan(p.agentRent)}，${p.agent}記的代管費 2,000 元，已經交給你 0 元，還沒交 ${yuan(p.agentRent - 2000)}`);
  if (!!atAgent !== AWAY.test(money.text)) say(`現金帳${atAgent ? '沒有說業者手上還有錢' : '說業者手上還有錢，其實沒有'}`);

  /** 月中過戶要分給買方的：搬走的、還在等確認搬走的由承租人拿回去，不分。 */
  const toBuyer = (p) => (p.gone || p.wait || p.future ? 0 : p.gap ? Math.round((Math.round((p.rent * 19) / 31) * 10) / 19) : p.months.includes('2027-03-01') ? Math.round((p.rent * 22) / 31) : 0);
  /** 月中搬走，3 月收了整月：照天數退。 */
  const toTenant = (p) => {
    // 委託結束後，過期還住著的由屋主請他搬走、今天點交；業者代收過 3 月整月
    const out = p.gone ?? p.wait ?? (!sold && (p.asked || p.staying) && p.on.ended && !p.byAgent && !p.renew ? TODAY : null);
    return out && p.months.includes('2027-03-01') ? p.rent - Math.round((p.rent * Number(out.slice(8))) / 31) : 0;
  };
  /* ---------- 賣房頁 ---------- */
  const sell = await at('/sale');
  const table = part(sell, sold ? '每個單位後來怎樣' : '賣掉之後，每個單位會怎樣').rows;
  for (const p of plans) {
    const mine = table.filter((r) => r.cells[0] === p.where);
    const want = p.gone ? null : p.wait ? '等承租人確認搬走' : p.future ? '等買方同意' : p.to < TODAY && !p.renew ? '買方可以不接' : p.to < TODAY && !p.started ? '還要確認' : sold && p.renew && !p.started ? '續約等買方同意' : '租約跟著房子';
    if (mine.length !== 1) say(`賣房頁把${p.where}列成 ${mine.length} 列`);
    if (want) same(`賣房頁的${p.where}`, mine[0]?.cells[1], want);
    else if (/租約跟著房子|買方可以不接|還要確認|等買方/.test(mine[0]?.cells[1])) say(`${p.where}搬走了，賣房頁還寫「${mine[0].cells[1]}」`);
  }
  same('賣房頁的押金', part(sell, sold ? '押金' : '押金怎麼交').rows.map((r) => [r.cells[0], r.cells[1], r.cells[2].split(/保管/)[0], r.cells[3]]).sort(), deposits.slice().sort());
  const jobs = part(sell, sale ? '要辦的事' : '到時候要辦的事').items;
  for (const p of plans) {
    const has = (re) => jobs.filter((x) => x.title.startsWith(p.where) && re.test(x.title)).length;
    // 月中過戶：03-01 收了整月，03-10 起 22 天算買方。補簽續約的中間 19 天，買方 10 天。搬走的、還在等確認的另外算
    const cut = sold ? toBuyer(p) : 0;
    const split = jobs.filter((x) => x.title === `${p.where} 2027-03 的租金按天分給買方`);
    same(`賣房頁${p.where}分租金`, split.map((x) => x.detail.match(/交給買方 ([\d,]+ 元)/)?.[1]), cut ? [yuan(cut)] : []);
    // 換出租人的通知：只列真的跟著房子走的；買方還沒決定、還在等承租人確認搬走的都不列
    if (p === plans[0]) {
      const moved = plans.filter((x) => !x.gone && !x.wait && !x.future && (x.to >= TODAY || x.started)).map((x) => x.who);
      same('賣房頁要通知換出租人的', jobs.filter((x) => x.title === '書面通知承租人換出租人').map((x) => x.detail.match(/^通知([^。]*)/)?.[1].split('、').sort()), moved.length ? [moved.sort()] : []);
    }
    same(`賣房頁${p.where}欠租的件數`, has(/租金(先記好|還沒收)/), p.owed && p.live ? 1 : 0);
    same(`賣房頁${p.where}結清的件數`, has(/結清/), p.gone ? 1 : 0);
    same(`賣房頁${p.where}等確認的件數`, has(/搬走點交還沒確認/), p.wait ? 1 : 0);
    same(`賣房頁${p.where}要印出來交的件數`, has(/印出來交給/), p.noMail ? (p.renew ? 1 : 0) + (p.imported ? 0 : 1) : 0);
    same(`賣房頁${p.where}決定管到哪天的件數`, has(/管到哪一天/), p.on.running ? 1 : 0);
    if (stopOn && p.managed) same(`賣房頁${p.where}管到哪天`, jobs.filter((x) => /管到哪一天/.test(x.title)).map((x) => [x.state, x.detail]), [['好了', `管到 ${stopOn}`]]);
  }
  same('賣房頁取消抵押的件數', jobs.filter((x) => x.title.includes('取消抵押')).length, mortgage ? 1 : 0);
  same('賣房頁提到其他共有人', sell.text.includes('其他共有人要同意'), reg.includes('共有') && !sold);
  if (sale && seized) {
    if (sell.main !== '看登記' || !sell.buttons.some((b) => b.name === '記下過戶' && b.off)) say(`有查封時，賣房頁的主要按鈕是「${sell.main}」，記下過戶要不能按`);
    if (!sell.text.includes('房子有查封登記')) say('賣房頁沒有說有查封不能過戶');
  }
  if (sale) {
    const open = jobs.filter((x) => x.state === '還沒');
    for (const x of open) if (!x.acts.some((a) => !a.off) && sell.main === '') say(`賣房頁的「${x.title}」沒有地方可以按`);
    const held = sold ? plans.filter((p) => !p.gone && !p.wait).length : 0; // 要退給承租人的、還在等確認的，不是交給買方
    if (!sold && !seized && sell.buttons.some((b) => b.name === '記下過戶' && b.off)) say('沒辦完就不能記過戶');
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
    const want = p.gone ? '已搬走，還沒結清' : p.wait ? (p.objected ? '承租人不同意搬走點交' : '等承租人確認搬走點交') : sold ? (p.future || (p.to < TODAY && !p.started) ? '等買方決定' : '出租人換成買方了') : p.future ? '已簽約，還沒入住' : p.gap ? `續約 ${p.renew.from} 開始` : p.staying ? '租期滿了，對方還住著' : p.rolled && !p.renew ? '出租中，沒有期限' : p.to < TODAY && !p.renew ? '租期過了還沒搬' : '出租中';
    same(`正在辦的事裡${p.where}的狀況`, now?.[1], want);
    if (p.gone && !now[3].endsWith(p.gone)) say(`正在辦的事裡${p.where}的期間寫「${now[3]}」，搬走是 ${p.gone}`);
    if (p.started && p.owed && !sold) same(`正在辦的事裡${p.where}上一份的狀況`, mine.find((r) => r[0].includes('出租'))[1], p.gone ? '已續約，還沒結束' : '已續約，還有租金沒收');
  }

  /* ---------- 每一件都按下去做完 ---------- */
  const total = () => page.evaluate(() => window.__store.state.entries.filter((e) => e.cat !== '押金').reduce((t, e) => t + e.in - e.out, 0));
  const income = await total();
  const NOT_YET = /沒有人用|簽了買賣契約|查封登記|新謄本/;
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
  /** 等承租人確認的，用真正的畫面走完：一半改用紙本，不同意的由對方打開連結再確認。業者經手的由業者重寄。 */
  const answer = async () => {
    // 沒有事先送出、剛才按待辦才送出的（例如過期沒搬），一樣由對方打開連結確認
    const open_ = (await state()).cases.filter((c) => (c.asks ?? []).some((x) => x.state === 'wait')).map((c) => c.id);
    for (const id of open_) {
      const u = plans.find((x) => id.endsWith(x.unit));
      const p = { ...u, objected: u.objected || !u.wait };
      let r = await at(`/rent/${id}`);
      if (p.byAgent && p.objected) {
        const x = await page.evaluate(([c, by]) => window.__act(window.__store.state, { type: 'handSend', id: c, kind: 'out', date: '2027-03-08', by, again: true }), [id, p.byAgent]);
        if (x.blocked) say(`業者更正重寄被擋：${x.blocked}`);
        await load(x.state);
        r = await at(`/rent/${id}`);
      }
      if (!r.text.includes('等承租人確認搬走點交')) say(`${p.where}重寄之後，沒有變回等承租人確認`);
      if (r.main && !p.owed) say(`${p.where}在等對方，主要按鈕卻是「${r.main}」`);
      if (!p.byAgent && !p.objected) {
        await page.getByRole('button', { name: '改用當面或紙本確認', exact: true }).click();
        await page.getByRole('radio').last().check();
        await page.locator('input[type=file]').setInputFiles({ name: '點交紀錄.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('x') });
        await page.getByRole('button', { name: '記下確認', exact: true }).click();
      } else {
        await page.getByRole('button', { name: '看承租人打開的畫面', exact: true }).click();
        await page.getByRole('button', { name: '內容沒錯，確認', exact: true }).click();
      }
      await settle();
      const done = await at(`/rent/${id}`);
      if (!done.text.includes(p.byAgent || p.objected ? '從連結確認' : '在紙本簽名')) say(`${p.where}確認之後，沒有寫怎麼確認的`);
      if (!p.owed && u.wait && done.facts['搬走'] !== '2027-03-08') say(`${p.where}確認之後，搬走日是「${done.facts['搬走']}」`);
      if (done.buttons.some((b) => /更正：還沒搬走|不搬了/.test(b.name))) say(`${p.where}確認之後還能取消搬走`);
    }
  };
  if (!sold) {
    await clear();
    for (let i = 0; i < 3 && (await state()).cases.some((c) => (c.asks ?? []).some((x) => x.state === 'wait')); i++) {
      await answer();
      await clear();
    }
  }
  function clear() {
    return drain('', '總覽', (r) => part(r, '要處理的事').items.filter((x) => !NOT_YET.test(x.title)).map((x) => ({ title: x.title, name: x.acts.at(-1)?.name })));
  }
  if (!sold && (seized || reg.includes('新謄本補件') || reg.includes('新謄本核對中'))) {
    // 換一份新的謄本，核對通過：查封沒有了，補件的那一件也不見
    let now = await state();
    for (const a of [...(reg.includes('新謄本核對中') ? [] : [{ type: 'newCopy', file: '新謄本.pdf', gotOn: now.today }]), { type: 'copyPass', change: seized ? 'clear' : 'same' }]) {
      const r = await page.evaluate(([x, y]) => window.__act(x, y), [now, a]);
      if (r.blocked) say(`${a.type} 被擋：${r.blocked}`);
      now = r.state;
    }
    await load(now);
    const r = await at('');
    if (/查封登記|要補件|新謄本核對中/.test(r.text) || !r.text.includes('沒有查封')) say('新謄本核對通過了，總覽還寫著查封或補件');
  }
  if (seized && sale) {
    // 查封塗銷之後就能過戶
    const r = await page.evaluate((d) => window.__act(window.__store.state, { type: 'transfer', date: d }), TODAY);
    if (r.blocked) say(`塗銷查封之後還是不能過戶：${r.blocked}`);
    else await load(r.state);
    sold = !r.blocked;
  }
  if (sold) {
    const waiting = plans.some((p) => p.wait) && !(await state()).cases.every((c) => !(c.asks ?? []).some((x) => x.state === 'wait'));
    if (waiting) {
      // 不同意的先更正重寄，再等對方確認；其他的不用等，也不會擋住別的交接
      await drain('/sale', '賣房頁', (r) => part(r, '要辦的事').items.filter((x) => /還沒確認/.test(x.title)).flatMap((x) => x.acts.filter((a) => a.name.startsWith('去處理')).map((a) => ({ title: x.title, name: a.name }))));
      await answer();
    }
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
      // 買方後來才同意接手的，也通知到了
      const last = await state();
      const told = last.notifiedTo ?? [];
      for (const c of last.cases.filter((x) => x.takenOver)) if (!told.includes(`${c.units.join()} ${c.who}`)) say(`買方接手了${c.who}的租約，沒有列通知`);
    }
  }
  // 錢：搬走的有從押金抵；其他欠租照數收到。收支只多了欠的那一期，少了照天數退給承租人的、分給買方的
  const got = (await total()) - income;
  same('做完之後多收的租金', got, sum(plans.map((p) => p.owed + (p.gone ? 0 : p.tail) - toTenant(p) - (sold ? toBuyer(p) : 0))));
  const over = await at('/money');
  if (AWAY.test(over.text) && sold) say('都辦完了，現金帳還說業者手上有錢');
  page.off('pageerror', onError);
  return bad;
}

/* ---------- 66 組 ---------- */
const SALE = ['賣房進行中', '已過戶'];
/** 同一戶不可能同時成立的。 */
const APART = {
  '快到期×沒有期限': '租約只有一個到期日',
  '過期沒搬×沒有期限': '屋主有反對就不是沒有期限',
  '快到期×期滿沒決定': '租約只有一個到期日',
  '過期沒搬×期滿沒決定': '請他搬走就是決定了',
  '續約已簽×期滿沒決定': '簽了續約就是決定了',
  '沒有期限×期滿沒決定': '收了期滿後的租金就不是沒決定',
  '期滿沒決定×還沒入住': '還沒開始，不會過期',
  '續約已簽×沒有期限': '簽了續約就有期限',
  '還沒入住×補登': '補登的只有已經住著的',
  '沒有期限×還沒入住': '還沒開始，不會過期',
  '欠租×還沒入住': '還沒開始，沒有租金',
  '快到期×還沒入住': '還沒開始',
  '過期沒搬×還沒入住': '還沒開始',
  '續約已簽×還沒入住': '還沒開始',
  '已搬走沒結清×還沒入住': '還沒開始',
  '等承租人確認×還沒入住': '還沒開始，沒有搬走點交',
  '承租人不同意×還沒入住': '還沒開始，沒有搬走點交',
  '快到期×過期沒搬': '租約只有一個到期日',
  '已搬走沒結清×等承租人確認': '確認過的不會再等',
  '已搬走沒結清×承租人不同意': '確認過的不會再等',
  '等承租人確認×承租人不同意': '一次只等一件',
  '等承租人確認×沒有 Email': '沒有 Email 就當面或用紙本，不會等連結',
  '承租人不同意×沒有 Email': '沒有 Email 就當面或用紙本，不會等連結',
};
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

// 登記的狀態和九種狀態、和彼此
const REG_APART = { '新謄本核對中×新謄本補件': '一次只有一份新謄本' };
for (const [i, r] of REG.entries())
  for (const x of [...NAMES, ...REG.slice(i + 1)]) {
    const name = REG.includes(x) ? `${r}×${x}` : `${x}×${r}`;
    if (REG_APART[name]) continue;
    const reg = [r, ...(REG.includes(x) ? [x] : [])];
    const own = REG.includes(x) || SALE.includes(x) ? [] : [x];
    const units = [['u3', own], ['u4', []]];
    if (SALE.includes(x)) jobs.push({ name, way: '同一棟', units, reg, sale: true, sold: x === '已過戶' });
    else for (const [way, sale, sold] of [['同一棟', false, false], ['再加賣房', true, false], ['再加過戶', true, true]]) jobs.push({ name, way, units, reg, sale, sold });
  }
/** 登錄還沒核對好：不管打開哪一頁，都只看得到核對的進度，不能出租、委託、賣掉。 */
async function early(page, failed) {
  const name = failed ? '登錄補件' : '登錄核對中';
  const bad = [];
  await page.evaluate((no) => {
    let s = window.__empty('2027-03-10');
    const act = (a) => (s = window.__act(s, a).state);
    act({ type: 'submit', name: '四層透天', address: '台北市大安區和平東路二段 100 號', count: 4, file: '建物謄本.pdf', gotOn: '2027-03-09', city: '台北市', town: '大安區', section: '示範段一小段', buildNo: '1234', claim: '陳先生' });
    if (no) act({ type: 'reject', why: 'name' });
    window.__set({ state: s, forms: {}, others: [], notice: '', rewind: null });
  }, failed);
  for (const path of ['', '/title', '/sale', '/money', '/matters', '/docs', '/who', '/rent/L1', '/mandate/M1']) {
    await page.evaluate((h) => (location.hash = h), `/properties/house${path}`);
    await page.waitForTimeout(30);
    const r = await page.evaluate(readPage);
    if (!r.text.includes(failed ? '謄本沒有通過核對' : '正在核對你的謄本')) bad.push(`${name}：${path || '總覽'} 沒有寫核對的進度`);
    if (r.buttons.some((b) => /出租|委託|賣掉|過戶/.test(b.name))) bad.push(`${name}：${path || '總覽'} 有不該有的按鈕`);
    if (r.main !== (failed ? '修正後重新送出' : '')) bad.push(`${name}：${path || '總覽'} 的主要按鈕是「${r.main}」`);
  }
  return bad;
}

async function all(broken, few) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const { pages, done } = await open(browser, broken);
  const [n, of] = (process.env.PART ?? '1/1').split('/').map(Number);
  const list = jobs.filter((x) => (few ? few.includes(x.name) : !ONLY || x.name === ONLY)).filter((_, i) => few || i % of === n - 1);
  const queue = [...list];
  const bad = few || ONLY ? [] : [...(await early(pages[0], false)), ...(await early(pages[1], true))];
  await Promise.all(pages.map(async (page) => {
    for (let x; (x = queue.shift()); ) x.bad = await check(page, `${x.name}（${x.way}）`, x.units, x.sale, x.sold, x.stopOn, x.reg).catch((e) => [`${x.name}（${x.way}）：停住 ${e.message.split('\n').slice(0, 3).join(' ')}`]);
  }));
  for (const x of list) bad.push(...x.bad);
  await browser.close();
  done();
  return { list, bad };
}

if (process.env.BREAK) {
  // 每次弄壞一個地方，只看會受影響的幾組，每一個都要被抓到
  let missed = 0;
  const [n, of] = (process.env.PART ?? '1/1').split('/').map(Number);
  for (const b of BREAKS.filter((_, i) => i % of === n - 1)) {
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
