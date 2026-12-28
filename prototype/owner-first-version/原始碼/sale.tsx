// 帶著租約賣掉：賣之前先看得到會怎樣、過戶、交接，到賣完的樣子。
// 兩頁樣本第三棒：一欄。頁首一列 → 走到哪一步 → 待辦（下一件最大，寫辦好幾件、還有幾件）→ 要知道 → 頁籤（單位、押金、文件、登記、經過）。
// 規則沒有改，只換位置、字的大小與說法。
import { copyHeed } from './asset';
import { CalmPage, Knows, LeadBlock, Lines, RowActs, Sheet, SmallAct, Stages, TabHead, Timeline, flashOf, moment, type RowDo, type CalmTab, type Heed, type Lead, type Line, type Stage } from './calm';
import { None, Pairs, Tag, docAct, putDoc } from './content';
import { SharedSale } from './title';
import { askStatus, askTurn, gaveAct, slipsLeft, wordOf } from './confirm-acts';
import { depositBack, leaveUnit, lendOut, splitNote, unpaidNote } from './lease-acts';
import { mandateActs } from './mandate-acts';
import { infos } from './unit-acts';
import { Basis } from './law';
import { shareSaleActs, warnLines } from './title-acts';
import { diffOf } from './undo';
import { R, oldCopy, agentHolds, amount, backItems, book, buyerCredits, splitsOf, newLandlord, toNotify, saleShareOf, shared, seizedWhy, badDay, byCase, caseOf, cj, currentOf, oldOf, rentTodo, holderName, seizureOf, label, mandateStep, newId, saleOf, saleTodos, stepOf, transferBlock, unsigned, untransferBlock, waitOf, type Case, type Deposit, type State } from './store';
import { PATH, casePath, houseOf, mandatePath, rentPath, useUi, yuan, type Act, type Ui } from './ui';

interface Row {
  id: string;
  title: string;
  note: string;
  done: boolean;
  main: Act | null;
  undo: Act | null;
  /** 整筆拿掉，收在「其他」。 */
  drop?: Act;
  /** 放到頁首時的寫法：離開那一列，要自己說得清楚是哪一件。 */
  head?: string;
}
const mine = (text: string) => cj(text.replace(/陳先生/g, '你'));

/** 交接要辦的事，一件一列。過戶之後，押金的事都在押金表，這裡不重複。 */
export function saleRows(ui: Ui): Row[] {
  const { s, act } = ui;
  const sold = !!s.transfer;
  const sale = saleOf(s);
  const undo = (title: string, ok: string, text: string, action: object, notice: string): Act => ({ label: '更正', name: `更正：${title}`, ask: () => ({ title: `${ok}？`, text, ok, go: () => act([action], notice) }) });
  const rows: Row[] = saleTodos(s).filter((t) => !sold || !t.id.startsWith('back-')).filter((t) => t.id !== 'notify' || !!s.notified || newLandlord(s).length > 0).map((t) => {
    const [kind, ...rest] = t.id.split('-');
    const ref = rest.join('-');
    const row: Row = { id: t.id, title: t.text, note: t.note, done: t.done, main: null, undo: null };
    if (kind === 'vacate') {
      const i = infos(s).find((x) => x.id === ref)!;
      const who = i.kind === 'self' ? '你' : i.who;
      row.main = sold || i.kind === 'self' ? leaveUnit(ui, ref, { label: '記下搬走', name: cj(`記下搬走：${i.name}`), title: cj(`${i.name}已經搬空了？`), text: sold ? '搬空之後，可以交給買方。記下之後，就不能取消過戶紀錄。' : cj(`從那天起，${i.name}會寫成沒有人用。`) }) : lendOut(ui, ref, i.who);
      row.title = cj(`${i.name}${sold ? '搬空' : '交屋前搬空'}`);
      row.note = mine(`${who}${i.kind === 'self' ? '還住著' : '還在借用'}`);
    }
    if (kind === 'mandate') {
      const m = caseOf(s, ref)!;
      row.title = cj(`${label(s, m.units)}決定${m.who}管到哪一天`);
      row.note = t.done ? `管到 ${R.mandateEnd(m)}` : sold ? `房子已經換屋主，${m.who}不能再替這間房子辦事。你和${m.who}的委託契約還沒結束，請辦理終止` : `契約到 ${m.to}。過戶不會讓契約自動結束`;
      row.main = t.done ? null : { ...mandateActs(ui, m).end, label: '記下管到哪天' };
      if (t.done && !sold) row.drop = { ...mandateActs(ui, m).unend, label: `改回管到 ${m.to}` };
      row.undo = t.done && !sold ? { ...mandateActs(ui, m).end, label: '更正', name: `更正：${row.title}` } : t.done && R.mandateEnd(m) >= s.today ? { ...mandateActs(ui, m).end, label: '改日期', name: cj(`改日期：${label(s, m.units)}`) } : null;
    }
    if (kind === 'notify') {
      // 只有真的換成買方的才通知。買方後來才同意接手的，要再通知那一位
      const left = toNotify(s);
      const who = left.map((c) => c.who).join('、');
      row.done = !left.length;
      row.title = '書面通知承租人換出租人';
      row.note = row.done ? `${s.notified} 通知了` : `通知${who}${sold ? '。通知以前，承租人付給你的租金照樣算付過了' : ''}`;
      row.main = row.done ? null : { label: '記下已通知', ask: () => ({ title: `已經書面通知${who}了？`, text: `日期會記成今天，${s.today}。通知會放進文件。`, ok: '記下來', go: () => act([{ type: 'notify' }], '通知承租人的紀錄記好了。') }) };
      row.head = '記下已通知承租人';
      row.undo = s.notified ? undo(row.title, '改回還沒通知', `${s.notified} 的通知紀錄和那份文件會拿掉。`, { type: 'unnotify' }, '變回還沒通知承租人。') : null;
    }
    if (kind === 'mortgage') {
      row.title = '還清房貸，取消抵押';
      row.note = t.done ? `${s.mortgageCleared} 辦好了` : sold ? '已經過戶，房貸抵押還在。照和買方說好的還清，塗銷後上傳新謄本' : '過戶不會讓抵押消失，要和買方說好怎麼還清。清償塗銷後請上傳新謄本';
      row.main = t.done ? null : { label: '記下辦好了', ask: () => ({ title: '房貸抵押取消了？', text: `日期會記成今天，${s.today}。`, ok: '記下來', go: () => act([{ type: 'clearMortgage' }], '房貸抵押取消了。') }) };
      row.head = '記下抵押取消了';
      row.undo = t.done ? undo(row.title, '改回還沒還清', `${s.mortgageCleared} 的紀錄會拿掉，變回還有房貸抵押。`, { type: 'unclear' }, '變回還有房貸抵押。') : null;
    }
    if (kind === 'back') {
      row.main = depositBack(ui, R.deposits(s).find((d: Deposit) => d.id === ref));
      // 「也得由業者」讀起來像「必須」。這裡是兩條路都行
      row.note = row.note.replace('也得由業者', '也可以由業者');
    }
    return row;
  });
  // 業者代收、還沒交給你的錢，過戶之後仍是你的
  for (const m of s.cases.filter((x: Case) => x.type === 'mandate' && x.stage === 'signed' && agentHolds(s, x).net > 0)) rows.push({ id: `rent-${m.id}`, title: cj(`收回${m.who}代收的租金`), note: `還有 ${yuan(agentHolds(s, m).net)}沒交給你${agentHolds(s, m).fee ? '，已經減掉業者記的代管費' : ''}`, done: false, main: { ...mandateActs(ui, m).deliver, name: cj(`記下業者交來租金：${label(s, m.units)}`) }, undo: null });
  // 委託結束了，業者手上還沒交還的東西
  for (const m of s.cases.filter((x: Case) => x.type === 'mandate' && x.stage === 'signed' && mandateStep(s, x) === 'returning')) {
    const items = backItems(s, m).filter((i) => !i.done && ['docs', 'keys'].includes(i.key));
    if (items.length) rows.push({ id: `items-${m.id}`, title: cj(`收回${m.who}手上的${items.map((i) => i.title).join('、')}`), note: '委託已經結束', done: false, main: { label: '去收回', name: cj(`去收回：${label(s, m.units)}`), href: mandatePath(m.id) }, undo: null });
  }
  // 過戶以前到期、還沒收的租金是你的應收，過戶之後仍然列著、能記
  for (const c of s.cases.filter((x: Case) => rentTodo(s, x).length)) rows.push({ id: `due-${c.id}`, title: cj(sold ? `${label(s, c.units)}過戶以前的租金還沒收` : `${label(s, c.units)}還沒記的租金先記好`), note: `${c.who}，${rentTodo(s, c).map((p) => p.from.slice(0, 7)).join('、')}，${yuan(rentTodo(s, c).reduce((n, p) => n + p.left, 0))}${sold ? `。${unpaidNote(s, c, rentTodo(s, c))}` : '。過戶以前到期的由你收，過戶之後也還能記；過戶那一期要按天和買方分'}`, done: false, main: { label: '去記租金', name: cj(`去記租金：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  // 送出去、還在等承租人確認的：過戶照樣能記，之後仍由你辦完
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && !!waitOf(x, 'in', 'out', 'rescind', 'stay'))) {
    const x = waitOf(c)!;
    rows.push({ id: `ask-${c.id}`, title: cj(`${label(s, c.units)}${c.who}的${wordOf(x)}還沒確認`), note: `${askStatus(s, x).label}${sold ? '。過戶以前送出的，仍由你辦完' : '。過戶之後仍能繼續確認'}`, done: false, main: { label: askTurn(s, x) ? `去辦${wordOf(x)}` : '看進度', name: cj(`${askTurn(s, x) ? `去辦${wordOf(x)}` : '看進度'}：${label(s, c.units)}${wordOf(x)}`), href: rentPath(c.id) }, undo: null });
  }
  // 還沒簽完的契約，過戶以前沒簽好就停下來
  if (!sold) for (const c of unsigned(s).filter((x) => x.from)) rows.push({ id: `sign-${c.id}`, title: cj(`${label(s, c.units)}和${c.who}的${c.type === 'lease' ? '租約' : '委託契約'}還沒簽完`), note: seizedWhy(s) ? '房子有查封，這一份現在不能簽。查封塗銷或法院准許以前，先不要簽' : '過戶以前沒簽好，就由買方決定要不要重新簽', done: false, main: { label: '去看看', name: cj(`去看看：${label(s, c.units)}${c.who}`), href: casePath(c) }, undo: null });
  // 等過戶了還在找承租人：和交屋的約定可能衝突，提醒一聲
  if (sale && !sold) for (const c of unsigned(s).filter((x) => x.type === 'lease' && !x.from)) rows.push({ id: `find-${c.id}`, title: cj(`${label(s, c.units)}還在找承租人`), note: '答應交空屋的，先停下來', done: false, main: { label: '去看看', name: cj(`去看看：${label(s, c.units)}找承租人`), href: casePath(c) }, undo: null });
  // 沒有 Email 的承租人，要印出來交的
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && slipsLeft(x).length)) rows.push({ id: `slip-${c.id}`, title: cj(`${label(s, c.units)}${c.renewOf ? '續約' : ''}有 ${slipsLeft(c).length} 份文件要印出來交給${c.who}`), note: '沒有對方的 Email，寄不出去', done: false, main: gaveAct(ui, c), undo: null });
  // 月中過戶：已經收的那一期，照天數分給買方
  for (const x of splitsOf(s).filter((y) => y.left > 0)) rows.push({ id: `split-${x.id}`, title: cj(`${label(s, x.units)} ${x.label} 的租金按天分給買方`), note: splitNote(s, x), done: false, main: splitAct(ui, x), undo: null });
  // 多付、先存著的租金，跟著租約交給買方
  for (const { c, amount: n } of buyerCredits(s)) rows.push({ id: `credit-${c.id}`, title: cj(`${label(s, c.units)}多付的租金交給買方`), note: `${c.who}多付、先存著的 ${yuan(n)}。買方接手租約，這筆也要跟著過去`, done: false, main: { label: '記下交給買方', name: cj(`記下交給買方：${label(s, c.units)}多付的租金`), ask: () => ({ title: `多付的租金 ${yuan(n)}交給買方了？`, text: '以後由買方抵下一期，或退給承租人。', fields: [{ id: 'date', label: '哪一天交的', kind: 'date' }], init: { date: s.today }, ok: '記下來', go: (v) => act([{ type: 'creditToBuyer', id: c.id, date: v.date }], `多付的租金 ${yuan(n)}交給買方了。`) }) }, undo: null });
  // 買方不接手的，由你和承租人說好怎麼結束
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && x.refusedOn && !x.closedOn)) rows.push({ id: `refuse-${c.id}`, title: cj(`${label(s, c.units)}和${c.who}說好怎麼結束`), note: '買方不接手，租約還在你和承租人之間。押金和多收的租金由你退', done: false, main: { label: '去結清', name: cj(`去結清：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  // 已經搬走或解除、錢還沒退清的，仍由你和承租人結清
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && ['settle', 'refund'].includes(stepOf(s, x)))) rows.push({ id: c.id, title: cj(`${label(s, c.units)}和${c.who}結清`), note: stepOf(s, c) === 'settle' ? '承租人已經搬走，押金由你退' : '租約已經解除，錢由你退', done: false, main: { label: '去結清', name: cj(`去結清：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  return rows;
}
type Part_ = ReturnType<typeof splitsOf>[number];
const splitAct = (ui: Ui, x: Part_): Act => ({
  label: '記下分給買方',
  name: cj(`記下分給買方：${label(ui.s, x.units)} ${x.label}`),
  ask: () => ({
    title: cj(`${label(ui.s, x.units)} ${x.label} 的租金，分多少給買方？`),
    text: `${splitNote(ui.s, x)}。`,
    fields: [
      { id: 'amount', label: '分給買方多少（元）', kind: 'money', half: true },
      { id: 'date', label: '哪一天交的', kind: 'date', half: true },
      { id: 'why', label: '為什麼和照天數算的不同', kind: 'text', placeholder: '例如：買賣契約寫另外算', show: (v) => amount(v.amount) !== x.left },
    ],
    init: { amount: String(x.left), date: ui.s.today },
    check: (v): Record<string, string> => ({ amount: amount(v.amount) > x.paid - x.given ? `這一期只收了 ${yuan(x.paid)}。` : '', date: v.date > ui.s.today ? `今天是 ${ui.s.today}，還沒到這一天。` : '' }),
    law: ['transfer'],
    ok: '記下來',
    go: (v) => ui.act([{ type: 'split', split: x.id, amount: amount(v.amount), date: v.date, why: v.why }], cj(`${label(ui.s, x.units)} ${x.label} 的租金，分給買方 ${yuan(amount(v.amount))}。`)),
  }),
});
type Moving = Deposit & { ids: string[] };
const PAY = ['匯款', '現金', '從買賣價金裡扣掉', '三方同意，由買方承接'].map((x) => ({ value: x, label: x }));
const toBuyer = (ui: Ui, d: Moving): Act => ({
  label: '記下交給買方',
  name: cj(`記下交給買方：${label(ui.s, d.units)}押金`),
  ask: () => ({ title: `押金 ${yuan(d.amount)}交給買方了？`, text: cj(`${label(ui.s, d.units)}${caseOf(ui.s, d.caseId)!.who}的押金${d.at === 'agent' ? `，由${holderName(ui.s, d)}直接交給買方` : ''}。真的交了再記。以後由買方退給承租人。`), fields: [{ id: 'how', label: '怎麼交的', kind: 'select', half: true, options: PAY }, { id: 'date', label: '哪一天交的', kind: 'date', half: true }], init: { how: PAY[0].value, date: ui.s.today }, check: (v) => ({ date: badDay.toBuyer(ui.s, v.date) }), law: ['toBuyer'], ok: '記下來', go: (v) => ui.act(d.ids.map((dep) => ({ type: 'depositToBuyer', dep, date: v.date, how: v.how })), cj(`${label(ui.s, d.units)}押金 ${yuan(d.amount)}交給買方了。`)) }),
});
/** 同一位承租人的上一份和續約，買方一次決定。 */
const accept = (ui: Ui, group: Case[]): Act => {
  const c = group[0];
  const where = label(ui.s, c.units);
  return {
    label: '記下買方同意接手',
    name: cj(`記下買方同意接手：${where}`),
    ask: () => ({ title: cj(`買方同意接手${where}${c.who}的${group.every((x) => x.renewOf) ? '續約' : '租約'}？`), text: '以後買方是出租人。記下之後，就不能再取消過戶。', ok: '記下來', go: () => ui.act(group.map((x) => ({ type: 'accept', id: x.id })), cj(`買方同意接手${where}${c.who}的租約。`)) }),
  };
};
/** 買方得不接的那幾種：記下來之後，由你和承租人說好怎麼結束。 */
const refuse = (ui: Ui, group: Case[]): Act => {
  const c = group[0];
  const where = label(ui.s, c.units);
  return {
    label: '記下買方不接手',
    name: cj(`記下買方不接手：${where}`),
    ask: () => ({ title: cj(`買方不接手${where}${c.who}的租約？`), text: `這份租約還在你和${c.who}之間，買方不用讓他住。要由你和${c.who}說好怎麼結束，把押金和多收的租金退清，也可能要賠償。`, law: ['follow'], ok: '記下來', go: () => ui.act(group.map((x) => ({ type: 'refuse', id: x.id })), cj(`記下買方不接手${where}${c.who}的租約。`)) }),
  };
};
/** 每一筆還在你或業者手上的押金，和已經交給買方的。承租人已經搬走、還沒退的也在內。 */
const saleDeposits = (ui: Ui): Moving[] => byCase(R.deposits(ui.s)).filter((d: Deposit) => ['agent', 'seller', 'buyer'].includes(d.at)).sort((a, b) => (a.units[0] < b.units[0] ? -1 : 1));
const toTenant = (s: State, d: Deposit) => !!caseOf(s, d.caseId)!.refusedOn || !!caseOf(s, d.caseId)!.pursue || ['settle', 'refund'].includes(stepOf(s, currentOf(s, caseOf(s, d.caseId)!)));
/** 還在等承租人確認入住、搬走或解除：先不交給買方，也不問買方。 */
const busy = (s: State, d: Deposit) => !!s.transfer && !!waitOf(currentOf(s, caseOf(s, d.caseId)!), 'in', 'out', 'rescind', 'stay');
const whereIs = (s: State, d: Deposit) => (d.at === 'buyer' ? '交給買方了' : `${holderName(s, d)}保管${toTenant(s, d) ? `，要退給${caseOf(s, d.caseId)!.who}` : busy(s, d) ? '，等承租人確認之後才知道交給誰' : d.undecided ? '，等買方決定要不要接手租約' : ''}`);
/** 還在手上的押金合計，依誰保管分開寫。 */
function heldText(s: State, list: Moving[]): string | undefined {
  const by = new Map<string, number>();
  for (const d of list.filter((x) => x.held)) by.set(holderName(s, d), (by.get(holderName(s, d)) ?? 0) + d.amount);
  if (!by.size) return undefined;
  const each = [...by].map(([who, n]) => `${who}保管 ${yuan(n)}`);
  return each.length > 1 ? `共 ${yuan([...by.values()].reduce((a, b) => a + b, 0))}：${each.join('、')}` : each[0];
}
/** 等買方決定的租約，一位承租人一組。 */
const waitBuyer = (s: State): Case[][] => {
  const list = s.transfer ? s.cases.filter((c: Case) => c.type === 'lease' && ['await', 'confirm'].includes(R.leaseOutcome(s, c).key) && !c.takenOver && !c.refusedOn && !c.pursue && !c.closedOn && !waitOf(c) && !c.rescindedOn) : [];
  const groups: Case[][] = [];
  for (const c of list) {
    const with_ = groups.find((g) => g.includes(oldOf(s, c)));
    if (with_) with_.push(c);
    else groups.push([c]);
  }
  return groups;
};
/** 每個單位的結果。同一位承租人的續約併進現在這一份，不另外列一列。 */
function outcomes(s: State, u: string) {
  // 簽了約還沒入住的，裡面本來就空著，不用再寫一列空屋
  const all: Case[] = R.unitOutcomes(s, u).filter((o: Case, _: number, of: Case[]) => !['empty', 'none'].includes(o.key) || of.length === 1);
  const nextOf = (o: Case) => all.find((x) => x.caseId && caseOf(s, x.caseId)!.renewOf === o.caseId);
  return all
    .filter((o) => !o.caseId || !all.some((x) => x.caseId && x.caseId === caseOf(s, o.caseId)!.renewOf))
    .map((o) => {
      if (o.caseId && caseOf(s, o.caseId)!.refusedOn && caseOf(s, o.caseId)!.closedOn) return { ...o, label: '買方不接手', tone: 'neutral', note: `你和${caseOf(s, o.caseId)!.who}結清了` };
      if (o.caseId && caseOf(s, o.caseId)!.refusedOn) return { ...o, label: '買方不接手', tone: 'warning', note: `租約還在你和${caseOf(s, o.caseId)!.who}之間，由你和他說好怎麼結束` };
      // 點交或解除還沒回覆：結果要等承租人，先寫清楚兩種可能
      const x = o.caseId && waitOf(caseOf(s, o.caseId)!, 'in', 'out', 'rescind');
      if (x) return { ...o, tone: 'warning', ...{ in: { label: '等承租人確認入住', note: '確認了就算已經入住，租約跟著房子走' }, out: { label: '等承租人確認搬走', note: '確認了，押金由你退給對方，租約不會跟著過去' }, rescind: { label: '等承租人同意解除', note: '同意了租約就解除，錢由你退。不同意的話，要買方同意接手' } }[x.kind as 'in' | 'out' | 'rescind'] };
      const n = o.caseId && nextOf(o);
      if (!n) return o;
      const c = caseOf(s, n.caseId)!;
      const note = `${o.note.replace(/。$/, '')}。續約從 ${c.from} 開始，${c.takenOver ? '買方已同意接手' : s.transfer ? '要買方同意接手' : '過戶後要買方同意接手'}`;
      return { ...o, note, ...(s.transfer && !c.takenOver && o.key === 'follow' ? { label: '續約等買方同意', tone: 'warning' } : {}) };
    });
}
/** 過戶之後還有幾件沒交接好。每一頁都問這裡：要辦的事、還沒交出去的押金、沒有押金但等買方決定的租約，一件只算一次。 */
export function saleLeft(ui: Ui) {
  const { s } = ui;
  const todo = saleRows(ui).filter((r) => !r.done).length;
  const held = saleDeposits(ui).filter((d) => d.held && !toTenant(s, d) && !busy(s, d));
  const wait = waitBuyer(s).filter((g) => !held.some((d) => d.undecided && g.some((c) => c.id === d.caseId)));
  /** 還不知道要交給買方還是退回的押金，和那份租約是同一件事：都在等買方決定。 */
  const open = held.filter((d) => d.undecided).length;
  return { todo, held: held.length - open, wait: wait.length + open, all: todo + held.length + wait.length };
}
const saleParts = (ui: Ui): string[] => {
  const n = saleLeft(ui);
  return [n.todo && `要辦的事 ${n.todo} 件`, n.held && `押金 ${n.held} 筆`, n.wait && `等買方決定要不要接手 ${n.wait} 件`].filter((x): x is string => !!x);
};
export function saleLeftText(ui: Ui): string {
  return `還有 ${saleLeft(ui).all} 件要交接：${saleParts(ui).join('、')}。`;
}

export function SalePage() {
  const ui = useUi();
  const { s, act } = ui;
  const sale = saleOf(s);
  const sold = !!s.transfer;
  const rows = saleRows(ui);
  const deps = saleDeposits(ui);
  const left = rows.filter((r) => !r.done);
  const wait = waitBuyer(s);
  const all = sold ? saleLeft(ui).all : left.length;
  /** 頁首那一顆只是捷徑，那一列自己的按鈕照樣留著。買方接不接手是兩個答案，不放頁首，系統不替他選。 */
  const next = left.find((r) => r.main);
  /** 過戶之後，這筆押金下一步要按的。 */
  const depAct = (d: Moving): Act | null => (!sold || !d.held || busy(s, d) ? null : d.at === 'agent' ? depositBack(ui, d) : !toTenant(s, d) && d.owedToBuyer && !d.why ? toBuyer(ui, d) : null);
  const direct = (d: Moving): Act | null => (sold && d.at === 'agent' && d.held && !busy(s, d) && !toTenant(s, d) && d.owedToBuyer ? { ...toBuyer(ui, d), label: '業者直接交給買方', name: cj(`業者直接交給買方：${label(s, d.units)}押金`) } : null);
  /** 只有查封會擋。其他沒辦完的列出來，過戶照樣能記。 */
  const block = sale && !sold ? transferBlock(s) : '';
  let second: Act[] = [];
  let main: Act | null = null;
  // 說明裡的詞，就是下面表格真的標出來的那幾個
  const ask = [...new Set(s.units.flatMap((u: Case) => outcomes(s, u.id).filter((o: Case) => ['await', 'confirm'].includes(o.key) || /買方/.test(o.label)).map((o: Case) => o.label as string)))];
  /** 共有人同意不夠、還沒通知，簽約前再說一次。只提醒，不擋。 */
  const share = shared(s) ? saleShareOf(s) : null;
  const shareWarn = share ? [!share.met && cj(`共有人同意還不夠：${share.text}。賣掉整間，要人數和應有部分都過半，或應有部分超過 3 分之 2。`), !share.notice && share.yes.length < s.title.owners.length && '還沒記書面通知其他共有人。沒同意的共有人要事先通知，他們能用同樣的條件優先買。'].filter((x): x is string => !!x) : [];
  const warn = warnLines(s, 'sale');
  const priced = book(s).sale?.price;
  if (!sale) main = { label: '記下簽了買賣契約', ask: () => ({ title: '已經和買方簽了買賣契約？', text: '過戶以前，租約、收租和委託都照舊。', lines: [...shareWarn, ...warn], law: [...(seizureOf(s) ? (['seizedMove'] as const) : []), ...(shareWarn.length ? (['shareSale'] as const) : [])], fields: [{ id: 'date', label: '哪一天簽的', kind: 'date', half: true }, { id: 'price', label: '賣價（元）', kind: 'money', half: true, optional: true, placeholder: '例如：12000000', hint: '之後也能補。沒有賣價，就算不出賣掉的獲利。' }], init: { date: s.today }, check: (v) => ({ date: badDay.sell(s, v.date) }), ok: '記下來', go: (v) => act([{ type: 'sell', id: newId(s), date: v.date, price: amount(v.price) || undefined }], `記下 ${v.date} 簽了買賣契約。`) }) };
  else if (!sold) {
    const go: Act = { label: '記下過戶', off: block || undefined, ask: () => ({ title: '買方登記成新的所有權人了？', text: '過戶登記那天起，房子就是對方的。交屋日只影響你們之間租金和費用怎麼分。這是你自己記的，平台沒有核對，不影響地政登記和承租人的權利。', lines: [...(deps.some((d) => !toTenant(s, d)) ? ['記完之後，要辦的事會多出交接的：押金交給買方；過戶那一期已經收的租金，按天分給買方。'] : []), ...(left.length ? ['過戶已經發生就可以記。下面這些事不會消失，記完請處理。', ...left.map((r) => `還沒辦：${r.title}`)] : [])], fields: [{ id: 'date', label: '登記完成日', kind: 'date', half: true }, { id: 'handover', label: '交屋日', kind: 'date', half: true, optional: true, hint: '和過戶同一天，或還沒交屋，就空著。' }, ...(priced ? [] : [{ id: 'price', label: '賣價（元）', kind: 'money' as const, optional: true, placeholder: '例如：12000000' }]), { id: 'proof', label: '證明', kind: 'file', optional: true, hint: '例如新的謄本或過戶完成的通知。' }], init: { date: s.today, price: sale.price ? R.money(sale.price) : '' }, check: (v) => ({ date: badDay.transfer(s, v.date), handover: badDay.handover(s, v.handover) }), law: ['transfer', 'follow'], ok: '記下過戶', go: (v) => act([{ type: 'transfer', date: v.date, handover: v.handover, price: amount(v.price) || undefined, proof: v.proof }], `所有權移轉登記 ${v.date} 完成，房子是買方的了。`) }) };
    // 被查封擋住時：頁首帶去看登記；「記下過戶」不能按，原因寫在「要留意」
    // 還有事沒辦：黑色按鈕在清單第一件，「記下過戶」是白的（已經過戶照樣能記）。都辦好了，「記下過戶」才是黑的
    if (block) {
      main = { label: '看登記', href: PATH.title };
      second = [go];
    } else if (next) second = [go];
    else main = go;
  }
  // 過戶之後，頁首不再放捷徑：下一件就是清單第一件，全頁最大的字與唯一的主要按鈕
  const more: Act[] = !sale
    ? []
    : !sold
      ? [{ label: '更正：沒有要賣了', ask: () => ({ title: '沒有要賣了？', text: '買賣契約會從文件拿掉。租約、收租和委託不受影響。', ok: '拿掉紀錄', go: () => act([{ type: 'unsell' }], '買賣契約的紀錄取消了，房子照舊。') }) }]
      : [];

  /* ---------- 待辦：一件一列。過戶之後押金和等買方決定的也列進來，件數就是上面寫的那個數字 ---------- */
  const lines: Line[] = rows.map((r) => ({ id: r.id, title: r.title, note: r.note, done: sale || r.done ? r.done : undefined, main: sale ? r.main : null, menu: [sale && r.undo], more: sale && r.drop ? [r.drop] : [], tuck: true }));
  if (sold) {
    // 押金排最前面：沒交給買方以前，承租人仍可向你要。你手上的先，業者手上的後
    const held = deps.filter((d) => d.held && !toTenant(s, d) && !busy(s, d)).sort((a, b) => Number(a.at === 'agent') - Number(b.at === 'agent'));
    lines.unshift(...held.filter((x) => !(x.undecided && wait.some((g) => g.some((c) => c.id === x.caseId)))).map((d) => ({ id: `dep-${d.id}`, title: cj(`${label(s, d.units)}押金 ${yuan(d.amount)}${d.undecided ? '' : '交給買方'}`), note: cj(`${caseOf(s, d.caseId)!.who}的押金，${whereIs(s, d)}`), done: false, main: depAct(d), menu: [direct(d)] })));
    for (const g of wait) lines.push({ id: `wait-${g[0].id}`, title: cj(`${label(s, g[0].units)}${g[0].who}的${g.every((x) => x.renewOf) ? '續約' : '租約'}，買方接不接手`), note: '兩個答案都能記，由買方決定', done: false, main: accept(ui, g), other: refuse(ui, g) });
  }
  const toHand = deps.filter((d) => d.held && !toTenant(s, d));
  const inCare = deps.filter((d) => d.held);
  const goBack = inCare.filter((d) => toTenant(s, d));
  const inHand = toHand.filter((d) => d.at === 'seller').reduce((n, d) => n + d.amount, 0);
  // 要知道：長期的事實，一般文字。擋住你的事（查封不能記過戶）不在這裡，寫在待辦最上面那一塊
  // 抵押：還沒辦的那一列待辦已經寫了，這裡不重複（簽約以前那一列只是預告，照樣寫在這裡）
  const mortgageRow = !!sale && rows.some((r) => r.id.startsWith('mortgage') && !r.done);
  const heeds: Heed[] = [
    ...warn.filter((x) => x !== oldCopy(s) && !((sold || mortgageRow) && x.startsWith('這間房子有抵押'))).map((x, i) => ({ id: `warn-${i}`, lead: x.startsWith('這間房子有抵押') ? '有房貸抵押' : x.startsWith('這間房子有查封') ? '有查封' : '要留意', text: x.replace(/^這間房子有(抵押|查封)。/, '') })),
    // 金額和主頁的「保管押金」是同一個數字：承租人搬走了、要退還沒退的也還在保管，不能少算，另外寫是哪一筆
    ...(!sold && inCare.length ? [{ id: 'deposit', lead: `保管押金 ${yuan(inCare.reduce((n, d) => n + d.amount, 0))}`, text: goBack.length ? '搬走的要退給承租人，其他的過戶之後要交給買方。' : '租約還在的，過戶之後要交給買方。', more: [cj(`替承租人保管的押金，${heldText(s, inCare)}。`), ...goBack.map((d) => cj(`其中 ${label(s, d.units)}的 ${yuan(d.amount)}要退給${caseOf(s, d.caseId)!.who}。`))] }] : []),
    ...(sold && inHand ? [{ id: 'deposit', lead: `押金 ${yuan(inHand)}還在你手上`, text: '沒交給買方前，承租人仍可向你要。' }] : []),
    ...(sold ? [] : copyHeed(s)),
  ];
  const doneCount = lines.filter((x) => x.done).length;
  const leftCount = sold ? all : left.length;
  /** 辦好幾件、還有幾件。data-slot 給走查讀：第一行是說法，第二行是件數。 */
  // 一件都沒有列的時候不寫「都辦好了」：下面那一句「沒有待辦。」就夠了，不會同時寫兩種說法
  const count = !lines.length ? undefined : !sale ? `${rows.length} 件` : leftCount ? `還有 ${leftCount} 件${doneCount ? `，辦好 ${doneCount} 件` : ''}` : sold ? '都辦完了' : '都辦好了';
  const signedOn = sale?.signedOn ?? sale?.log?.[0]?.on;
  // 「已經過戶就能記」是規則，不是說明：還有事沒辦時，屋主不知道能不能先按「記下過戶」
  const context = cj(`${s.asset.name}${sold ? `。${s.transfer.date} 過戶給買方了` : sale && !block && next ? '。已經過戶就能記，沒辦完的之後接著辦' : ''}`);
  const stages: Stage[] = [
    { label: '簽買賣契約', note: sale ? signedOn : undefined, state: sale ? 'done' : 'now' },
    { label: sold ? '已過戶' : '等過戶', note: sold ? s.transfer.date : undefined, state: sold ? 'done' : sale ? 'now' : 'next' },
    { label: '交接給買方', note: sold && !all ? '都辦完了' : undefined, state: sold ? (all ? 'now' : 'done') : 'next' },
  ];
  /**
   * 清單上沒有可以按的事時，最上面那一塊寫現在該做什麼：還沒簽約、被查封擋住、過戶以前的事都辦好了、交接都辦完了。
   * 清單上有事可以按時不寫這一塊：下一件就是清單第一件。
   */
  const lead: Lead | null = !sale
    ? { title: '簽了買賣契約，再回來記下', note: '先看賣掉會怎樣。過戶以前，租約、收租和委託都照舊。', main }
    : block
      ? { title: '現在不能記過戶', note: cj(block), main, second }
      : !sold && !next
        ? { title: '過戶以前的事都辦好了', note: '買方登記成新的所有權人之後，回來記下。', main }
        : sold && !all
          ? { title: '交接都辦完了', note: '以前的租約、帳和文件都留著。' }
          : null;

  /* ---------- 分頁 ---------- */
  /** 單位那一列能做的事：看租約；等買方決定的，兩個答案也放進來。 */
  const unitActsOf = (u: Case, o: Case): RowDo | null => {
    const c = o.caseId && caseOf(s, o.caseId);
    const group = c && wait.find((g) => g.some((x) => x === c || x.renewOf === c.id));
    return c ? { main: { label: '看租約', name: cj(`看租約：${u.name}${c.who}`), href: casePath(c) }, rest: [group && accept(ui, group), group && refuse(ui, group)] } : null;
  };
  const late = sold ? unsigned(s).filter((c) => c.from) : [];
  const docs = sale ? s.docs.filter((d: Case) => d.onId === sale.id) : [];
  const depNote = [heldText(s, deps), !sold && deps.some((d) => !toTenant(s, d)) && '租約還在的，過戶之後由你交給買方'].filter(Boolean).join('。') || undefined;
  const tabs: CalmTab[] = [
    {
      key: 'units',
      label: '單位',
      count: s.units.length,
      content: (
        <>
          <TabHead title={sold ? '每個單位後來怎樣' : '賣掉之後，每個單位會怎樣'} note={!sale ? `已經住進去的租約會跟著房子走，買方變成新的出租人。${ask.length ? `標${ask.map((x) => `「${x}」`).join('、')}的，要先和買方說好。` : ''}` : undefined} />
          <Sheet
            name="units"
            narrow
            head={['單位', '結果', '說明', '能做的事']}
            acts={s.units.flatMap((u: Case) => outcomes(s, u.id).map((o: Case) => unitActsOf(u, o)))}
            rows={s.units.flatMap((u: Case) =>
              outcomes(s, u.id).map((o: Case, i: number) => {
                const c = o.caseId && caseOf(s, o.caseId);
                const what = unitActsOf(u, o);
                return { id: `${u.id}-${i}`, cells: [<RowText key="n" text={u.name} />, <Tag key="t" status={{ label: o.label, tone: o.tone }} />, mine(o.note), what ? <RowActs key="a" name={cj(`${u.name}${c.who}`)} {...what} /> : null] };
              }),
            )}
          />
          {late.length > 0 && (
            <>
              <TabHead title="過戶時還沒簽完的契約" note="不會跟著過去，要不要簽由買方決定" />
              <Sheet name="late" head={['單位', '對方', '能做的事']} rows={late.map((c) => ({ id: c.id, cells: [<RowText key="u" text={label(s, c.units)} />, c.who, <RowActs key="a" name={cj(`${label(s, c.units)}${c.who}`)} main={{ label: '看內容', name: cj(`看內容：${label(s, c.units)}${c.who}`), href: casePath(c) }} />] }))} />
            </>
          )}
          <Basis of={['follow']} />
        </>
      ),
    },
    {
      key: 'deposits',
      label: '押金',
      count: deps.length,
      content: (
        <>
          <TabHead title={sold ? '押金' : '押金怎麼交'} note={depNote} />
          {deps.length ? (
            <Sheet
              name="deposits"
              acts={deps.map((d) => (d.at === 'buyer' ? { main: { label: '更正' } } : { main: depAct(d), rest: [direct(d)] }))}
              head={['單位', '承租人', '現在在哪', '金額', ...(deps.some((d) => d.at === 'buyer' || depAct(d)) ? ['能做的事'] : [])]}
              rows={deps.map((d) => ({
                id: d.id,
                cells: [
                  <RowText key="u" text={label(s, d.units)} />,
                  caseOf(s, d.caseId)!.who,
                  whereIs(s, d),
                  yuan(d.amount),
                  !deps.some((x) => x.at === 'buyer' || depAct(x)) ? null : d.at === 'buyer' ? <RowActs key="a" name={cj(`${label(s, d.units)}押金`)} main={{ label: '更正', name: cj(`更正：${label(s, d.units)}押金`), ask: () => ({ title: '還沒交給買方？', text: `押金 ${yuan(d.amount)}會變回在你手上。`, ok: '拿掉紀錄', go: () => act(d.ids.map((dep) => ({ type: 'unBuyer', dep })), '押金變回在你手上。') }) }} /> : <RowActs key="a" name={cj(`${label(s, d.units)}押金`)} main={depAct(d)} rest={[direct(d)]} />,
                ],
              }))}
            />
          ) : (
            <None>現在沒有替承租人保管的押金。</None>
          )}
          <Basis of={deps.length ? ['toBuyer'] : []} />
        </>
      ),
    },
    ...(sale
      ? [
          {
            key: 'docs',
            label: '文件',
            count: docs.length,
            content: (
              <>
                <TabHead>{!sold && sale.stage === 'signed' && <SmallAct act={putDoc(ui, 'case', sale.id)} />}</TabHead>
                {docs.length ? <Sheet head={['文件', '日期', '能做的事']} rows={[...docs].reverse().map((d: Case) => ({ id: d.id, cells: [<RowText key="n" text={d.name} />, d.date ?? '', <RowActs key="a" name={d.name} main={docAct(ui, d)} />] }))} /> : <None>簽好之後，文件會放在這裡。</None>}
              </>
            ),
          },
        ]
      : []),
    ...(sold ? [{ key: 'moved', label: '過戶登記', content: <Moved ui={ui} fix /> }] : []),
    ...(!sold && shareSaleActs(ui) ? [{ key: 'share', label: '共有人', content: <SharedSale /> }] : []),
    // 經過只有幾筆，不佔一欄：收進頁籤
    ...(sale ? [{ key: 'past', label: '經過', count: (sale.log ?? []).length, content: <Timeline past={[...(sale.log ?? [])].map((x: { on: string; text: string }, i: number) => moment(String(i), x.on, x.text)).reverse()} empty="還沒有紀錄。" /> }] : []),
  ];
  const diff = diffOf(ui.store.last?.before, s, (x) => { const old = { ...ui, s: x }; return x.transfer ? saleLeft(old).all : saleOf(x) ? saleRows(old).filter((r) => !r.done).length : 0; });
  // 還沒簽約、剛簽約、剛過戶：清單整張換了，不拿兩張不同的清單比件數
  const same = !!ui.store.last && !!saleOf(ui.store.last.before) === !!sale && !!ui.store.last.before.transfer === sold;
  // 走到下一步時，說走到哪一步、接下來有幾件
  const moved = !same && !!sale && ui.store.last ? [sold ? `現在走到「交接給買方」，${all ? `還有 ${all} 件要交接` : '沒有要交接的'}` : `現在走到「等過戶」，${left.length ? `過戶以前有 ${left.length} 件要辦` : '過戶以前沒有要辦的'}`] : [];
  const changed = same ? diff.text : [...moved, ...diff.text.filter((x) => !x.startsWith('待辦'))];
  return (
    <CalmPage
      changed={changed}
      figure={sale?.price ? { label: '賣價', value: yuan(sale.price) } : null}
      title={`賣掉這${s.units.length > 1 ? '棟' : '間'}`}
      context={context}
      parent={houseOf(s)}
      second={lead ? [] : second}
      more={more}
      top={
        <>
          <Stages items={stages} />
          {lead && <LeadBlock lead={lead} />}
          <Lines menuFirst title={sale ? '待辦' : '簽約之後的待辦'} count={count} flash={flashOf(ui.store.last?.n, changed.some((x) => x.startsWith('待辦')))} primary={!!sale && !lead} plain={!!lead} label="下一件" fold={8} empty={sale ? '沒有待辦。' : '沒有要另外辦的事。'} lines={sale ? [...lines].sort((a, b) => Number(!!a.done) - Number(!!b.done)) : lines} />
          <Knows items={heeds} />
        </>
      }
      tabs={tabs}
    />
  );
}
/** 過戶之後：地政機關登記了什麼。fix：在賣掉那一頁，能更正。 */
export const Moved = ({ ui, fix }: { ui: Ui; fix?: boolean }) => {
  const { s, act } = ui;
  if (!s.transfer) return null;
  const { date, handover, proof } = s.transfer;
  const block = untransferBlock(s);
  const acts: Act[] = [
    {
      label: handover ? '修改交屋日' : '補上交屋日',
      ask: () => ({ title: '哪一天交屋？', text: '交屋日只影響你和買方之間，租金和費用怎麼分。', fields: [{ id: 'date', label: '交屋日', kind: 'date', optional: true, hint: '空著就照過戶那天算。' }], init: { date: handover ?? '' }, check: (v) => ({ date: badDay.handover(s, v.date) }), ok: '存好', go: (v) => act([{ type: 'handover', date: v.date }], v.date ? `交屋日記成 ${v.date}。` : '交屋日改成沒填。') }),
    },
    { label: proof ? '換一份證明' : '補上證明', ask: () => ({ title: '補上過戶的證明', text: '例如新的謄本或過戶完成的通知。平台不會核對。', fields: [{ id: 'file', label: '證明', kind: 'file' }], ok: '放好', go: (v) => act([{ type: 'proof', file: v.file }], '過戶的證明放好了。') }) },
    ...(fix ? [{ label: '更正：還沒過戶', off: block || undefined, ask: () => ({ title: '改回還沒過戶？', text: '房子會變回你的，可以繼續收租和安排。', ok: '改回還沒過戶', go: () => act([{ type: 'untransfer' }], '過戶紀錄取消了。') }) }] : []),
  ];
  return (
    <section data-part="所有權移轉登記" className="flex flex-col gap-3">
      <TabHead title="所有權移轉登記" note="你自己記的，平台沒有核對。不影響地政登記和承租人的權利">
        {fix && <SmallAct act={{ label: '看以前的登記', href: PATH.title }} />}
        <RowActs name="所有權移轉登記" more={acts} />
      </TabHead>
      <Pairs items={[['登記完成日', s.transfer.date], ['登記原因', '買賣'], ['現在的所有權人', '買方'], ['交屋日', handover || '沒填，照過戶那天算'], ['證明', proof || '沒附'], ['以前的登記', `${s.title.printedOn} 的謄本`]]} />
      <p>買方在平台登錄這間房子、通過核對以後，租約才會出現在買方那邊。</p>
      {/* 做不到的先說明，不讓人打開選單才知道 */}
      {fix && block && <p className="text-muted-foreground">現在不能取消過戶紀錄。{block}</p>}
      {handover > date && <p>{`${date} 到 ${handover} 還沒交屋，這段期間的租金和費用照買賣契約算；沒有約定時，交屋以前的算你的。`}</p>}
      <Basis of={['transfer']} />
    </section>
  );
};
const RowText = ({ text }: { text: string }) => <span className="font-semibold">{text}</span>;
