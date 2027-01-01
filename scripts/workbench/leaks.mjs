// 給主控看的漏接檢查：每一類各回傳一串，空的就是沒有漏。純函式，時間只用快照的時間。
import { FIX_DAYS, IDLE_HOURS, PROJECT } from './config.mjs';
import { buildFacts, decisionNeeds } from './facts.mjs';
import { badOf, week } from './history.mjs';
import { readPrd } from './prd.mjs';
import { STAGE } from './status.mjs';

const HOUR = 36e5;
const days = (from, to) => Math.floor((Date.parse(to) - Date.parse(from)) / (24 * HOUR));

export const LEAKS = {
  unmapped: '開著的票對不到任何功能，也沒標成工程內務',
  undoneWithoutTicket: '還沒做得到的事，沒有開著的票要補（包含做好了但沒有人要去示範站走的）',
  idle: `開工超過 ${IDLE_HOURS} 小時沒動靜的 PR 或分支`,
  unpicked: '前面的票都關了，但沒人接的票',
  emptyFeature: '沒有任何票，也沒有完成依據的功能',
  brokenEvidence: '寫了檢查，但結果裡找不到這個名字，或這次沒過',
  prdWithoutWork: 'PRD 有，但沒有功能或工作接的',
  workWithoutBasis: '有工作，但 PRD 找不到依據的',
  exampleWithoutCheck: '例子沒有寫任何檢查，而且那件事沒有開著的票要補',
  checkWithoutExample: '示範站有自動走，但沒有任何例子引用的項目（有驗，不知道在保證什麼）',
  regressedWithoutTicket: '做得到的事退回了，沒有對應的開著的票',
  staleManual: '手動走過的證據過期超過 7 天，沒有人重走',
  overdueBroken: `壞了超過 ${FIX_DAYS} 天還沒修好，也沒有說明`,
  quoteNotRegistered: '開著的票上有使用者的原話，已定事項對照表查不到',
  decisionWithoutNeed: '使用者定過的事，沒有對到任何一件使用者做得到的事',
  nextWithoutWorker: '排在最前面的那一段，有事情沒人接',
  pullWithoutNeed: '開著的 PR 對不到任何一件使用者做得到的事，也不是工程內務',
  cardWithoutProject: '追蹤卡沒有寫是哪個專案，看板先不收',
};

const BASIS = /依據的決定|## 出處|## 開票依據|## 來源|對回的結果|對回哪一句結果/;

const QUOTE = /使用者(?:原話|原文|[^「」\n]{0,24}?20\d\d-\d\d-\d\d[^「」\n]{0,16})[^「」\n]{0,12}「([^」\n]{8,})」/g;
const bare = (t) => t.replace(/[\s，。、；：！？「」『』（）()/,.!?;:~…]/g, '');

export function findLeaks(snapshot, prdDraft) {
  const { sources: s, takenAt } = snapshot;
  const f = buildFacts(snapshot);
  const out = Object.fromEntries(Object.keys(LEAKS).map((k) => [k, []]));
  const unread = Object.entries(s).filter(([, v]) => !v.ok).map(([k, v]) => `${k}：${v.error}`);
  const title = (n) => f.byNumber.get(n)?.title || '（讀不到）';
  const open = f.issues.filter((i) => i.state === 'open' && f.isWork(i));

  for (const i of open) if (!f.ownerOf(i)) out.unmapped.push({ ticket: i.number, title: i.title });

  const all = [...f.capabilities.values()];
  const recent = week(f.history, all);
  const lost = new Set(recent?.lost ?? []);
  for (const b of badOf(recent, all, f.history.today, FIX_DAYS, f.history.days)) if (b.late && !snapshot.note?.explained?.[b.id]) out.overdueBroken.push({ capability: b.id, text: f.capabilities.get(b.id).can, since: b.since, days: b.days });
  for (const id of snapshot.note?.next?.[0]?.items ?? []) {
    const c = f.capabilities.get(id);
    if (c && c.stage !== 'can' && !c.work && !c.tickets.some((n) => f.byNumber.get(n)?.assigned)) out.nextWithoutWorker.push({ capability: id, state: STAGE[c.stage], text: c.can });
  }
  const used = new Set(all.flatMap((c) => c.examples.flatMap((e) => e.evidence.map((v) => v.check))));
  for (const i of f.acceptance?.items ?? []) if (!used.has(i.name)) out.checkWithoutExample.push({ check: i.name, result: i.result });

  for (const p of f.strayPulls) out.pullWithoutNeed.push({ number: p.number, title: p.title, tickets: p.issues });
  for (const c of s.cards.ok ? s.cards.data.unmarked : []) out.cardWithoutProject.push(c);

  for (const x of f.features) {
    for (const c of x.capabilities) {
      const live = c.tickets.filter((n) => f.openTickets.has(n));
      if (c.stage !== 'can' && !live.length && !c.work && c.scope !== 'later') {
        out.undoneWithoutTicket.push({ capability: c.id, state: STAGE[c.stage], feature: x.name, text: c.can, closed: c.tickets.filter((n) => !f.openTickets.has(n)) });
      }
      for (const e of c.examples) {
        const bad = e.evidence.filter((v) => ['missing', 'fail'].includes(v.result)).map((v) => v.check);
        if (bad.length) out.brokenEvidence.push({ capability: c.id, example: e.id, text: e.text, evidence: bad });
        if (!e.evidence.length && !e.whole && !live.length) out.exampleWithoutCheck.push({ capability: c.id, example: e.id, text: e.text });
        const old = e.evidence.filter((v) => v.result === 'stale' && days(v.at, takenAt) > 7).map((v) => v.check);
        if (old.length) out.staleManual.push({ capability: c.id, example: e.id, text: e.text, evidence: old });
      }
      if (lost.has(c.id) && !live.length && !c.bugs.length) out.regressedWithoutTicket.push({ capability: c.id, state: STAGE[c.stage], text: c.can });
    }
    const hasTicket = open.some((i) => f.ownerOf(i) === x.id);
    if (!hasTicket && !x.capabilities.some((c) => c.examples.some((e) => e.evidence.length))) out.emptyFeature.push({ feature: x.id, name: x.name, phase: x.phase });
  }

  const idle = (at) => Date.parse(takenAt) - Date.parse(at) > IDLE_HOURS * HOUR;
  for (const p of f.openPulls) if (idle(p.updatedAt)) out.idle.push({ kind: 'PR', number: p.number, title: p.title, last: p.updatedAt, days: days(p.updatedAt, takenAt) });
  for (const b of s.branches.ok ? s.branches.data : []) {
    // 開著的 PR 已經列在上面；PR 關掉的分支是決定不做的。main 不是工作分支。
    if (!b.pull && b.name !== 'main' && idle(b.at)) out.idle.push({ kind: '分支', name: b.name, last: b.at, days: days(b.at, takenAt) });
  }

  for (const i of open) {
    if (i.unblockedAt && !i.blockedBy.length && !f.doing.has(i.number) && !i.assigned) {
      out.unpicked.push({ ticket: i.number, title: i.title, since: i.unblockedAt, days: days(i.unblockedAt, takenAt), labels: i.labels });
    }
  }
  out.unpicked.sort((a, b) => a.since.localeCompare(b.since));

  if (s.plan.ok) {
    const prd = readPrd(s.plan.data.product, prdDraft);
    const served = new Set([...f.features.flatMap((x) => x.goal_ids || []), ...(f.list.engineering.goal_ids || [])]);
    for (const g of prd.goals) if (!served.has(g.id)) out.prdWithoutWork.push({ kind: '產品目標', id: g.id, text: g.quote });
    if (!prd.goals.length) out.prdWithoutWork.push({ kind: '產品目標', text: 'PRODUCT.md 的目標表讀不出任何一列，格式可能改過' });
  }
  for (const r of s.register.ok ? s.register.data.register.items || [] : []) {
    if (!['已定還沒做', '做了一部分', '沒驗到'].includes(r.status)) continue;
    const owners = (r.gaps || []).map((g) => f.byNumber.get(g.ticket)).filter((i) => i?.state === 'open').map((i) => f.ownerOf(i));
    if (!owners.length) out.prdWithoutWork.push({ kind: '已定的事', id: r.id, text: r.content, why: '沒有開著的票' });
    else if (!owners.some(Boolean)) out.prdWithoutWork.push({ kind: '已定的事', id: r.id, text: r.content, why: '票沒有對到任何功能' });
  }

  // 使用者的原話：票上引了、對照表沒有的。同一句只報一次。
  if (s.register.ok) {
    const items = s.register.data.register.items || [];
    const known = items.flatMap((r) => (r.quotes || []).map((q) => bare(q.text)));
    const told = new Set();
    for (const i of f.issues.filter((x) => x.state === 'open')) for (const [, quote] of i.body.matchAll(QUOTE)) {
      const key = bare(quote);
      if (key.length < 8 || told.has(key) || known.some((k) => k.includes(key) || key.includes(k))) continue;
      told.add(key);
      out.quoteNotRegistered.push({ ticket: i.number, quote });
    }
    const needs = decisionNeeds(f);
    if (needs.size) for (const r of items) if (!['照舊', '作廢'].includes(r.status) && r.kind !== '主控解讀' && !needs.has(r.id)) out.decisionWithoutNeed.push({ id: r.id, text: r.content });
  }

  // 依據：某件使用者做得到的事寫到它、已定事項對照表寫到它，或它自己、它的上層寫了依據哪個決定。
  const cited = new Set([
    ...all.flatMap((c) => [...c.tickets, ...c.bugs.map((b) => b.ticket)]),
    ...(s.register.ok ? (s.register.data.register.items || []).flatMap((r) => (r.gaps || []).map((g) => g.ticket)) : []),
  ]);
  for (const i of open) {
    const owner = f.ownerOf(i);
    if (!owner || owner === 'engineering') continue;
    let at = i;
    let ok = false;
    for (let hop = 0; at && hop < 6 && !ok; hop += 1) { ok = cited.has(at.number) || BASIS.test(at.body); at = f.byNumber.get(at.parent); }
    if (!ok) out.workWithoutBasis.push({ ticket: i.number, title: i.title, feature: owner });
  }
  return { takenAt, unread, counts: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.length])), leaks: out, title, capabilities: all.map(({ id, can, scope, state, stage, examples, bugs, tickets }) => ({ id, can, scope, state, stage, bugs: bugs.map((b) => b.ticket), tickets, examples: examples })) };
}

export function leaksMarkdown(r) {
  const when = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' }).format(new Date(r.takenAt));
  const line = {
    unmapped: (x) => `#${x.ticket} ${x.title}`,
    undoneWithoutTicket: (x) => `${x.capability}（${x.state}）${x.text}（${x.feature}）${x.closed.length ? `，票都關了：${x.closed.map((n) => `#${n}`).join('、')}` : ''}`,
    idle: (x) => (x.kind === 'PR' ? `PR ${x.number} ${x.title}：${x.days} 天沒動` : `分支 ${x.name}：${x.days} 天沒動，沒有 PR`),
    unpicked: (x) => `#${x.ticket} ${x.title}：${x.days} 天前就能做了${x.labels.length ? `（${x.labels.join('、')}）` : '（沒有標籤）'}`,
    emptyFeature: (x) => `${x.feature} ${x.name}（${x.phase}）`,
    brokenEvidence: (x) => `${x.capability}/${x.example} ${x.text}：${x.evidence.join('；')}`,
    prdWithoutWork: (x) => `${x.kind}${x.id ? ` ${x.id}` : ''} ${x.text}${x.why ? `：${x.why}` : ''}`,
    workWithoutBasis: (x) => `#${x.ticket} ${x.title}（${x.feature}）`,
    exampleWithoutCheck: (x) => `${x.capability}/${x.example} ${x.text}`,
    checkWithoutExample: (x) => `${x.check}（${x.result}）`,
    regressedWithoutTicket: (x) => `${x.capability} ${x.text}（現在是${x.state}）`,
    overdueBroken: (x) => `${x.capability} ${x.text}：${x.since} 起，第 ${x.days} 天`,
    quoteNotRegistered: (x) => `#${x.ticket}「${x.quote}」`,
    decisionWithoutNeed: (x) => `${x.id} ${x.text}`,
    nextWithoutWorker: (x) => `${x.capability} ${x.text}（${x.state}）`,
    pullWithoutNeed: (x) => `PR ${x.number} ${x.title}${x.tickets.length ? '' : '（標題也沒有寫票號）'}`,
    cardWithoutProject: (x) => `${x.bot} 的第 ${x.number} 張（${x.status}）。在標題或說明寫「${PROJECT}」就會收`,
    staleManual: (x) => `${x.capability}/${x.example} ${x.text}：${x.evidence.join('；')}`,
  };
  const parts = Object.entries(LEAKS).map(([k, name]) => `## ${name}（${r.leaks[k].length}）\n\n${r.leaks[k].map((x) => `- ${line[k](x)}`).join('\n') || '沒有。'}`);
  return `# 漏接檢查\n\n資料時間：${when}（台北）\n\n${r.unread.length ? `**沒讀到的來源，下面可能不完整：** ${r.unread.join('；')}\n\n` : ''}${parts.join('\n\n')}\n`;
}
