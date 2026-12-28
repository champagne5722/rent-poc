// 帶著租約賣掉：賣之前先看得到會怎樣、過戶、交接，到賣完的樣子。
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Grid, None, Pairs, Part, Tag } from './content';
import { SharedSale } from './title';
import { askStatus, askTurn, gaveAct, slipsLeft, wordOf } from './confirm-acts';
import { CaseDocs, Log } from './lease';
import { depositBack, leaveUnit, lendOut } from './lease-acts';
import { mandateActs } from './mandate-acts';
import { infos } from './unit-acts';
import { R, agentHolds, backItems, badDay, byCase, caseOf, cj, currentOf, oldOf, rentTodo, holderName, label, mandateStep, newId, saleOf, saleTodos, stepOf, transferBlock, unsigned, untransferBlock, waitOf, type Case, type Deposit, type State } from './store';
import { ActButton, More, PATH, Page, casePath, houseOf, mandatePath, rentPath, useUi, yuan, type Act, type Ui } from './ui';

interface Row {
  id: string;
  title: string;
  note: string;
  done: boolean;
  main: Act | null;
  undo: Act | null;
}
const mine = (text: string) => cj(text.replace(/陳先生/g, '你'));

/** 交接要辦的事，一件一列。過戶之後，押金的事都在押金表，這裡不重複。 */
export function saleRows(ui: Ui): Row[] {
  const { s, act } = ui;
  const sold = !!s.transfer;
  const undo = (title: string, text: string, action: object, notice: string): Act => ({ label: '更正', name: `更正：${title}`, ask: () => ({ title: `取消「${title}」的紀錄？`, text, ok: '取消紀錄', go: () => act([action], notice) }) });
  const rows: Row[] = saleTodos(s).filter((t) => !sold || !t.id.startsWith('back-')).map((t) => {
    const [kind, ...rest] = t.id.split('-');
    const ref = rest.join('-');
    const row: Row = { id: t.id, title: t.text, note: t.note, done: t.done, main: null, undo: null };
    if (kind === 'vacate') {
      const i = infos(s).find((x) => x.id === ref)!;
      const who = i.kind === 'self' ? '你' : i.who;
      row.main = sold || i.kind === 'self' ? leaveUnit(ui, ref, { label: '記下搬走', name: cj(`記下搬走：${i.name}`), title: cj(`${i.name}已經搬空了？`), text: sold ? '搬空之後，可以交給買方。' : cj(`從那天起，${i.name}會寫成沒有人用。`) }) : lendOut(ui, ref, i.who);
      row.title = cj(`${i.name}${sold ? '搬空' : '交屋前搬空'}`);
      row.note = mine(`${who}${i.kind === 'self' ? '還住著' : '還在借用'}`);
    }
    if (kind === 'mandate') {
      const m = caseOf(s, ref)!;
      row.title = cj(`${label(s, m.units)}決定${m.who}管到哪一天`);
      row.note = t.done ? `管到 ${R.mandateEnd(m)}` : `契約到 ${m.to}。過戶不會讓契約自動結束`;
      row.main = t.done ? null : { ...mandateActs(ui, m).end, label: '記下管到哪天' };
      row.undo = t.done && !sold ? { ...mandateActs(ui, m).unend, label: '更正', name: `更正：${row.title}` } : t.done && R.mandateEnd(m) >= s.today ? { ...mandateActs(ui, m).end, label: '改日期', name: cj(`改日期：${label(s, m.units)}`) } : null;
    }
    if (kind === 'notify') {
      row.title = '書面通知承租人換出租人';
      row.note = t.done ? `${s.notified} 通知了` : '';
      row.main = t.done ? null : { label: '記下已通知', ask: () => ({ title: '已經書面通知承租人了？', text: `日期會記成今天，${s.today}。通知會放進文件。`, ok: '記下來', go: () => act([{ type: 'notify' }], '通知承租人的紀錄記好了。') }) };
      row.undo = t.done ? undo(row.title, '通知的文件也會拿掉。', { type: 'unnotify' }, '變回還沒通知承租人。') : null;
    }
    if (kind === 'mortgage') {
      row.title = '還清房貸，取消抵押';
      row.note = t.done ? `${s.mortgageCleared} 辦好了` : '到地政事務所辦塗銷。房子過戶了，抵押也不會自動消失';
      row.main = t.done ? null : { label: '記下辦好了', ask: () => ({ title: '房貸抵押取消了？', text: `日期會記成今天，${s.today}。`, ok: '記下來', go: () => act([{ type: 'clearMortgage' }], '房貸抵押取消了。') }) };
      row.undo = t.done ? undo(row.title, '會變回還有房貸抵押。', { type: 'unclear' }, '變回還有房貸抵押。') : null;
    }
    if (kind === 'back') row.main = depositBack(ui, R.deposits(s).find((d: Deposit) => d.id === ref));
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
  for (const c of s.cases.filter((x: Case) => rentTodo(s, x).length)) rows.push({ id: `due-${c.id}`, title: cj(sold ? `${label(s, c.units)}過戶以前的租金還沒收` : `${label(s, c.units)}還沒記的租金先記好`), note: `${c.who}，${rentTodo(s, c).map((p) => p.from.slice(0, 7)).join('、')}，${yuan(rentTodo(s, c).reduce((n, p) => n + p.left, 0))}${sold ? '，仍是你的' : '。過戶之後還是你的，也還能記'}`, done: false, main: { label: '去記租金', name: cj(`去記租金：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  // 送出去、還在等承租人確認的：過戶照樣能記，之後仍由你辦完
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && !!waitOf(x, 'in', 'out', 'rescind', 'stay'))) {
    const x = waitOf(c)!;
    rows.push({ id: `ask-${c.id}`, title: cj(`${label(s, c.units)}${c.who}的${wordOf(x)}還沒確認`), note: `${askStatus(s, x).label}${sold ? '。過戶以前送出的，仍由你辦完' : '。過戶之後仍能繼續確認'}`, done: false, main: { label: askTurn(s, x) ? '去處理' : '看進度', name: cj(`${askTurn(s, x) ? '去處理' : '看進度'}：${label(s, c.units)}${wordOf(x)}`), href: rentPath(c.id) }, undo: null });
  }
  // 還沒簽完的契約，過戶以前沒簽好就停下來
  if (!sold) for (const c of unsigned(s).filter((x) => x.from)) rows.push({ id: `sign-${c.id}`, title: cj(`${label(s, c.units)}和${c.who}的${c.type === 'lease' ? '租約' : '委託契約'}還沒簽完`), note: '過戶以前沒簽好，就由買方決定要不要重新簽', done: false, main: { label: '去看看', name: cj(`去看看：${label(s, c.units)}${c.who}`), href: casePath(c) }, undo: null });
  // 沒有 Email 的承租人，要印出來交的
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && slipsLeft(x).length)) rows.push({ id: `slip-${c.id}`, title: cj(`${label(s, c.units)}${c.renewOf ? '續約' : ''}有 ${slipsLeft(c).length} 份文件要印出來交給${c.who}`), note: '沒有對方的 Email，寄不出去', done: false, main: gaveAct(ui, c), undo: null });
  // 已經搬走或解除、錢還沒退清的，仍由你和承租人結清
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && ['settle', 'refund'].includes(stepOf(s, x)))) rows.push({ id: c.id, title: cj(`${label(s, c.units)}和${c.who}結清`), note: stepOf(s, c) === 'settle' ? '承租人已經搬走，押金由你退' : '租約已經解除，錢由你退', done: false, main: { label: '去結清', name: cj(`去結清：${label(s, c.units)}`), href: rentPath(c.id) }, undo: null });
  return rows;
}
type Moving = Deposit & { ids: string[] };
const toBuyer = (ui: Ui, d: Moving): Act => ({
  label: '記下交給買方',
  name: cj(`記下交給買方：${label(ui.s, d.units)}押金`),
  ask: () => ({ title: `押金 ${yuan(d.amount)}交給買方了？`, text: cj(`${label(ui.s, d.units)}${caseOf(ui.s, d.caseId)!.who}的押金。以後由買方退給承租人。`), ok: '記下來', go: () => ui.act(d.ids.map((dep) => ({ type: 'depositToBuyer', dep })), cj(`${label(ui.s, d.units)}押金 ${yuan(d.amount)}交給買方了。`)) }),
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
/** 每一筆還在你或業者手上的押金，和已經交給買方的。承租人已經搬走、還沒退的也在內。 */
const saleDeposits = (ui: Ui): Moving[] => byCase(R.deposits(ui.s)).filter((d: Deposit) => ['agent', 'seller', 'buyer'].includes(d.at)).sort((a, b) => (a.units[0] < b.units[0] ? -1 : 1));
const toTenant = (s: State, d: Deposit) => ['settle', 'refund'].includes(stepOf(s, currentOf(s, caseOf(s, d.caseId)!)));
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
  const list = s.transfer ? s.cases.filter((c: Case) => c.type === 'lease' && ['await', 'confirm'].includes(R.leaseOutcome(s, c).key) && !c.takenOver && !waitOf(c) && !c.rescindedOn) : [];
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
  const all: Case[] = R.unitOutcomes(s, u).filter((o: Case, _: number, of: Case[]) => o.key !== 'empty' || of.length === 1);
  const nextOf = (o: Case) => all.find((x) => x.caseId && caseOf(s, x.caseId)!.renewOf === o.caseId);
  return all
    .filter((o) => !o.caseId || !all.some((x) => x.caseId && x.caseId === caseOf(s, o.caseId)!.renewOf))
    .map((o) => {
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
  return { todo, held: held.length, wait: wait.length, all: todo + held.length + wait.length };
}
export function saleLeftText(ui: Ui): string {
  const n = saleLeft(ui);
  const parts = [n.todo && `要辦的事 ${n.todo} 件`, n.held && `押金 ${n.held} 筆`, n.wait && `等買方決定要不要接手 ${n.wait} 件`].filter(Boolean);
  return `還有 ${n.all} 件要交接${parts.length > 1 ? `：${parts.join('、')}` : ''}。`;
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
  /** 過戶之後，這筆押金下一步要按的。 */
  const depAct = (d: Moving): Act | null => (!sold || !d.held || busy(s, d) ? null : d.at === 'agent' ? depositBack(ui, d) : d.owedToBuyer && !d.why ? toBuyer(ui, d) : null);
  const first = deps.find((d) => d.owedToBuyer && !d.why && !busy(s, d)) ?? deps.find((d) => depAct(d));
  /** 只有查封會擋。其他沒辦完的列出來，過戶照樣能記。 */
  const block = sale && !sold ? transferBlock(s) : '';
  let second: Act[] = [];
  let main: Act | null = null;
  let lead = { headline: '賣掉以前，先看會怎樣', detail: '租約會跟著房子走，買方變成新的出租人。簽了買賣契約，再回來記下。' };
  if (!sale) main = { label: '記下簽了買賣契約', ask: () => ({ title: '已經和買方簽了買賣契約？', text: '過戶以前，租約、收租和委託都照舊。', fields: [{ id: 'date', label: '哪一天簽的', kind: 'date' }], init: { date: s.today }, check: (v) => ({ date: badDay.sell(s, v.date) }), ok: '記下來', go: (v) => act([{ type: 'sell', id: newId(s), date: v.date }], `記下 ${v.date} 簽了買賣契約。`) }) };
  else if (!sold) {
    lead = { headline: '簽了買賣契約，等過戶', detail: cj(`${block}${left.length ? `下面還有 ${left.length} 件沒辦完。${block ? '' : '已經過戶的話，現在就能記，沒辦完的之後接著辦。'}` : block ? '' : '要辦的事都辦好了。'}`) };
    const go: Act = { label: '記下過戶', off: block || undefined, ask: () => ({ title: '買方登記成新的所有權人了？', text: '過戶就是到地政事務所辦「所有權移轉登記」。從登記完成那天起，房子是買方的，這裡只能看，剩下的交接還能繼續辦。', lines: left.map((r) => `還沒辦：${r.title}`), fields: [{ id: 'date', label: '登記完成日', kind: 'date' }], init: { date: s.today }, check: (v) => ({ date: badDay.transfer(s, v.date) }), ok: '記下過戶', go: (v) => act([{ type: 'transfer', date: v.date }], `所有權移轉登記 ${v.date} 完成，房子是買方的了。`) }) };
    main = block ? { label: '看登記', href: PATH.title } : go;
    if (block) second = [go];
  } else {
    lead = { headline: `${s.transfer.date} 過戶給買方了`, detail: saleLeft(ui).all ? saleLeftText(ui) : '交接都辦完了。以前的租約、帳和文件都留著，隨時可以看。' };
    main = first ? { ...depAct(first)!, ...(first.at === 'agent' ? {} : { label: cj(`記下${label(s, first.units)}押金交給買方`) }) } : (left.find((r) => r.main)?.main ?? (wait.length ? { ...accept(ui, wait[0]), label: cj(`記下買方同意接手${label(s, wait[0][0].units)}`) } : null));
  }
  const more: Act[] = !sale
    ? []
    : !sold
      ? [{ label: '更正：沒有要賣了', ask: () => ({ title: '取消買賣契約的紀錄？', text: '買賣契約會從文件拿掉。租約、收租和委託不受影響。', ok: '取消紀錄', go: () => act([{ type: 'unsell' }], '買賣契約的紀錄取消了，房子照舊。') }) }]
      : [{ label: '更正：還沒過戶', off: untransferBlock(s), ask: () => ({ title: '取消過戶紀錄？', text: '房子會變回你的，可以繼續收租和安排。', ok: '取消過戶紀錄', go: () => act([{ type: 'untransfer' }], '過戶紀錄取消了。') }) }];
  return (
    <Page title={`賣掉這${s.units.length > 1 ? '棟' : '間'}`} status={sale ? (sold ? { label: '已過戶', tone: 'neutral' } : { label: '等過戶', tone: 'warning' }) : undefined} parent={houseOf(s)} lead={lead} main={main} second={second} more={more}>
      <Moved s={s} />
      <SharedSale />
      <Part title={sold ? '每個單位後來怎樣' : '賣掉之後，每個單位會怎樣'}>
        <Grid
          head={['單位', '結果', '說明', '能做的事']}
          rows={s.units.flatMap((u: Case) =>
            outcomes(s, u.id).map((o: Case, i: number) => {
              const c = o.caseId && caseOf(s, o.caseId);
              const group = c && wait.find((g) => g.some((x) => x === c || x.renewOf === c.id));
              return {
                id: `${u.id}-${i}`,
                cells: [<span key="n" className="font-medium">{u.name}</span>, <Tag key="t" status={{ label: o.label, tone: o.tone }} />, mine(o.note), c ? <div key="a" className="contents">{group && main?.name !== accept(ui, group).name && <ActButton act={accept(ui, group)} />}<ActButton act={{ label: '看租約', name: cj(`看租約：${u.name}${c.who}`), href: casePath(c) }} /></div> : null],
              };
            }),
          )}
        />
      </Part>
      {sold && unsigned(s).some((c) => c.from) && (
        <Part title="過戶時還沒簽完的契約" note="不會跟著過去，要不要簽由買方決定">
          <Grid head={['單位', '對方', '能做的事']} rows={unsigned(s).filter((c) => c.from).map((c) => ({ id: c.id, cells: [<RowText key="u" text={label(s, c.units)} />, c.who, <ActButton key="a" act={{ label: '看內容', name: cj(`看內容：${label(s, c.units)}${c.who}`), href: casePath(c) }} />] }))} />
        </Part>
      )}
      <Part title={sold ? '押金' : '押金怎麼交'} note={[heldText(s, deps), !sold && deps.some((d) => !toTenant(s, d)) && '租約還在的，過戶之後由你交給買方'].filter(Boolean).join('。') || undefined}>
        {deps.length ? (
          <Grid
            head={['單位', '承租人', '現在在哪', '金額', '能做的事']}
            rows={deps.map((d) => ({
              id: d.id,
              cells: [
                <RowText key="u" text={label(s, d.units)} />,
                caseOf(s, d.caseId)!.who,
                whereIs(s, d),
                yuan(d.amount),
                d.at === 'buyer' ? <More key="a" acts={[{ label: '更正', name: cj(`更正：${label(s, d.units)}押金`), ask: () => ({ title: '取消交給買方的紀錄？', text: `押金 ${yuan(d.amount)}會變回在你手上。`, ok: '取消紀錄', go: () => act(d.ids.map((dep) => ({ type: 'unBuyer', dep })), '押金變回在你手上。') }) }]} /> : d !== first && depAct(d) ? <ActButton key="a" act={depAct(d)!} /> : null,
              ],
            }))}
          />
        ) : (
          <None>現在沒有替承租人保管的押金。</None>
        )}
      </Part>
      <Part title={sale ? '要辦的事' : '到時候要辦的事'}>
        {!rows.length && <None>{sale ? '沒有要辦的事。' : '沒有要另外辦的事。'}</None>}
        <ItemGroup>
          {rows.map((r) => (
            <Item key={r.id} role="listitem" size="sm" variant="outline">
              <ItemContent className="min-w-0">
                <ItemTitle>{r.title}</ItemTitle>
                {r.note && <ItemDescription className="tabular-nums">{r.note}</ItemDescription>}
              </ItemContent>
              <ItemActions>
                {(sale || r.done) && <span className="text-muted-foreground">{r.done ? '好了' : '還沒'}</span>}
                {/* 右上角已經有的那一件，這裡不再放一顆；還沒簽買賣契約時只是先看 */}
                {sale && r.main && r.main.label + r.main.name !== (main?.label ?? '') + main?.name && <ActButton act={r.main} />}
                {sale && r.undo && <More acts={[r.undo]} />}
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      </Part>
      {sale && <CaseDocs c={sale} />}
      {sale && <Log c={sale} />}
    </Page>
  );
}
/** 過戶之後：地政機關登記了什麼。 */
export const Moved = ({ s }: { s: State }) =>
  s.transfer ? (
    <Part title="所有權移轉登記">
      <Pairs items={[['登記完成日', s.transfer.date], ['登記原因', '買賣'], ['現在的所有權人', '買方'], ['以前的登記', `${s.title.printedOn} 的謄本`]]} />
      <div>
        <ActButton act={{ label: '看以前的登記', href: PATH.title }} />
      </div>
    </Part>
  ) : null;
const RowText = ({ text }: { text: string }) => <span className="font-medium">{text}</span>;
