import { askStatus, askTurn, gaveAct, slipsLeft, wordOf } from './confirm-acts';
import { depositBack, leaveUnit, lendOut, splitNote, unpaidNote } from './lease-acts';
import { mandateActs } from './mandate-acts';
import { R, agentHolds, amount, backItems, badDay, buyerCredits, byCase, caseOf, cj, currentOf, holderName, label, mandateStep, newLandlord, oldOf, rentTodo, saleOf, saleTodos, seizedWhy, splitsOf, stepOf, toNotify, unsigned, waitOf, type Case, type Deposit, type State } from './store';
import { casePath, mandatePath, rentPath, yuan, type Act, type Ui } from './ui';
import { infos } from './unit-acts';

// 賣掉這棟：交接要辦的事、押金交給誰、買方承不承接。規則照樣本，沒有改；這裡沒有畫面。

export interface SaleRow {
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
export const mine = (text: string) => cj(text.replace(/陳先生/g, '你'));

/** 交接要辦的事，一件一列。過戶之後，押金的事都在押金表，這裡不重複。 */
export function saleRows(ui: Ui): SaleRow[] {
  const { s, act } = ui;
  const sold = !!s.transfer;
  const sale = saleOf(s);
  const undo = (title: string, ok: string, text: string, action: object, notice: string): Act => ({ label: '修正', name: `修正：${title}`, ask: () => ({ title: `${ok}？`, text, ok, go: () => act([action], notice) }) });
  const rows: SaleRow[] = saleTodos(s).filter((t) => !sold || !t.id.startsWith('back-')).filter((t) => t.id !== 'notify' || !!s.notified || newLandlord(s).length > 0).map((t) => {
    const [kind, ...rest] = t.id.split('-');
    const ref = rest.join('-');
    const row: SaleRow = { id: t.id, title: t.text, note: t.note, done: t.done, main: null, undo: null };
    if (kind === 'vacate') {
      const i = infos(s).find((x) => x.id === ref)!;
      const who = i.kind === 'self' ? '你' : i.who;
      row.main = sold || i.kind === 'self' ? leaveUnit(ui, ref, { label: '記下搬走', name: cj(`記下搬走：${i.name}`), title: cj(`${i.name}已經搬空了？`), text: sold ? '搬空之後，可以交給買方。記下之後，就不能拿掉過戶紀錄。' : cj(`從那天起，${i.name}會寫成沒有人用。`) }) : lendOut(ui, ref, i.who);
      row.title = cj(`${i.name}${sold ? '搬空' : '交屋前搬空'}`);
      row.note = mine(`${who}${i.kind === 'self' ? '還住著' : '還在借用'}`);
    }
    if (kind === 'mandate') {
      const m = caseOf(s, ref)!;
      row.title = cj(`${label(s, m.units)}決定${m.who}管到哪一天`);
      row.note = t.done ? `管到 ${R.mandateEnd(m)}` : sold ? `房子已經換屋主，${m.who}不能再替這間房子辦事。你和${m.who}的委託管理合約還沒結束，請辦理終止` : `合約到 ${m.to}。過戶不會讓合約自動結束`;
      row.main = t.done ? null : { ...mandateActs(ui, m).end, label: '記下管到哪天' };
      if (t.done && !sold) row.drop = { ...mandateActs(ui, m).unend, label: `改回管到 ${m.to}` };
      row.undo = t.done && !sold ? { ...mandateActs(ui, m).end, label: '修正', name: `修正：${row.title}` } : t.done && R.mandateEnd(m) >= s.today ? { ...mandateActs(ui, m).end, label: '改日期', name: cj(`改日期：${label(s, m.units)}`) } : null;
    }
    if (kind === 'notify') {
      // 只有真的換成買方的才通知。買方後來才同意承接的，要再通知那一位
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
      row.title = '還清房貸，塗銷抵押';
      row.note = t.done ? `${s.mortgageCleared} 辦好了` : sold ? '已經過戶，房貸抵押還在。照和買方說好的還清，塗銷後上傳新謄本' : '過戶不會讓抵押消失，要和買方說好怎麼還清。清償塗銷後請上傳新謄本';
      row.main = t.done ? null : { label: '記下辦好了', ask: () => ({ title: '房貸抵押塗銷了？', text: `日期會記成今天，${s.today}。`, ok: '記下來', go: () => act([{ type: 'clearMortgage' }], '房貸抵押塗銷了。') }) };
      row.head = '記下抵押塗銷了';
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
  for (const c of s.cases.filter((x: Case) => rentTodo(s, x).length)) rows.push({ id: `due-${c.id}`, title: cj(sold ? `${label(s, c.units)}過戶以前的租金還沒收` : `${label(s, c.units)}還沒記的租金先記好`), note: `${c.who}，${rentTodo(s, c).map((p) => p.from.slice(0, 7)).join('、')}，${yuan(rentTodo(s, c).reduce((n, p) => n + p.left, 0))}${sold ? `。${unpaidNote(s, c, rentTodo(s, c))}` : '。過戶以前到期的由你收，過戶之後也還能記。過戶那一期要按天和買方分'}`, done: false, main: { label: '去記租金', name: cj(`去記租金：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  // 送出去、還在等承租人確認的：過戶照樣能記，之後仍由你辦完
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && !!waitOf(x, 'in', 'out', 'rescind', 'stay'))) {
    const x = waitOf(c)!;
    rows.push({ id: `ask-${c.id}`, title: cj(`${label(s, c.units)}${c.who}的${wordOf(x)}還沒確認`), note: `${askStatus(s, x).label}${sold ? '。過戶以前送出的，仍由你辦完' : '。過戶之後仍能繼續確認'}`, done: false, main: { label: askTurn(s, x) ? `去辦${wordOf(x)}` : '看進度', name: cj(`${askTurn(s, x) ? `去辦${wordOf(x)}` : '看進度'}：${label(s, c.units)}${wordOf(x)}`), href: rentPath(c.id) }, undo: null });
  }
  // 還沒簽完的合約，過戶以前沒簽好就停下來
  if (!sold) for (const c of unsigned(s).filter((x) => x.from)) rows.push({ id: `sign-${c.id}`, title: cj(`${label(s, c.units)}和${c.who}的${c.type === 'lease' ? '合約' : '委託管理合約'}還沒簽完`), note: seizedWhy(s) ? '房子有查封，這一份現在不能簽。查封塗銷或法院准許以前，先不要簽' : '過戶以前沒簽好，要不要重新簽，看買方決定', done: false, main: { label: '去看看', name: cj(`去看看：${label(s, c.units)}${c.who}`), href: casePath(c) }, undo: null });
  // 等過戶了還在找承租人：和交屋的約定可能衝突，提醒一聲
  if (sale && !sold) for (const c of unsigned(s).filter((x) => x.type === 'lease' && !x.from)) rows.push({ id: `find-${c.id}`, title: cj(`${label(s, c.units)}還在找承租人`), note: '答應交空屋的，先停下來', done: false, main: { label: '去看看', name: cj(`去看看：${label(s, c.units)}找承租人`), href: casePath(c) }, undo: null });
  // 沒有 Email 的承租人，要印出來交的
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && slipsLeft(x).length)) rows.push({ id: `slip-${c.id}`, title: cj(`${label(s, c.units)}${c.renewOf ? '續約' : ''}有 ${slipsLeft(c).length} 份文件要印出來交給${c.who}`), note: '沒有對方的 Email，寄不出去', done: false, main: gaveAct(ui, c), undo: null });
  // 月中過戶：已經收的那一期，照天數分給買方
  for (const x of splitsOf(s).filter((y) => y.left > 0)) rows.push({ id: `split-${x.id}`, title: cj(`${label(s, x.units)} ${x.label} 的租金按天分給買方`), note: splitNote(s, x), done: false, main: splitAct(ui, x), undo: null });
  // 多付、先存著的租金，跟著合約交給買方
  for (const { c, amount: n } of buyerCredits(s)) rows.push({ id: `credit-${c.id}`, title: cj(`${label(s, c.units)}多付的租金交給買方`), note: `${c.who}多付、先存著的 ${yuan(n)}。買方承接合約，這筆也要跟著過去`, done: false, main: { label: '記下交給買方', name: cj(`記下交給買方：${label(s, c.units)}多付的租金`), ask: () => ({ title: `多付的租金 ${yuan(n)}交給買方了？`, text: '以後由買方抵下一期，或退給承租人。', fields: [{ id: 'date', label: '哪一天交的', kind: 'date' }], init: { date: s.today }, ok: '記下來', go: (v) => act([{ type: 'creditToBuyer', id: c.id, date: v.date }], `多付的租金 ${yuan(n)}交給買方了。`) }) }, undo: null });
  // 買方不承接的，由你和承租人說好怎麼結束
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && x.refusedOn && !x.closedOn)) rows.push({ id: `refuse-${c.id}`, title: cj(`${label(s, c.units)}和${c.who}說好怎麼結束`), note: '買方不承接，合約還在你和承租人之間。押金和多收的租金由你退', done: false, main: { label: '去結清', name: cj(`去結清：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  // 已經搬走或解除、錢還沒退清的，仍由你和承租人結清
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && ['settle', 'refund'].includes(stepOf(s, x)))) rows.push({ id: c.id, title: cj(`${label(s, c.units)}和${c.who}結清`), note: stepOf(s, c) === 'settle' ? '承租人已經搬走，押金由你退' : '合約已經解除，錢由你退', done: false, main: { label: '去結清', name: cj(`去結清：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  return rows;
}
export const splitAct = (ui: Ui, x: ReturnType<typeof splitsOf>[number]): Act => ({
  label: '記下分給買方',
  name: cj(`記下分給買方：${label(ui.s, x.units)} ${x.label}`),
  ask: () => ({
    title: cj(`${label(ui.s, x.units)} ${x.label} 的租金，分多少給買方？`),
    text: `${splitNote(ui.s, x)}。`,
    fields: [
      { id: 'amount', label: '分給買方多少（元）', kind: 'money', half: true },
      { id: 'date', label: '哪一天交的', kind: 'date', half: true },
      { id: 'why', label: '為什麼和照天數算的不同', kind: 'text', placeholder: '例如：買賣合約寫另外算', show: (v) => amount(v.amount) !== x.left },
    ],
    init: { amount: String(x.left), date: ui.s.today },
    check: (v): Record<string, string> => ({ amount: amount(v.amount) > x.paid - x.given ? `這一期只收了 ${yuan(x.paid)}。` : '', date: v.date > ui.s.today ? `今天是 ${ui.s.today}，還沒到這一天。` : '' }),
    law: ['transfer'],
    ok: '記下來',
    go: (v) => ui.act([{ type: 'split', split: x.id, amount: amount(v.amount), date: v.date, why: v.why }], cj(`${label(ui.s, x.units)} ${x.label} 的租金，分給買方 ${yuan(amount(v.amount))}。`)),
  }),
});
export type Moving = Deposit & { ids: string[] };
const PAY = ['匯款', '現金', '從買賣價金裡扣掉', '三方同意，由買方承接'].map((x) => ({ value: x, label: x }));
export const toBuyer = (ui: Ui, d: Moving): Act => ({
  label: '記下交給買方',
  name: cj(`記下交給買方：${label(ui.s, d.units)}押金`),
  ask: () => ({ title: `押金 ${yuan(d.amount)}交給買方了？`, text: cj(`${label(ui.s, d.units)}${caseOf(ui.s, d.caseId)!.who}的押金${d.at === 'agent' ? `，由${holderName(ui.s, d)}直接交給買方` : ''}。真的交了再記。以後由買方退給承租人。`), fields: [{ id: 'how', label: '怎麼交的', kind: 'select', half: true, options: PAY }, { id: 'date', label: '哪一天交的', kind: 'date', half: true }], init: { how: PAY[0].value, date: ui.s.today }, check: (v) => ({ date: badDay.toBuyer(ui.s, v.date) }), law: ['toBuyer'], ok: '記下來', go: (v) => ui.act(d.ids.map((dep) => ({ type: 'depositToBuyer', dep, date: v.date, how: v.how })), cj(`${label(ui.s, d.units)}押金 ${yuan(d.amount)}交給買方了。`)) }),
});
/** 同一位承租人的上一份和續約，買方一次決定。 */
export const accept = (ui: Ui, group: Case[]): Act => {
  const c = group[0];
  const where = label(ui.s, c.units);
  return {
    label: '記下買方同意承接',
    name: cj(`記下買方同意承接：${where}`),
    ask: () => ({ title: cj(`買方同意承接${where}${c.who}的${group.every((x) => x.renewOf) ? '續約' : '合約'}？`), text: '以後買方是出租人。記下之後，就不能再拿掉過戶紀錄。', ok: '記下來', go: () => ui.act(group.map((x) => ({ type: 'accept', id: x.id })), cj(`買方同意承接${where}${c.who}的合約。`)) }),
  };
};
/** 買方得不接的那幾種：記下來之後，由你和承租人說好怎麼結束。 */
export const refuse = (ui: Ui, group: Case[]): Act => {
  const c = group[0];
  const where = label(ui.s, c.units);
  return {
    label: '記下買方不承接',
    name: cj(`記下買方不承接：${where}`),
    ask: () => ({ title: cj(`買方不承接${where}${c.who}的合約？`), text: `這份合約還在你和${c.who}之間，買方不用讓他住。要由你和${c.who}說好怎麼結束，把押金和多收的租金退清，也可能要賠償。`, law: ['follow'], ok: '記下來', go: () => ui.act(group.map((x) => ({ type: 'refuse', id: x.id })), cj(`記下買方不承接${where}${c.who}的合約。`)) }),
  };
};
/** 每一筆還在你或業者手上的押金，和已經交給買方的。承租人已經搬走、還沒退的也在內。 */
export const saleDeposits = (ui: Ui): Moving[] => byCase(R.deposits(ui.s)).filter((d: Deposit) => ['agent', 'seller', 'buyer'].includes(d.at)).sort((a, b) => (a.units[0] < b.units[0] ? -1 : 1));
export const toTenant = (s: State, d: Deposit) => !!caseOf(s, d.caseId)!.refusedOn || !!caseOf(s, d.caseId)!.pursue || ['settle', 'refund'].includes(stepOf(s, currentOf(s, caseOf(s, d.caseId)!)));
/** 還在等承租人確認入住、搬走或解除：先不交給買方，也不問買方。 */
export const busy = (s: State, d: Deposit) => !!s.transfer && !!waitOf(currentOf(s, caseOf(s, d.caseId)!), 'in', 'out', 'rescind', 'stay');
export const whereIs = (s: State, d: Deposit) => (d.at === 'buyer' ? '交給買方了' : `${holderName(s, d)}保管${toTenant(s, d) ? `，要退給${caseOf(s, d.caseId)!.who}` : busy(s, d) ? '，等承租人確認之後才知道交給誰' : d.undecided ? '，等買方決定要不要承接合約' : ''}`);
/** 還在手上的押金合計，依誰保管分開寫。 */
export function heldText(s: State, list: Moving[]): string | undefined {
  const by = new Map<string, number>();
  for (const d of list.filter((x) => x.held)) by.set(holderName(s, d), (by.get(holderName(s, d)) ?? 0) + d.amount);
  if (!by.size) return undefined;
  const each = [...by].map(([who, n]) => `${who}保管 ${yuan(n)}`);
  return each.length > 1 ? `共 ${yuan([...by.values()].reduce((a, b) => a + b, 0))}：${each.join('、')}` : each[0];
}
/** 等買方決定的合約，一位承租人一組。 */
export const waitBuyer = (s: State): Case[][] => {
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
export function outcomes(s: State, u: string) {
  // 簽了約還沒入住的，裡面本來就空著，不用再寫一列空屋
  const all: Case[] = R.unitOutcomes(s, u).filter((o: Case, _: number, of: Case[]) => !['empty', 'none'].includes(o.key) || of.length === 1);
  const nextOf = (o: Case) => all.find((x) => x.caseId && caseOf(s, x.caseId)!.renewOf === o.caseId);
  return all
    .filter((o) => !o.caseId || !all.some((x) => x.caseId && x.caseId === caseOf(s, o.caseId)!.renewOf))
    .map((o) => {
      if (o.caseId && caseOf(s, o.caseId)!.refusedOn && caseOf(s, o.caseId)!.closedOn) return { ...o, label: '買方不承接', tone: 'neutral', note: `你和${caseOf(s, o.caseId)!.who}結清了` };
      if (o.caseId && caseOf(s, o.caseId)!.refusedOn) return { ...o, label: '買方不承接', tone: 'warning', note: `合約還在你和${caseOf(s, o.caseId)!.who}之間，由你和他說好怎麼結束` };
      // 點交或解除還沒回覆：結果要等承租人，先寫清楚兩種可能
      const x = o.caseId && waitOf(caseOf(s, o.caseId)!, 'in', 'out', 'rescind');
      if (x) return { ...o, tone: 'warning', ...{ in: { label: '等承租人確認入住', note: '確認了就算已經入住，合約跟著房子走' }, out: { label: '等承租人確認搬走', note: '確認了，押金由你退給對方，合約不會跟著過去' }, rescind: { label: '等承租人同意解除', note: '同意了合約就解除，錢由你退。不同意的話，要買方同意承接' } }[x.kind as 'in' | 'out' | 'rescind'] };
      const n = o.caseId && nextOf(o);
      if (!n) return o;
      const c = caseOf(s, n.caseId)!;
      const note = `${o.note.replace(/。$/, '')}。續約從 ${c.from} 開始，${c.takenOver ? '買方已同意承接' : s.transfer ? '要買方同意承接' : '過戶後要買方同意承接'}`;
      return { ...o, note, ...(s.transfer && !c.takenOver && o.key === 'follow' ? { label: '續約等買方同意', tone: 'warning' } : {}) };
    });
}
/** 過戶之後還有幾件沒交接好。每一頁都問這裡：要辦的事、還沒交出去的押金、沒有押金但等買方決定的合約，一件只算一次。 */
export function saleLeft(ui: Ui) {
  const { s } = ui;
  const todo = saleRows(ui).filter((r) => !r.done).length;
  const held = saleDeposits(ui).filter((d) => d.held && !toTenant(s, d) && !busy(s, d));
  const wait = waitBuyer(s).filter((g) => !held.some((d) => d.undecided && g.some((c) => c.id === d.caseId)));
  /** 還不知道要交給買方還是退回的押金，和那份合約是同一件事：都在等買方決定。 */
  const open = held.filter((d) => d.undecided).length;
  return { todo, held: held.length - open, wait: wait.length + open, all: todo + held.length + wait.length };
}
const saleParts = (ui: Ui): string[] => {
  const n = saleLeft(ui);
  return [n.todo && `要辦的事 ${n.todo} 件`, n.held && `押金 ${n.held} 筆`, n.wait && `等買方決定要不要承接 ${n.wait} 件`].filter((x): x is string => !!x);
};
export function saleLeftText(ui: Ui): string {
  return `還有 ${saleLeft(ui).all} 件要交接：${saleParts(ui).join('、')}。`;
}

