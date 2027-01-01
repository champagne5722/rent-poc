import { describe, expect, it } from 'vitest';
import { REVERT_OF, UNDOABLE, delta, same } from './history';
import { ASSET_STARTS, assetParams, startStore } from './pages';
import { seed } from './seeds';
import { R, act, actionTypes, addDays, addMonths, creditOf, entryLock, periodsOf, run as record, splitsOf, type State } from './store';
import { undoLast } from './undo';

// 通用的撤銷測試（#1709）：每一種能撤銷或修正的動作，在每個起點做了再撤，整份狀態要和做之前完全一樣。
// 新增的動作要分到下面三類之一，否則第一個測試失敗。

/* eslint-disable @typescript-eslint/no-explicit-any */
type Action = { type: string } & Record<string, any>;

/** 沒有撤銷也沒有修正按鈕的動作，和理由。 */
const NONE: Record<string, string> = Object.fromEntries(
  (
    [
      ['往前辦事。辦到一半不做了，用「收回」或「不辦了」，經過照實留著', ['arrange', 'agree', 'fillTerms', 'terms', 'sendSign', 'signed', 'scan', 'pullBack', 'drop', 'renew', 'renewTerms', 'renewSigned', 'handIn', 'handOut', 'noticeOut', 'close', 'register']],
      ['登錄、核對與換謄本：送出的只能收回', ['submit', 'unsubmit', 'reject', 'approve', 'mark', 'newCopy', 'dropCopy', 'copyFail', 'copyPass', 'court', 'courtOk', 'uncourt', 'saleShare', 'consent', 'consentOk', 'consentBack', 'unconsent']],
      ['送給承租人確認的：寄出去的東西收回以後，經過仍要留著', ['handSend', 'resend', 'opened', 'confirm', 'object', 'note', 'withdraw', 'gave']],
      ['改金額：記下正確的數字，原本那筆照帳的規則留著', ['fixRent', 'correct', 'fixSettle']],
      ['沒有撤銷按鈕的一般紀錄', ['setWording', 'attach', 'useCredit', 'remind', 'waive', 'offset', 'pursue', 'later', 'ask', 'settle', 'refundExcess', 'rescind', 'rescindRefund', 'vacated', 'accept']],
      ['過戶紀錄的補充：跟著「修正：還沒過戶」一起拿掉', ['handover', 'proof']],
      ['時間往後走：用最下面的「倒回快轉之前」', ['advance', 'goto']],
    ] as const
  ).flatMap(([why, types]) => types.map((t) => [t, why])),
);

/** 規則直接丟錯（不是擋下並寫原因）的做法。 */
const crashed = new Set<string>();
const run = (state: State, actions: Action[]) => {
  let s = state;
  for (const a of actions) {
    try {
      const r = act(s, a);
      if (r.blocked) return null;
      s = r.state;
    } catch (e) {
      crashed.add(`${a.type}：${(e as Error).message}`);
      return null;
    }
  }
  return s;
};
const must = (state: State, actions: Action[]) => {
  let s = state;
  for (const a of actions) {
    const r = act(s, a);
    if (r.blocked) throw new Error(`起點走不到：${a.type}：${r.blocked}`);
    s = r.state;
  }
  return s;
};

/* ---------- 起點 ---------- */
const SYSTEM_NAMES = ['所有權移轉登記紀錄', '通知承租人換出租人', '整棟買賣合約'];
const ownDocs = (s: State) => must(s, SYSTEM_NAMES.map((name) => ({ type: 'putDoc', on: 'asset', name, file: '我自己附的.pdf' })));
function bases(): [string, State][] {
  const list: [string, State][] = ASSET_STARTS.map((start) => [start, startStore(assetParams({ start })).state]);
  const of = (name: string) => list.find(([n]) => n === name)![1];
  const nextMonth = (s: State) => must(s, [{ type: 'goto', to: addMonths(s.today, 1), auto: true }]);
  const sell = (s: State) => must(s, [{ type: 'sell', date: s.today, price: 46800000 }]);
  const transfer = (s: State) => must(s, [{ type: 'transfer', date: s.today }]);
  const add = (name: string, s: State) => list.push([name, s]);
  add('many', seed('many' as never));
  add('managed 簽了買賣合約', sell(of('managed')));
  add('managed 過戶（押金還在業者）', transfer(sell(of('managed'))));
  add('renting 過戶', transfer(sell(of('renting'))));
  add('managed 過一個月', nextMonth(of('managed')));
  add('renting 過一個月', nextMonth(of('renting')));
  add('waiting 抵押塗銷', must(of('waiting'), [{ type: 'clearMortgage' }]));
  const paid = transfer(of('waiting'));
  add('過戶後押金交給買方', must(paid, [{ type: 'depositToBuyer', dep: R.deposits(paid)[0].id, date: paid.today, how: '匯款' }]));
  const renting = of('renting');
  const lease = renting.cases.find((c: any) => c.type === 'lease');
  const due = periodsOf(renting, lease).find((p: any) => p.due <= renting.today && p.left)!;
  const credit = must(renting, [{ type: 'rent', id: lease.id, period: due.key, amount: due.left + 1000, keep: true, date: renting.today }]);
  add('有多付的租金，過戶', transfer(sell(credit)));
  // 從畫面上記的才有「改回之前記的」；自己記的賣價和買賣上的可能是同一筆
  const start = startStore(assetParams({ start: 'managed' }));
  add('managed 自己記過賣價', record(start, [{ type: 'addEntry', date: start.state.today, item: '賣價', amount: 46800000, cat: '賣出', dir: 'in', units: start.state.units.map((u: any) => u.id) }], '記好了').store.state);
  // 一份超過五年又沒公證的新租約：還沒收押金，過戶後買方可以不承接
  const vacant = of('none').units.find((u: any) => R.useOf(of('none'), u.id).kind === 'empty');
  const unit = vacant?.id ?? 'u1';
  const many = seed('many' as never);
  const long = must(many, [
    { type: 'arrange', kind: 'lease', units: ['u1'], id: 'L1' },
    { type: 'terms', id: 'L1', who: '張先生', from: many.today, to: addDays(addMonths(many.today, 72), -1), rent: 20000, deposit: 40000, email: 'tenant@example.com', notarized: 'no' },
    { type: 'sendSign', id: 'L1' },
    { type: 'signed', id: 'L1' },
  ]);
  add(`新租約還沒收押金（${unit}）`, long);
  add('新租約，過戶', transfer(sell(long)));
  for (const name of ['managed', 'waiting', 'managed 簽了買賣合約']) add(`${name}＋自附同名文件`, ownDocs(of(name)));
  return list;
}

/* ---------- 每個起點可以試的做法。做不了的（被規則擋下）就跳過 ---------- */
function tries(s: State): Action[][] {
  const out: Action[][] = [];
  const one = (a: Action) => out.push([a]);
  const day = s.today;
  for (const u of s.units) {
    one({ type: 'use', unit: u.id, kind: 'self' });
    one({ type: 'use', unit: u.id, kind: 'empty' });
    one({ type: 'use', unit: u.id, kind: 'lend', who: '弟弟', to: addMonths(day, 6) });
    one({ type: 'existing', unit: u.id, who: '陳小姐', from: addMonths(day, -2), to: addMonths(day, 10), rent: 20000, deposit: 40000, written: 'yes', recordFrom: day, email: '' });
  }
  // 現金帳（#1834）：記收入、記支出帶單據、修正、拿掉
  const whole = s.units.map((u: any) => u.id);
  if (whole.length) {
    one({ type: 'addEntry', date: day, item: '保險理賠', amount: 5000, cat: '持有的收入', dir: 'in', units: whole });
    one({ type: 'addEntry', date: addDays(day, -3), item: '修馬桶', amount: 1800, cat: '持有的支出', dir: 'out', units: [whole[0]], file: '發票.jpg' });
  }
  const own = s.entries.find((e: any) => !entryLock(s, e));
  if (own) {
    one({ type: 'fixEntry', id: own.id, item: own.item, date: own.date, amount: 9999, cat: own.cat, dir: own.in ? 'in' : 'out', units: own.units });
    one({ type: 'voidEntry', id: own.id });
    one({ type: 'notSame', id: own.id });
    one({ type: 'putDoc', on: 'entry', onId: own.id, name: '補的單據', file: '補的單據.jpg' });
  }
  for (const batch of new Set((s.history ?? []).flatMap((x: any) => x.batch ?? []))) one({ type: 'takeBack', batch });
  for (const reg of s.regs) one({ type: 'unuse', id: reg.id });
  for (const c of s.cases) {
    if (c.type === 'lease') {
      for (const p of c.stage === 'signed' ? periodsOf(s, c).filter((x: any) => x.due <= day && x.left) : []) {
        const rent = { type: 'rent', id: c.id, period: p.key, date: day };
        one({ ...rent, amount: p.left });
        one({ ...rent, amount: 1000 });
        one({ ...rent, amount: p.left + 1000, keep: true });
      }
      one({ type: 'collect', id: c.id, date: day });
      one({ type: 'addDepositAtAgent', id: c.id });
      one({ type: 'leave', id: c.id, date: addDays(day, 30), by: 'both' });
      one({ type: 'refuse', id: c.id });
      if (creditOf(s, c)) one({ type: 'creditToBuyer', id: c.id, date: day });
    }
    if (c.type === 'mandate') {
      one({ type: 'endMandate', id: c.id, lastDay: addDays(day, 20) });
      one({ type: 'unendMandate', id: c.id });
      one({ type: 'deliver', id: c.id, date: day });
      one({ type: 'undeliver', id: c.id });
      one({ type: 'agentFee', id: c.id });
      for (const key of ['docs', 'keys', 'deposit', 'notice']) one({ type: 'back', id: c.id, key });
    }
  }
  const agentMandate = s.cases.find((c: any) => c.type === 'mandate');
  for (const d of s.cases.length ? R.deposits(s) : []) {
    one({ type: 'depositToBuyer', dep: d.id, date: day, how: '匯款' });
    one({ type: 'depositBack', dep: d.id });
    one({ type: 'unBuyer', dep: d.id });
    if (agentMandate) out.push([{ type: 'depositBack', dep: d.id }, { type: 'back', id: agentMandate.id, key: 'deposit' }]);
  }
  if (s.transfer) for (const x of splitsOf(s).filter((y: any) => y.left > 0)) one({ type: 'split', split: x.id, amount: x.left, date: day });
  one({ type: 'sell', date: day, price: 46800000 });
  one({ type: 'sell', date: day });
  one({ type: 'transfer', date: day, price: 47000000 });
  one({ type: 'transfer', date: day });
  for (const type of ['notify', 'clearMortgage', 'unnotify', 'unclear', 'unsell', 'untransfer']) one({ type });
  one({ type: 'putDoc', on: 'asset', name: '所有權移轉登記紀錄', file: '我自己附的.pdf' });
  return out;
}

const added = (before: any[], now: any[]) => now.filter((x) => !before.some((y) => y.id === x.id));
/** 做完之後，畫面上的「修正」送出什麼。 */
function revertOf(type: string, before: State, now: State, done: Action): Action {
  if (type === 'unuse') return { type, id: added(before.regs, now.regs).find((r) => r.units.includes(done.unit))!.id };
  if (type === 'dropDoc') return { type, id: added(before.docs, now.docs)[0].id };
  if (type === 'unexisting') return { type, id: added(before.cases, now.cases)[0].id };
  if (type === 'toAgent' || type === 'unBuyer') return { type, dep: done.dep };
  return { type, id: done.id, key: done.key };
}

/** 少了什麼、多了什麼。帳、文件、通知先列，經過的文字排最後。 */
const rank = (x: string) => (/^[+-=]\/(docs|entries)/.test(x) ? 0 : /\/log /.test(x) ? 2 : 1);
const show = (before: State, after: State) => delta(before, after, new Set(['history'])).sort((a, b) => rank(a) - rank(b)).slice(0, 4).map((x) => x.slice(0, 110)).join('；') || '只有紀錄的順序或歷程不同';
const tried = (done: Action[]) => done.map((a) => [a.type, a.dep ?? a.id ?? a.unit, a.keep ? '多付先存著' : '', a.key].filter(Boolean).join(' ')).join('＋');

describe('撤銷與修正', () => {
  const all = bases().flatMap(([name, before]) =>
    tries(before).flatMap((done) => {
      const after = run(before, done);
      return after ? [{ name, before, done, after }] : [];
    }),
  );

  it('逐欄比對和存成 JSON 再比，答案一樣', () => {
    const json = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const pairs: [unknown, unknown][] = [
      ...all.flatMap(({ before, after }) => [[before, after], [before, JSON.parse(JSON.stringify(before))], ...Object.keys(after).map((k) => [before[k], after[k]])] as [unknown, unknown][]),
      [{ a: 1, b: undefined }, { a: 1 }],
      [{ a: 1, b: 2 }, { b: 2, a: 1 }],
      [{ a: 1 }, { a: 1, b: null }],
      [[1, 2], [1]],
      [[], {}],
      [null, {}],
      ['1', 1],
    ];
    expect(pairs.filter(([a, b]) => same(a, b) !== json(a, b))).toEqual([]);
  }, 60_000);

  it('做不了的動作要擋下並寫原因，不能直接丟錯', () => {
    expect([...crashed]).toEqual([]);
  });

  it('每一種動作都分過類', () => {
    const forward = Object.values(REVERT_OF).flat();
    const listed = new Set([...UNDOABLE, ...Object.keys(REVERT_OF), ...forward, ...Object.keys(NONE)]);
    expect(actionTypes().filter((t) => !listed.has(t)), '新動作要分類：history.ts 的 UNDOABLE、REVERT_OF，或本檔的 NONE').toEqual([]);
    expect([...listed].filter((t) => !actionTypes().includes(t)), '分類裡有規則不認得的動作').toEqual([]);
    expect(Object.keys(NONE).filter((t) => UNDOABLE.has(t) || t in REVERT_OF || forward.includes(t)), '有撤銷或修正的動作不能同時列在 NONE').toEqual([]);
  });

  it('記錯了，改回來：和做之前完全一樣', () => {
    const bad: string[] = [];
    const ran = new Set<string>();
    for (const { name, before, done } of all) {
      if (!done.every((a) => UNDOABLE.has(a.type))) continue;
      done.forEach((a) => ran.add(a.type));
      const back = undoLast(before, done);
      if (!back) bad.push(`${name}｜${tried(done)}｜改不回來`);
      else if (JSON.stringify(back) !== JSON.stringify(before)) bad.push(`${name}｜${tried(done)}｜${show(before, back)}`);
    }
    expect([...UNDOABLE].filter((t) => !ran.has(t)), '這幾種沒有任何起點跑得到，請補做法').toEqual([]);
    expect(bad, `${bad.length} 個做法改回來之後和做之前不同`).toEqual([]);
  });

  it('各處的「修正」：和做之前完全一樣', () => {
    const bad: string[] = [];
    const ran = new Set<string>();
    for (const [type, forward] of Object.entries(REVERT_OF)) {
      for (const { name, before, done, after } of all) {
        if (done.length !== 1 || !forward.includes(done[0].type)) continue;
        // 「照原本的日子結束」回到沒有提早結束以前；起點本來就提早結束過的不算
        if (type === 'unendMandate' && before.cases.find((c: any) => c.id === done[0].id)?.lastDay) continue;
        ran.add(type);
        const r = act(after, revertOf(type, before, after, done[0]));
        if (r.blocked) bad.push(`${name}｜${type}（${tried(done)}）｜被擋：${r.blocked}`);
        else if (JSON.stringify(r.state) !== JSON.stringify(before)) bad.push(`${name}｜${type}（${tried(done)}）｜${show(before, r.state)}`);
      }
    }
    expect(Object.keys(REVERT_OF).filter((t) => !ran.has(t)), '這幾種修正沒有任何起點跑得到，請補做法').toEqual([]);
    expect(bad, `${bad.length} 個做法修正之後和做之前不同`).toEqual([]);
  });

  it('之後又做過別的：只撤那一筆、後面的一件不少，或擋下寫原因且什麼都不動', () => {
    const bad: string[] = [];
    let kept = 0;
    let blocked = 0;
    const skip = new Set(['history', 'seq', 'atSale', 'late', 'lateSettle', 'endedAfterSale', 'lastDayAtSale', 'log']);
    // 每個起點，每一種修正挑一筆 X，接著每一種動作挑一筆 Y
    const picked = new Set<string>();
    for (const [type, forward] of Object.entries(REVERT_OF)) {
      for (const { name, before, done, after } of all) {
        if (done.length !== 1 || !forward.includes(done[0].type) || picked.has(`${name}|${type}`)) continue;
        picked.add(`${name}|${type}`);
        const revert = revertOf(type, before, after, done[0]);
        const made = [...added(before.docs, after.docs), ...added(before.entries, after.entries), ...added(before.cases, after.cases), ...added(before.regs, after.regs)].map((x) => x.id);
        const next = new Set<string>();
        for (const y of tries(after)) {
          // Y 是「修正」的話不會多一步；和 X 同一種的話，修正拿掉的本來就是最後一次
          if (next.has(y[0].type) || y.some((a) => a.type in REVERT_OF || forward.includes(a.type))) continue;
          const later = run(after, y);
          if (!later) continue;
          next.add(y[0].type);
          const r = act(later, revert);
          const where = `${name}｜${tried(done)} 之後 ${tried(y)}｜${type}`;
          if (r.blocked) {
            blocked++;
            if (r.state !== later) bad.push(`${where}｜擋下了但狀態有動`);
            continue;
          }
          kept++;
          // Y 改到的東西都還在；X 產生的東西一件不剩
          const now = delta(before, r.state, skip);
          const lost = delta(after, later, skip).filter((line) => !made.some((id) => line.includes(`/${id}`)) && !now.includes(line));
          const left = made.filter((id) => [r.state.docs, r.state.entries, r.state.cases, r.state.regs].some((list: any[]) => list.some((x) => x.id === id)));
          // 「還沒過戶」會連過戶後的補記一起拿掉（畫面的確認有寫）
          if (lost.length && !(type === 'untransfer' && ['handover', 'proof', 'refuse'].includes(y[0].type))) bad.push(`${where}｜少了：${lost[0].slice(0, 120)}`);
          if (left.length) bad.push(`${where}｜沒拿掉：${left.join(' ')}`);
        }
      }
    }
    expect(bad, `${bad.length} 個做法`).toEqual([]);
    expect(kept).toBeGreaterThan(0);
    expect(blocked).toBeGreaterThan(0);
  });

  it('每一種做過的事，之後又做了別的，仍能從「改回之前記的」只還原那一件，或擋下寫原因', () => {
    const bad: string[] = [];
    let kept = 0;
    let blocked = 0;
    const skip = new Set(['history', 'seq', 'atSale', 'late', 'lateSettle', 'endedAfterSale', 'lastDayAtSale', 'log']);
    const store = startStore(assetParams({ start: 'managed' }));
    const picked = new Set<string>();
    for (const { name, before, done } of all) {
      const key = `${name}|${done.map((a) => a.type)}`;
      if (picked.has(key) || !done.every((a) => UNDOABLE.has(a.type))) continue;
      picked.add(key);
      const after = record({ ...store, state: before }, done, '做了這一件').store.state;
      const batch = after.history?.at(-1)?.batch;
      if (after.history?.at(-1)?.say !== '做了這一件') continue; // 本身就是撤回，不多一步
      const back = act(after, { type: 'takeBack', batch });
      if (back.blocked) bad.push(`${name}｜${tried(done)}｜剛做完就被擋：${back.blocked}`);
      else if (JSON.stringify(back.state) !== JSON.stringify(before)) bad.push(`${name}｜${tried(done)}｜${show(before, back.state)}`);
      const next = new Set<string>();
      for (const y of tries(after)) {
        if (next.has(y[0].type) || y.some((a) => a.type in REVERT_OF || a.type === 'takeBack')) continue;
        const later = run(after, y);
        if (!later) continue;
        next.add(y[0].type);
        const r = act(later, { type: 'takeBack', batch });
        const where = `${name}｜${tried(done)} 之後 ${tried(y)}`;
        if (r.blocked) {
          blocked++;
          if (r.state !== later) bad.push(`${where}｜擋下了但狀態有動`);
          continue;
        }
        kept++;
        const made = [...added(before.docs, after.docs), ...added(before.entries, after.entries), ...added(before.cases, after.cases), ...added(before.regs, after.regs)].map((x) => x.id);
        const now = delta(before, r.state, skip);
        const lost = delta(after, later, skip).filter((line) => !made.some((id) => line.includes(`/${id}`)) && !now.includes(line));
        if (lost.length && !(done[0].type === 'transfer' && ['handover', 'proof', 'refuse'].includes(y[0].type))) bad.push(`${where}｜少了：${lost[0].slice(0, 120)}`);
      }
    }
    expect(bad, `${bad.length} 個做法`).toEqual([]);
    expect(kept).toBeGreaterThan(100);
    expect(blocked).toBeGreaterThan(10);
  });

  it('撤不掉時說出要先撤哪一筆', () => {
    const managed = startStore(assetParams({ start: 'managed' })).state;
    const signed = must(managed, [{ type: 'sell', id: 'S9', date: managed.today, price: 46800000 }]);
    // 賣掉之後通知過承租人：要先撤通知
    const told = must(signed, [{ type: 'notify' }]);
    const r = act(told, { type: 'unsell' });
    expect(r.blocked).toMatch(/之後還記了「書面通知.+換出租人」.+請先撤掉那一筆/);
    expect(r.state).toBe(told);
    const undone = must(told, [{ type: 'unnotify' }, { type: 'unsell' }]);
    expect(undone).toStrictEqual(managed);
    // 自己附在買賣上的文件不會跟著不見：要先拿掉
    const attached = must(signed, [{ type: 'putDoc', on: 'case', onId: 'S9', name: '斡旋單', file: '斡旋單.pdf' }]);
    expect(act(attached, { type: 'unsell' }).blocked).toContain('放了文件「斡旋單」');
    // 之後做的事和這一筆無關：只撤這一筆
    const unrelated = must(signed, [{ type: 'clearMortgage' }, { type: 'unsell' }]);
    expect(unrelated.mortgageCleared).toBe(signed.today);
    expect(unrelated.cases.some((c: any) => c.type === 'sale')).toBe(false);
  });
});
