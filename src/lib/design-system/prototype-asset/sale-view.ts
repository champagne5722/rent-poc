import { copyHeed } from './asset-view';
import { docAct, putDoc } from './case-docs';
import { depositBack } from './lease-acts';
import { isOwnPrice } from './book';
import { priceHeeds, saleCostsTab } from './money-view';
import { movedBlocks } from './moved-view';
import { accept, busy, heldText, mine, outcomes, refuse, saleDeposits, saleLeft, saleRows, toBuyer, toTenant, waitBuyer, whereIs, type Moving } from './sale-rows';
import { R, addDays, amount, badDay, caseOf, cj, label, newId, oldCopy, saleOf, saleShareOf, seizureOf, shared, transferBlock, unsigned, type Case, type State } from './store';
import { shareSaleActs, warnLines } from './title-acts';
import { PATH, casePath, yuan, type Act, type Ui } from './ui';
import { diffOf } from './undo';
import { moment, type Block, type Heed, type Lead, type Line, type PageView, type RowDo, type Stage, type TabView } from './view';

// 賣掉這棟的內容。由上而下：走到哪一步、待辦、要知道、頁籤（單位、押金、文件、過戶登記、共有人、經過）。右上是賣價。
// 內容與順序照 #1709 的樣本；誰該做什麼、金額多少全部問規則檔。

/** 共有的房子：誰同意賣、書面通知了沒。 */
function shareBlocks(ui: Ui): Block[] {
  const { s } = ui;
  const acts = shareSaleActs(ui);
  if (!acts) return [];
  const x = saleShareOf(s);
  const late = x.notice ? addDays(x.notice, 15) : '';
  return [
    { kind: 'head', title: '其他共有人要同意', note: cj(x.text), acts: [acts.agree, acts.notice] },
    {
      kind: 'text',
      lines: [
        s.title.hold === 'joint' ? '這間房子是公同共有。照法律算同意夠不夠之前，先問地政士。' : x.met ? '同意的人數與應有部分夠了。' : cj('賣掉整間，要人數和應有部分都過半，或應有部分超過 3 分之 2。現在還不夠。'),
        x.notice ? `${x.notice} 書面通知了其他共有人。${s.today <= late ? `${late} 以前，他們能用同樣的條件優先買。` : '15 天過了，沒有回覆的當作不買。'}` : '還沒記書面通知。沒同意的共有人要事先書面通知，他們能用同樣的條件優先買，賣得的錢也要照應有部分給他們。',
      ],
    },
    { kind: 'law', of: ['shareSale'] },
  ];
}

export function assetSaleView(ui: Ui): PageView {
  const { s, act } = ui;
  const sale = saleOf(s);
  const sold = !!s.transfer;
  const rows = saleRows(ui);
  const deps = saleDeposits(ui);
  const left = rows.filter((r) => !r.done);
  const wait = waitBuyer(s);
  const all = sold ? saleLeft(ui).all : left.length;
  const next = left.find((r) => r.main);
  /** 過戶之後，這筆押金下一步要按的。 */
  const depAct = (d: Moving): Act | null => (!sold || !d.held || busy(s, d) ? null : d.at === 'agent' ? depositBack(ui, d) : !toTenant(s, d) && d.owedToBuyer && !d.why ? toBuyer(ui, d) : null);
  const direct = (d: Moving): Act | null => (sold && d.at === 'agent' && d.held && !busy(s, d) && !toTenant(s, d) && d.owedToBuyer ? { ...toBuyer(ui, d), label: '業者直接交給買方', name: cj(`業者直接交給買方：${label(s, d.units)}押金`) } : null);
  /** 只有查封會擋。其他沒辦完的列出來，過戶照樣能記。 */
  const block = sale && !sold ? transferBlock(s) : '';
  const ask: string[] = [...new Set<string>(s.units.flatMap((u: Case) => outcomes(s, u.id).filter((o: Case) => ['await', 'confirm'].includes(o.key) || /買方/.test(o.label)).map((o: Case) => o.label as string)))];
  /** 共有人同意不夠、還沒通知，簽約前再說一次。只提醒，不擋。 */
  const share = shared(s) ? saleShareOf(s) : null;
  const shareWarn = share ? [!share.met && cj(`共有人同意還不夠：${share.text}。賣掉整間，要人數和應有部分都過半，或應有部分超過 3 分之 2。`), !share.notice && share.yes.length < s.title.owners.length && '還沒記書面通知其他共有人。沒同意的共有人要事先通知，他們能用同樣的條件優先買。'].filter((x): x is string => !!x) : [];
  const warn = warnLines(s, 'sale');

  let second: Act[] = [];
  let main: Act | null = null;
  if (!sale) main = signAct(ui, shareWarn, warn);
  else if (!sold) {
    const go = transferAct(ui, sale, block, deps, left.map((r) => r.title));
    // 被查封擋住：主要按鈕帶去看登記。還有事沒辦：主要按鈕是待辦第一件，「記下過戶」是次要的（已經過戶照樣能記）。都辦好了，「記下過戶」才是主要的
    if (block) {
      main = { label: '看登記', href: PATH.title };
      second = [go];
    } else if (next) second = [go];
    else main = go;
  }

  const lines = linesOf(ui, { sale: !!sale, sold, deps, wait, depAct, direct });
  const doneCount = lines.filter((x) => x.done).length;
  const leftCount = sold ? all : left.length;
  const count = !lines.length ? undefined : !sale ? `${rows.length} 件` : leftCount ? `還有 ${leftCount} 件${doneCount ? `，辦好 ${doneCount} 件` : ''}` : sold ? '都辦完了' : '都辦好了';
  const signedOn = sale?.signedOn ?? sale?.log?.[0]?.on;
  const stages: Stage[] = [
    { label: '簽買賣合約', note: sale ? signedOn : undefined, state: sale ? 'done' : 'now' },
    { label: sold ? '已過戶' : '等過戶', note: sold ? s.transfer.date : undefined, state: sold ? 'done' : sale ? 'now' : 'next' },
    { label: '交接給買方', note: sold && !all ? '都辦完了' : undefined, state: sold ? (all ? 'now' : 'done') : 'next' },
  ];
  /** 清單上沒有可以按的事時，最上面那一塊寫現在該做什麼。有事可以按時不寫：下一件就是清單第一件。 */
  const lead: Lead | null = !sale
    ? { title: '簽了買賣合約，再回來記下', note: '先看賣掉會怎樣。過戶以前，合約、收租和委託都照舊。', main }
    : block
      ? { title: '現在不能記過戶', note: cj(block), main, second }
      : !sold && !next
        ? { title: '過戶以前的事都辦好了', note: '買方登記成新的所有權人之後，回來記下。', main }
        : sold && !all
          ? { title: '交接都辦完了', note: '以前的合約、帳和文件都留著。' }
          : null;

  const last = ui.store.last;
  const diff = diffOf(last?.before, s, (x) => {
    const old = { ...ui, s: x };
    return x.transfer ? saleLeft(old).all : saleOf(x) ? saleRows(old).filter((r) => !r.done).length : 0;
  });
  // 剛簽約、剛過戶：清單整張換了，不拿兩張不同的清單比件數，改說走到哪一步
  const same = !!last && !!saleOf(last.before) === !!sale && !!last.before.transfer === sold;
  const moved = !same && !!sale && last ? [sold ? `現在走到「交接給買方」，${all ? `還有 ${all} 件要交接` : '沒有要交接的'}` : `現在走到「等過戶」，${left.length ? `過戶以前有 ${left.length} 件要辦` : '過戶以前沒有要辦的'}`] : [];
  const heeds = [...priceHeeds(ui), ...heedsOf(ui, { sold, deps, warn, mortgageListed: !!sale && rows.some((r) => r.id.startsWith('mortgage') && !r.done) })];

  return {
    title: `賣掉這${s.units.length > 1 ? '棟' : '間'}`,
    statuses: [],
    // 「已經過戶就能記」是規則：還有事沒辦時，不寫就不知道能不能先按「記下過戶」
    context: cj(sold ? `${s.asset.name}。${s.transfer.date} 過戶給買方了` : sale && !block && next ? `${s.asset.name}。已經過戶就能記，沒辦完的之後接著辦` : s.asset.name),
    figure: sale?.price ? { label: '賣價', value: yuan(sale.price) } : undefined,
    actions: lead ? [] : second,
    menu: sale && !sold ? [{ label: '修正：沒有要賣了', ask: () => ({ title: '沒有要賣了？', text: '買賣合約會從文件拿掉。合約、收租和委託不受影響。', ok: '拿掉紀錄', go: () => act([{ type: 'unsell' }], '買賣合約的紀錄拿掉了，房子照舊。') }) }] : [],
    changed: same ? diff.text : [...moved, ...diff.text.filter((x) => !x.startsWith('待辦'))],
    main: [
      { kind: 'stages', items: stages },
      ...(lead ? [{ kind: 'lead', lead } as const] : []),
      { kind: 'todo', title: sale ? '待辦' : '簽約之後的待辦', count, hero: !!sale && !lead, label: '下一件', fold: 8, empty: sale ? '沒有待辦。' : '沒有要另外辦的事。', lines: sale ? [...lines].sort((a, b) => Number(!!a.done) - Number(!!b.done)) : lines },
      ...(heeds.length ? [{ kind: 'heeds', title: '要知道', items: heeds } as const] : []),
    ],
    tabs: tabsOf(ui, { sold, ask, deps, wait, depAct, direct }),
  };
}

/** 現金帳已經自己記過賣價：先帶過來，之後只算一次。記過兩筆以上就不猜。 */
function ownPrice(s: State): { price: string; hint?: string } {
  const list = s.entries.filter((e: Case) => isOwnPrice(e) && !e.apart && !R.voided(s, e));
  return list.length === 1 ? { price: R.money(list[0].in), hint: `現金帳記過 ${yuan(list[0].in)}，先帶過來了。一樣的話，現金帳只算一次。` } : { price: '' };
}
function signAct({ s, act }: Ui, shareWarn: string[], warn: string[]): Act {
  return {
    label: '記下簽了買賣合約',
    ask: () => ({
      title: '已經和買方簽了買賣合約？',
      text: '過戶以前，合約、收租和委託都照舊。',
      lines: [...shareWarn, ...warn],
      law: [...(seizureOf(s) ? (['seizedMove'] as const) : []), ...(shareWarn.length ? (['shareSale'] as const) : [])],
      fields: [
        { id: 'date', label: '哪一天簽的', kind: 'date', half: true },
        { id: 'price', label: '賣價（元）', kind: 'money', half: true, optional: true, placeholder: '例如：12000000', hint: ownPrice(s).hint ?? '之後也能補。沒有賣價，就算不出賣掉的獲利。' },
      ],
      init: { date: s.today, price: ownPrice(s).price },
      check: (v) => ({ date: badDay.sell(s, v.date) }),
      ok: '記下來',
      go: (v) => act([{ type: 'sell', id: newId(s), date: v.date, price: amount(v.price) || undefined }], `記下 ${v.date} 簽了買賣合約。`),
    }),
  };
}

function transferAct({ s, act }: Ui, sale: Case, block: string, deps: Moving[], left: string[]): Act {
  return {
    label: '記下過戶',
    off: block || undefined,
    ask: () => ({
      title: '買方登記成新的所有權人了？',
      text: '過戶登記那天起，房子就是對方的。交屋日只影響你們之間租金和費用怎麼分。這是你自己記的，平台沒有核對，不影響地政登記和承租人的權利。',
      lines: [
        ...(deps.some((d) => !toTenant(s, d)) ? ['記完之後，要辦的事會多出交接的：押金交給買方，過戶那一期已經收的租金按天分給買方。'] : []),
        ...(left.length ? ['過戶已經發生就可以記。下面這些事不會消失，記完請處理。', ...left.map((title) => `還沒辦：${title}`)] : []),
      ],
      fields: [
        { id: 'date', label: '登記完成日', kind: 'date', half: true },
        { id: 'handover', label: '交屋日', kind: 'date', half: true, optional: true, hint: '和過戶同一天，或還沒交屋，就空著。' },
        { id: 'price', label: '賣價（元）', kind: 'money', optional: true, placeholder: '例如：12000000', hint: sale.price ? undefined : ownPrice(s).hint },
        { id: 'proof', label: '證明', kind: 'file', optional: true, hint: '例如新的謄本或過戶完成的通知。' },
      ],
      init: { date: s.today, price: sale.price ? R.money(sale.price) : ownPrice(s).price },
      check: (v) => ({ date: badDay.transfer(s, v.date), handover: badDay.handover(s, v.handover) }),
      law: ['transfer', 'follow'],
      ok: '記下過戶',
      go: (v) => act([{ type: 'transfer', date: v.date, handover: v.handover, price: amount(v.price) || undefined, proof: v.proof }], `所有權移轉登記 ${v.date} 完成，房子是買方的了。`),
    }),
  };
}

interface Parts {
  sold: boolean;
  deps: Moving[];
  wait: Case[][];
  depAct: (d: Moving) => Act | null;
  direct: (d: Moving) => Act | null;
}
/** 待辦：一件一列。過戶之後，押金和等買方決定的也列進來，件數就是標題旁那個數字。 */
function linesOf(ui: Ui, { sale, sold, deps, wait, depAct, direct }: Parts & { sale: boolean }): Line[] {
  const { s } = ui;
  const lines: Line[] = saleRows(ui).map((r) => ({ id: r.id, title: r.title, note: r.note, done: sale || r.done ? r.done : undefined, main: sale ? r.main : null, rest: [sale && r.undo], more: sale && r.drop ? [r.drop] : [], tuck: true }));
  if (!sold) return lines;
  // 押金排最前面：沒交給買方以前，承租人仍可向你要。你手上的先，業者手上的後
  const held = deps.filter((d) => d.held && !toTenant(s, d) && !busy(s, d)).sort((a, b) => Number(a.at === 'agent') - Number(b.at === 'agent'));
  const known = held.filter((x) => !(x.undecided && wait.some((g) => g.some((c) => c.id === x.caseId))));
  return [
    ...known.map((d): Line => ({ id: `dep-${d.id}`, title: cj(`${label(s, d.units)}押金 ${yuan(d.amount)}${d.undecided ? '' : '交給買方'}`), note: cj(`${caseOf(s, d.caseId)!.who}的押金，${whereIs(s, d)}`), done: false, main: depAct(d), rest: [direct(d)] })),
    ...lines,
    ...wait.map((g): Line => ({ id: `wait-${g[0].id}`, title: cj(`${label(s, g[0].units)}${g[0].who}的${g.every((x) => x.renewOf) ? '續約' : '合約'}，買方承不承接`), note: '兩個答案都能記，看買方決定', done: false, main: accept(ui, g), other: refuse(ui, g) })),
  ];
}

function heedsOf({ s }: Ui, { sold, deps, warn, mortgageListed }: { sold: boolean; deps: Moving[]; warn: string[]; mortgageListed: boolean }): Heed[] {
  const inCare = deps.filter((d) => d.held);
  const goBack = inCare.filter((d) => toTenant(s, d));
  const inHand = inCare.filter((d) => !toTenant(s, d) && d.at === 'seller').reduce((n, d) => n + d.amount, 0);
  const total = inCare.reduce((n, d) => n + d.amount, 0);
  const isMortgage = (x: string) => x.startsWith('這間房子有抵押');
  return [
    ...warn
      .filter((x) => x !== oldCopy(s) && !((sold || mortgageListed) && isMortgage(x)))
      .map((x, i) => ({ id: `warn-${i}`, lead: isMortgage(x) ? '有房貸抵押' : x.startsWith('這間房子有查封') ? '有查封' : '要留意', text: x.replace(/^這間房子有(抵押|查封)。/, '') })),
    // 金額和主頁的「保管押金」是同一個數字：要退還沒退的也還在保管，另外寫是哪一筆
    ...(!sold && inCare.length ? [{ id: 'deposit', lead: `保管押金 ${yuan(total)}`, text: goBack.length ? '搬走的要退給承租人，其他的過戶之後要交給買方。' : '合約還在的，過戶之後要交給買方。', more: [cj(`替承租人保管的押金，${heldText(s, inCare)}。`), ...goBack.map((d) => cj(`其中 ${label(s, d.units)}的 ${yuan(d.amount)}要退給${caseOf(s, d.caseId)!.who}。`))] }] : []),
    ...(sold && inHand ? [{ id: 'deposit', lead: `押金 ${yuan(inHand)}還在你手上`, text: '沒交給買方前，承租人仍可向你要。' }] : []),
    ...(sold ? [] : copyHeed(s)),
  ];
}

function tabsOf(ui: Ui, { sold, ask, deps, wait, depAct, direct }: Parts & { ask: string[] }): TabView[] {
  const { s, act } = ui;
  const sale = saleOf(s);
  /** 單位那一列能做的事：看合約；等買方決定的，兩個答案也放進來。 */
  const unitActsOf = (u: Case, o: Case): RowDo | null => {
    const c = o.caseId && caseOf(s, o.caseId);
    const group = c && wait.find((g) => g.some((x) => x === c || x.renewOf === c.id));
    return c ? { main: { label: '看合約', name: cj(`看合約：${u.name}${c.who}`), href: casePath(c) }, rest: [group && accept(ui, group), group && refuse(ui, group)] } : null;
  };
  const late = sold ? unsigned(s).filter((c) => c.from) : [];
  const docs = sale ? s.docs.filter((d: Case) => d.onId === sale.id) : [];
  const depNote = [heldText(s, deps), !sold && deps.some((d) => !toTenant(s, d)) && '合約還在的，過戶之後由你交給買方'].filter(Boolean).join('。') || undefined;
  const log = [...(sale?.log ?? [])].map((x: { on: string; text: string }, i: number) => moment(String(i), x.on, x.text)).reverse();
  const undoDeposit = (d: Moving): Act => ({ label: '修正', name: cj(`修正：${label(s, d.units)}押金`), ask: () => ({ title: '還沒交給買方？', text: `押金 ${yuan(d.amount)}會回到交給買方以前的保管人那裡。`, ok: '拿掉紀錄', go: () => act(d.ids.map((dep) => ({ type: 'unBuyer', dep })), '押金回到交給買方以前的保管人那裡。') }) });
  return [
    {
      key: 'units',
      label: '單位',
      count: s.units.length,
      blocks: [
        { kind: 'head', title: sold ? '每個單位後來怎樣' : '賣掉之後，每個單位會怎樣', note: !sale ? ['已經住進去的合約會跟著房子走，買方變成新的出租人。', ask.length ? `標${ask.map((x) => `「${x}」`).join('、')}的，要先和買方說好。` : ''].join('') : undefined },
        {
          kind: 'table',
          name: 'units',
          columns: [{ label: '單位' }, { label: '結果' }, { label: '說明' }],
          rows: s.units.flatMap((u: Case) =>
            outcomes(s, u.id).map((o: Case, i: number) => {
              const c = o.caseId && caseOf(s, o.caseId);
              return { id: `${u.id}-${i}`, name: cj(`${u.name}${c?.who ?? ''}`), cells: [{ strong: u.name }, { status: { label: o.label, tone: o.tone }, text: '' }, mine(o.note)], acts: unitActsOf(u, o) };
            }),
          ),
        },
        ...(late.length
          ? ([
              { kind: 'head', title: '過戶時還沒簽完的合約', note: '不會跟著過去，要不要簽看買方決定' },
              { kind: 'table', name: 'late', columns: [{ label: '單位' }, { label: '對方' }], rows: late.map((c) => ({ id: c.id, name: cj(`${label(s, c.units)}${c.who}`), cells: [{ strong: label(s, c.units) }, c.who], acts: { main: { label: '看內容', name: cj(`看內容：${label(s, c.units)}${c.who}`), href: casePath(c) } } })) },
            ] as const)
          : []),
        { kind: 'law', of: ['follow'] },
      ],
    },
    {
      key: 'deposits',
      label: '押金',
      count: deps.length,
      blocks: [
        { kind: 'head', title: sold ? '押金' : '押金怎麼交', note: depNote },
        ...(deps.length
          ? ([
              {
                kind: 'table',
                name: 'deposits',
                columns: [{ label: '單位' }, { label: '承租人' }, { label: '現在在哪' }, { label: '金額', right: true }],
                rows: deps.map((d) => ({ id: d.id, name: cj(`${label(s, d.units)}押金`), cells: [{ strong: label(s, d.units) }, caseOf(s, d.caseId)!.who, whereIs(s, d), yuan(d.amount)], acts: d.at === 'buyer' ? { main: undoDeposit(d) } : { main: depAct(d), rest: [direct(d)] } })),
              },
              { kind: 'law', of: ['toBuyer'] },
            ] as const)
          : ([{ kind: 'empty', text: '現在沒有替承租人保管的押金。' }] as const)),
      ],
    },
    ...(sale
      ? [
          {
            key: 'docs',
            label: '文件',
            count: docs.length,
            blocks: [
              { kind: 'head', acts: !sold && sale.stage === 'signed' ? [putDoc(ui, 'case', sale.id)] : [] },
              docs.length
                ? { kind: 'table', name: 'docs', columns: [{ label: '文件' }, { label: '日期' }], rows: [...docs].reverse().map((d: Case) => ({ id: d.id, name: d.name, cells: [{ strong: d.name }, d.date ?? ''], acts: { main: docAct(ui, d) } })) }
                : { kind: 'empty', text: '簽好之後，把文件放在這一頁。' },
            ],
          } satisfies TabView,
        ]
      : []),
    ...(sale ? [saleCostsTab(ui, sale)] : []),
    ...(sold ? [{ key: 'moved', label: '過戶登記', blocks: movedBlocks(ui, true) }] : []),
    ...(!sold && shared(s) ? [{ key: 'share', label: '共有人', blocks: shareBlocks(ui) }] : []),
    ...(sale ? [{ key: 'past', label: '經過', count: log.length, blocks: [log.length ? ({ kind: 'past', items: log } as const) : ({ kind: 'empty', text: '還沒有紀錄。' } as const)] }] : []),
  ];
}
