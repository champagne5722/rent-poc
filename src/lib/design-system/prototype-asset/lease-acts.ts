// 一件出租現在怎樣、能做什麼。流程頁和資產頁都問這裡，同一件事只有一種寫法。
import type { FieldDef } from './ui';
import { NO_END, REASONS, STILL_ENDING, creditOf, earliestEnd, endless, openEnded, planOf, settledOver, tooLate, afterDue, lateOf, shareOf, splitDay, splitsOf, staying, compCap, termLines, depositResult, markGap, myTurn, told, waitOf, R, bundleOf, currentOf, mineDue, rentTodo, startedNext, addDays, badDay, agentOf, cj, daysTo, depositState, goingOf, holderName, insideOf, keeperOf, label, leaseSkips, newId, oldOf, owedAtEnd, renewalOf, stepOf, amount, type Case, type Deposit, type Entry, type Period, type Skip, type State } from './store';
import { RIGHTS, askNow, askStatus, askTurn, handAct } from './confirm-acts';
import { consentNow, markNow, seizedNow, sellingLines, signLines } from './title-acts';
import { casePath, existingPath, leaseTextPath, rentPath, termsPath, yuan, PATH, type Act, type Status, type Ui } from './ui';

/* R.useOf 是規則函式，不是 React Hook */
/* eslint-disable react-hooks/rules-of-hooks */
/** 合約剩幾天以內，提醒決定要不要續約（#1471 第 19 則：到期前 60 日起）。期限清單另外看 90 天（#1586）。 */
export const SOON = 60;

/** 雙方都簽好的續約。 */
const signedNext = (s: State, c: Case): Case | undefined => {
  const n = renewalOf(s, c);
  return n?.stage === 'signed' ? n : undefined;
};
export function leaseStatus(s: State, c: Case): Status {
  const again = !!c.renewOf;
  const x = waitOf(c);
  if (s.transfer && c.stage !== 'signed' && !c.rescindedOn && !c.closedOn) return { label: '過戶時還沒簽完', tone: 'neutral' };
  if (x) return askStatus(s, x);
  // 賣掉以後，跟著房子走的合約由買方當出租人
  if (s.transfer && c.refusedOn && !c.closedOn) return { label: '買方不承接，還沒結清', tone: 'warning' };
  if (s.transfer && !['settle', 'refund', 'closed'].includes(stepOf(s, c))) return R.landlord(s, c) === R.BUYER ? { label: '出租人換成買方了', tone: 'neutral' } : { label: '等買方決定', tone: 'warning' };
  switch (stepOf(s, c)) {
    case 'finding':
      return { label: '找承租人中', tone: 'progress' };
    case 'draft':
      return { label: again ? '續約還沒送出' : '合約還沒送出', tone: 'neutral' };
    case 'signing':
      return c.byPaper ? { label: '等紙本簽好', tone: 'warning' } : { label: '等對方簽名', tone: 'progress' };
    case 'refund':
      return { label: '已解除，錢還沒退', tone: 'warning' };
    case 'settle':
      return { label: c.pursue ? '已續約，欠款還沒清' : '已搬走，還沒結清', tone: 'warning' };
    case 'closed':
      return { label: c.endedBy === '續約' ? '已續約' : c.rescindedOn ? '已解除' : c.movedIn ? '已搬走' : '沒入住，已結清', tone: 'neutral' };
    case 'owing':
      return { label: rentTodo(s, c).length ? '已續約，還有租金沒收' : '已續約，還沒結束', tone: 'warning' };
    case 'living':
      return s.today > c.to && signedNext(s, c) ? { label: `續約 ${signedNext(s, c)!.from} 開始`, tone: 'success' } : staying(s, c) ? { label: '租期滿了，對方還住著', tone: 'warning' } : s.today > R.tenancyEnd(s, c) ? { label: '租期過了還沒搬', tone: 'error' } : c.leaveDate ? { label: `住到 ${c.leaveDate}`, tone: 'warning' } : endless(s, c) ? { label: '出租中，沒有期限', tone: 'success' } : { label: '出租中', tone: 'success' };
    default:
      return again ? { label: '續約簽好了，還沒開始', tone: 'warning' } : { label: '已簽約，還沒入住', tone: 'warning' };
  }
}

const dateField = (id: string, name: string): FieldDef => ({ id, label: name, kind: 'date' });
/** 過戶那一期的租金怎麼和買方分：已經收到的。 */
export const splitNote = (s: State, x: ReturnType<typeof splitsOf>[number]) => `這一期房租 ${yuan(x.paid)}已經收了。依${s.transfer.handover ? '交屋日' : '過戶那天'} ${splitDay(s)} 按天分：你留 ${yuan(x.paid - x.given - x.left)}，交給買方 ${yuan(x.left)}（${x.theirs} 天／${x.total} 天）。買賣合約另有約定時，請改成約定的金額`;
/** 還沒收到的這幾期，收到之後哪些是你的。跨過交屋日的那一期照天數算，不寫成全額是你的。 */
export function unpaidNote(s: State, c: Case, list: Period[]): string {
  const cut = list.map((p) => ({ p, x: shareOf(s, c, p) })).filter((o) => o.x);
  const which = (p: Period) => (list.length > 1 ? `${p.from.slice(0, 7)} 這一期，` : '');
  const each = cut.map(({ p, x }) => (x!.mine ? `${which(p)}收齊後你留 ${yuan(x!.mine)}，交給買方 ${yuan(x!.buyer)}（${x!.theirs} 天／${x!.total} 天）` : `${p.from.slice(0, 7)} 這一期全部算買方的，收齊後要把 ${yuan(x!.buyer)}交給買方`));
  const day = cut.length ? [`${s.transfer.handover ? '交屋日' : '過戶那天'} ${splitDay(s)} 起的租金算買方的`] : [];
  return [...(cut.length < list.length ? [cut.length ? '更早的幾期是你的' : '這筆是你的'] : []), ...each, ...day].join('。');
}
/** 收下這一筆之後，要多交給買方多少。 */
const forBuyer = (s: State, c: Case, p: Period, got: number): number => {
  const x = shareOf(s, c, p);
  if (!x) return 0;
  const part = (paid: number) => Math.round((Math.min(paid, p.amount) * x.theirs) / x.total);
  return part(p.paid + got) - part(p.paid);
};
const notFuture = (s: State, v: string) => (v > s.today ? `今天是 ${s.today}，還沒到這一天。請填真的發生的日期。` : '');
export const dayCheck = (s: State) => (v: Record<string, string>) => ({ date: notFuture(s, v.date) });

/** 一件出租的所有動作。 */
export function leaseActs(ui: Ui, c: Case) {
  const { s, act } = ui;
  const where = label(s, c.units);
  const who = c.who as string;
  const id = c.id as string;
  const dep = depositState(s, c);
  const terms = [...(c.from ? termLines(c) : []), ...(c.email ? [`寄到：${c.email}`] : [])];
  // 搬走之後，沒結束的上一份也在這裡一起記
  const due = (c.movedOut ? bundleOf(s, c) : [c]).flatMap((x) => mineDue(s, x).map((p) => ({ ...p, id: x.id as string, value: `${x.id}|${p.key}` })));
  /** 真的欠的：過了要付的日子還沒付。 */
  const late = lateOf(s, due);
  /** 期滿之後、還沒決定要不要續租時，對方付來的錢。 */
  const after = afterDue(s, c);
  /** 押金在這一份或還沒結束的上一份，結清時一起退。 */
  const held = dep.held + dep.before.reduce((t, d) => t + d.amount, 0);
  const find = (): Act => ({
    label: '找下一位承租人',
    ask: () => ({ title: cj(`開始找${where}的下一位承租人？`), text: cj(who && !c.movedOut ? `${who}搬走以前，可以先找人、先簽約。${c.to === NO_END ? '新的合約要等他搬走才能開始。' : `新的合約要從 ${addDays(c.to, 1)} 起。`}` : '找到之後再填合約。'), lines: sellingLines(s), ok: '開始找', go: () => act([{ type: 'arrange', kind: 'lease', units: c.units, id: newId(s) }], cj(`開始找${where}的下一位承租人。`), rentPath(newId(s))) }),
  });
  /** 結清，或結清之後修正金額。修正時狀態不回頭，原本的帳都留著。 */
  const settleAct = (fix: boolean): Act => ({
    label: fix ? '修正結清的金額' : c.refusedOn ? `和${who}結清` : held ? '退押金並結清' : '結清',
    ask: () => {
      const old = fix ? depositResult(s, c)! : null;
      const all = old ? old.total : held;
      // 多收的租金先抵還沒付的，剩下的退（民法第 454 條、第 179 條）
      const plan = planOf(s, c);
      const over = plan.overLeft + (old ? settledOver(s, c) : 0);
      const owed = (old ? owedAtEnd(s, c) : plan.owedLeft) + (old?.rent ?? 0);
      const overstay = old || R.agreed(s, c) ? 0 : due.filter((p) => p.after).reduce((t, p) => t + p.left, 0);
      const how = plan.list.map((x) => (x.credit ? `多付先存著的 ${yuan(x.amount)}` : `${x.label} 多收 ${yuan(x.amount)}（${x.how}）`)).join('、');
      const left = (v: Record<string, string>) => all - (amount(v.rentPart) || 0) - (amount(v.fixPart) || 0) + (over ? amount(v.overBack) || 0 : 0);
      return {
        title: fix ? '修正結清的金額' : held ? '退押金並結清' : '結清這份合約',
        text: old ? `押金 ${yuan(all)}，原本記的是退還 ${yuan(old.back)}。原本的紀錄會留著，再加上正確的。這份合約仍是結清。` : [c.refusedOn && `買方不承接，所以由你和${who}說好怎麼結束，把錢退清。`, held && `押金 ${yuan(held)}。`, how && `租金收過頭了，要退：${how}。${plan.swap ? `先抵沒付的租金 ${yuan(plan.swap)}。` : ''}`, owed && `還有 ${yuan(owed)}租金沒收。`, overstay && `其中 ${yuan(overstay)}是租期滿之後住的，可能算租金，也可能算沒搬走的賠償。`, !held && !owed && !how && '租金都收齊了，沒有押金要退。'].filter(Boolean).join(''),
        fields: [
          ...(owed && all ? [{ id: 'rentPart', label: '從押金抵租金（元）', kind: 'money', zero: true, half: true } as FieldDef] : []),
          // 從來沒有住進去的，沒有東西要修
          ...(all && c.movedIn
            ? [
                { id: 'fixPart', label: '扣修理費（元）', kind: 'money', zero: true, half: true } as FieldDef,
                { id: 'why', label: '修理什麼', kind: 'text', placeholder: '例如：補牆壁的洞', show: (v) => amount(v.fixPart) > 0 } as FieldDef,
              ]
            : []),
          ...(over
            ? [
                { id: 'overBack', label: '退還多收的租金（元）', kind: 'money', zero: true, hint: `照天數算是 ${yuan(over)}，搬走那天算承租人的。說好別的金額就改這裡。` } as FieldDef,
                { id: 'overWhy', label: '為什麼不照天數退', kind: 'text', placeholder: '例如：說好補貼找人的空檔', show: (v) => (amount(v.overBack) || 0) < over } as FieldDef,
              ]
            : []),
          ...(c.refusedOn ? [{ id: 'comp', label: `另外補償${who}多少（元）`, kind: 'money', zero: true, optional: true } as FieldDef] : []),
          { id: 'owedWhy', label: '租金沒收齊，為什麼先結清', kind: 'text', placeholder: '例如：說好不收了', show: (v) => owed > (all ? amount(v.rentPart) || 0 : 0) } as FieldDef,
          { ...dateField('date', all || over ? '哪一天退還' : '哪一天結清'), hint: all || over || c.refusedOn ? (v) => (left(v) >= 0 ? `要還給${who} ${yuan(left(v) + (amount(v.comp) || 0))}${amount(v.comp) ? `，含另外補償 ${yuan(amount(v.comp))}` : ''}` : undefined) : undefined },
        ],
        init: { date: s.today, overBack: String(old ? settledOver(s, c) : over), rentPart: String(old ? old.rent : Math.min(owed, held)), fixPart: String(old?.fix ?? 0), why: old ? (c.fixWhy ?? '') : '', owedWhy: old ? (c.owedWhy ?? '') : '' },
        check: (v) => ({ date: badDay.settle(s, c, v.date), overBack: over && amount(v.overBack) > over ? `多收的只有 ${yuan(over)}。` : '', fixPart: (amount(v.rentPart) || 0) + (amount(v.fixPart) || 0) > all ? `押金只有 ${yuan(all)}，不能扣超過。` : '', rentPart: (amount(v.rentPart) || 0) > owed ? `只有 ${yuan(owed)}租金沒收。` : '' }),
        law: [...(over ? (['early'] as const) : []), ...(all ? (['deposit'] as const) : [])],
        ok: fix ? '修正' : held ? '記下退還並結清' : '結清',
        go: (v) => act([{ type: fix ? 'fixSettle' : 'settle', id, date: v.date, rentPart: all && owed ? amount(v.rentPart) : 0, fixPart: all && c.movedIn ? amount(v.fixPart) : 0, why: v.why, owedWhy: v.owedWhy, ...(over ? { overBack: amount(v.overBack), overWhy: v.overWhy } : {}), ...(c.refusedOn ? { comp: amount(v.comp) || 0 } : {}) }], fix ? `修正好了，還給${who}的是 ${yuan(left(v))}。` : held || over || amount(v.comp) ? `還給${who} ${yuan(left(v) + (amount(v.comp) || 0))}${amount(v.comp) ? `，含另外補償 ${yuan(amount(v.comp))}` : ''}。這份合約結清了。` : '這份合約結清了。'),
      };
    },
  });
  const cap = c.stage === 'signed' && !c.movedIn ? compCap(s, c) : { max: 0, why: '' };
  return {
    fill: { label: c.renewOf ? '填寫續約' : '填寫合約', href: termsPath(c) } as Act,
    edit: { label: c.renewOf ? '修改續約' : '修改合約', href: termsPath(c) } as Act,
    drop: {
      label: c.renewOf ? '先不續約' : '先不出租',
      ask: () => ({
        title: cj(c.renewOf ? `先不和${who}續約？` : `先不出租${where}？`),
        text: cj(c.renewOf ? `這份續約會拿掉，現在的合約不變。` : `這件事會拿掉，填過的內容也會清掉。${where}現在的狀況不變。`),
        ok: c.renewOf ? '先不續約' : '先不出租',
        cancel: '繼續辦',
        go: () => act([{ type: 'drop', id }], cj(c.renewOf ? `不和${who}續約了，現在的合約不變。` : `${where}先不出租。`), c.renewOf ? rentPath(c.renewOf) : PATH.house),
      }),
    } as Act,
    paper: {
      label: c.email ? '改用紙本簽' : '印出來簽',
      ask: () => ({
        title: `印出${c.renewOf ? '續約' : '合約'}，用紙本簽？`,
        text: `${c.email ? '' : `沒有${who}的 Email，所以用紙本。`}內容會固定下來，不能直接改。印兩份，雙方都簽名，各留一份。簽好再回來上傳。`,
        lines: [...terms, ...signLines(s)],
        ok: '內容固定，去印',
        law: signLaw(s),
        go: () => act([{ type: 'sendSign', id, paper: true }], '內容固定下來了。先按「列印／下載」印出來，雙方簽好之後上傳。'),
      }),
    } as Act,
    scan: {
      label: '上傳簽好的合約',
      ask: () => ({
        title: '上傳簽好的紙本合約',
        text: `上傳後會有一個確認連結，由你自己交給${who}，平台不寄信。${who}確認是自己簽的，合約才生效。`,
        fields: [
          { id: 'file', label: '簽好的合約', kind: 'file', hint: '掃描或拍照都可以，每一頁都要。' },
          { id: 'date', label: '紙本上寫的簽名日期', kind: 'date' },
        ],
        init: { date: s.today },
        check: dayCheck(s),
        ok: '上傳',
        go: (v) => act([{ type: 'scan', id, file: v.file, date: v.date }], `上傳好了，把確認連結交給${who}。`),
      }),
    } as Act,
    send: { label: '簽名並送出', ask: () => ({ title: `簽名，並把${c.renewOf ? '續約' : '合約'}寄給${who}？`, text: '送出後，內容就不能直接改了。', lines: [...terms, ...signLines(s)], law: signLaw(s), ok: '簽名並送出', go: () => act([{ type: 'sendSign', id }], `你簽好了，已經寄給${who}。`) }) } as Act,
    pull: { label: '收回合約', ask: () => ({ title: c.byPaper ? '不簽這一份紙本了？' : `把寄給${who}的合約收回來？`, text: c.byPaper ? '印出來的那一份就作廢。你可以改內容，再印一次。' : `收回後${who}就不能簽這一份。你可以改內容，再寄一次。`, ok: '收回合約', go: () => act([{ type: 'pullBack', id }], '合約收回來了，可以修改。') }) } as Act,
    collect: {
      label: c.movedIn ? '記下補收的押金' : '記下收到押金',
      ask: () => ({
        title: c.movedIn ? '記下補收的押金' : '記下收到押金',
        text: `${who}交來 ${yuan(dep.short)}，由你保管，搬走時要還。`,
        fields: [dateField('date', '哪一天收到')],
        init: { date: s.today },
        check: dayCheck(s),
        ok: '記下來',
        go: (v) => act([{ type: 'collect', id, date: v.date }], `記下收到押金 ${yuan(dep.short)}。`),
      }),
    } as Act,
    uncollect: { label: '修正：沒有收到押金', ask: () => ({ title: '沒有收到押金？', text: '原本那筆會留在現金帳，並多一筆把它抵掉。合約不變。', ok: '這一筆不算', go: () => act([{ type: 'uncollect', id }], '押金紀錄拿掉了，變回等你收押金。') }) } as Act,
    moveIn: handAct(ui, c, 'in'),
    rent: {
      label: '記下收到租金',
      name: cj(`記下收到租金：${where}`),
      ask: () => ({
        title: '記下收到租金',
        text: cj(`${where}，${who}。${due.length > 1 ? '' : `這一期是 ${due[0].from} 到 ${due[0].to}。`}記下後會自動出現在現金帳。${due.some((p) => p.after) && c.movedOut && !R.agreed(s, c) ? '租期滿之後住的那幾天，可能算租金，也可能算沒搬走的賠償。' : ''}${s.transfer && due.length === 1 && shareOf(s, c, due[0]) ? `${unpaidNote(s, c, due)}。` : ''}`),
        fields: [
          ...(due.length > 1 ? [{ id: 'period', label: '哪一期', kind: 'select', options: due.map((p) => ({ value: p.value, label: `${p.from} 到 ${p.to}，還沒收 ${yuan(p.left)}` })) } as FieldDef] : []),
          { id: 'amount', label: '收到多少（元）', kind: 'money', half: true, hint: '只收到一部分，就填收到的金額。' },
          { ...dateField('date', '哪一天收到'), half: true },
          { id: 'keep', label: '多收的怎麼辦', kind: 'checks', optional: true, options: [{ value: 'yes', label: '多的先存著', note: '不算收入。之後抵下一期，或搬走時退還' }], show: (v) => amount(v.amount) > due.find((p) => p.value === v.period)!.left },
        ],
        init: { period: due[0].value, amount: String(due[0].left), date: s.today },
        fill: (v, k) => (k === 'period' ? { ...v, amount: String(due.find((p) => p.value === v.period)!.left) } : v),
        check: (v) => {
          const p = due.find((x) => x.value === v.period)!;
          return { date: notFuture(s, v.date), amount: amount(v.amount) > p.left && !v.keep ? `這一期只剩 ${yuan(p.left)}沒收。真的多收了，請勾下面的「多的先存著」。` : '' };
        },
        ok: '記下來',
        go: (v) => act([{ type: 'rent', id: v.period.split('|')[0], period: v.period.split('|')[1], date: v.date, amount: amount(v.amount), keep: !!v.keep }], `記下收到${who}的租金 ${yuan(amount(v.amount))}。${forBuyer(s, c, due.find((p) => p.value === v.period)!, amount(v.amount)) ? `其中 ${yuan(forBuyer(s, c, due.find((p) => p.value === v.period)!, amount(v.amount)))}要交給買方，列在交接清單。` : ''}`),
      }),
    } as Act,
    /* 租期滿了還沒決定，對方付了錢：先說後果，選了是哪一種才記（民法第 451 條） */
    take: {
      label: '記下收到期滿後的錢',
      name: cj(`記下收到期滿後的錢：${where}`),
      ask: () => ({
        title: '收下期滿後的錢，先想清楚',
        text: `合約到 ${c.to} 就滿了，你還沒說要不要續租。照收租金，可能變成沒有期限的合約，之後要收回房子，就要有法律列的理由。`,
        fields: [
          {
            id: 'as',
            label: '這筆錢是什麼',
            kind: 'radio',
            missing: '還沒選這筆錢是什麼。',
            options: [
              { value: 'rent', label: `租金，讓${who}繼續租`, note: '我知道可能變成沒有期限的合約' },
              { value: 'stay', label: '沒搬走的賠償，不是續租', note: `只記這筆錢。不想續租，還是要馬上告訴${who}` },
            ],
          },
          ...(after.length > 1 ? [{ id: 'period', label: '哪一期', kind: 'select', options: after.map((p) => ({ value: p.key, label: `${p.from} 到 ${p.to}，還沒收 ${yuan(p.left)}` })) } as FieldDef] : []),
          { id: 'amount', label: '收到多少（元）', kind: 'money', half: true },
          { ...dateField('date', '哪一天收到'), half: true },
        ],
        init: { period: after[0].key, amount: String(after[0].left), date: s.today },
        fill: (v, k) => (k === 'period' ? { ...v, amount: String(after.find((p) => p.key === v.period)!.left) } : v),
        check: (v): Record<string, string> => ({ date: notFuture(s, v.date), amount: amount(v.amount) > after.find((p) => p.key === v.period)!.left ? `這一期只剩 ${yuan(after.find((p) => p.key === v.period)!.left)}沒收。` : '' }),
        law: ['roll'],
        ok: '記下來',
        go: (v) => act([{ type: 'rent', id, period: v.period, date: v.date, amount: amount(v.amount), as: v.as }], v.as === 'rent' ? `記下收到${who}的租金 ${yuan(amount(v.amount))}。這份合約可能變成沒有期限的了。` : `記下收到 ${yuan(amount(v.amount))}，當作沒搬走的賠償。要不要續租，還是要決定。`),
      }),
    } as Act,
    useCredit: {
      label: '用多付的抵',
      name: cj(`用多付的抵：${where}`),
      ask: () => ({ title: '用之前多付的租金抵這一期？', text: `${who}多付、先存著的有 ${yuan(creditOf(s, c))}。會先抵 ${due[0].from.slice(0, 7)} 那一期。`, ok: '抵掉', go: () => act([{ type: 'useCredit', id: due[0].id, period: due[0].key }], `用多付的租金抵了 ${due[0].from.slice(0, 7)}。`) }),
    } as Act,
    remind: {
      label: '記下催過了',
      name: cj(`記下催過了：${where}`),
      ask: () => ({
        title: `記下催過${who}付租金`,
        text: `還欠 ${yuan(late.reduce((t, p) => t + p.left, 0))}。催的時候寫清楚欠多少、哪天以前要付，並留下看得到日期的紀錄。`,
        fields: [
          { id: 'how', label: '怎麼催的', kind: 'select', half: true, options: ['傳訊息', '打電話', '當面說', '存證信函'].map((x) => ({ value: x, label: x })) },
          { ...dateField('date', '哪一天催的'), half: true },
          { id: 'by', label: '請對方哪天以前付', kind: 'date', optional: true },
        ],
        init: { how: '傳訊息', date: s.today },
        check: (v) => ({ date: notFuture(s, v.date), by: v.by && v.by < v.date ? '不能比催的那天早。' : '' }),
        law: ['end'],
        ok: '記下來',
        go: (v) => act([{ type: 'remind', id: c.movedOut ? id : late[0].id, how: v.how, date: v.date, by: v.by }], `記下 ${v.date} 催過${who}了。`),
      }),
    } as Act,
    /* 續約了、上一份還有逾期的租金：除了收到，還有三條路 */
    offset: {
      label: '用押金抵',
      ask: () => {
        const owed = owedAtEnd(s, c);
        const use = Math.min(owed, held);
        return {
          title: '用押金抵上一份欠的租金？',
          text: `欠 ${yuan(owed)}，押金有 ${yuan(held)}。抵掉 ${yuan(use)} 之後，剩下的 ${yuan(held - use)}轉到續約，再向${who}補收押金的差額。先和${who}說一聲。`,
          fields: [dateField('date', '哪一天抵')],
          init: { date: s.today },
          check: dayCheck(s),
          law: ['deposit'],
          ok: '用押金抵',
          go: (v) => act([{ type: 'offset', id, date: v.date }], `用押金抵了租金 ${yuan(use)}。`),
        };
      },
    } as Act,
    waive: {
      label: '不向對方收了',
      ask: () => ({ title: `不收${who}欠的 ${yuan(owedAtEnd(s, c))}？`, text: `按下去就是你決定不收，之後不能反悔，也不能再向${who}要這筆錢。${c.email ? `會寄信告訴${who}。` : ''}`, law: ['waive'], ok: '不收了', go: () => act([{ type: 'waive', id }], `不向${who}收這筆租金了。`) }),
    } as Act,
    pursue: {
      label: '先結束，之後再追',
      ask: () => ({ title: '先結束上一份合約，之後再追欠款？', text: `押金 ${yuan(held)}整筆留在上一份，不會轉到續約，續約要另外收押金。欠的 ${yuan(owedAtEnd(s, c))}照樣列著，之後還是能收、用押金抵、決定不收，或把押金退掉。租金過了五年沒有要，對方可以不付。`, law: ['waive'], ok: '先結束上一份', go: () => act([{ type: 'pursue', id }], '上一份先結束了，欠的租金還列在這裡。') }),
    } as Act,
    text: { label: '看合約全文', name: cj(`看合約全文：${where}`), href: leaseTextPath(id) } as Act,
    unrefuse: { label: '修正：買方還沒決定', ask: () => ({ title: '拿掉「買方不承接」的紀錄？', text: '會變回等買方決定。', ok: '拿掉紀錄', go: () => act([{ type: 'unrefuse', id }], '變回等買方決定。') }) } as Act,
    refundExcess: {
      label: '記下退還押金差額',
      ask: () => ({ title: '記下退還押金差額', text: `續約後押金變少，要還給${who} ${yuan(dep.excess)}。`, fields: [dateField('date', '哪一天退還')], init: { date: s.today }, check: dayCheck(s), ok: '記下來', go: (v) => act([{ type: 'refundExcess', id, date: v.date }], `退還${who}押金差額 ${yuan(dep.excess)}。`) }),
    } as Act,
    renew: {
      label: '續約',
      ask: () => ({ title: `和${who}續約？`, text: '接著填新的租期和租金，再寄給對方簽。簽好以前，現在的合約不變。', lines: sellingLines(s), ok: '開始續約', go: () => act([{ type: 'renew', id, newId: newId(s) }], '', termsPath({ type: 'lease', id: newId(s) })) }),
    } as Act,
    expiring: {
      label: '續約或換承租人',
      name: cj(`續約或換承租人：${where}`),
      ask: () => ({
        title: cj(`${where}合約到 ${c.to}，接下來呢？`),
        text: `先問過${who}再選。`,
        lines: sellingLines(s),
        fields: [
          {
            id: 'next',
            label: '接下來',
            kind: 'radio',
            missing: '還沒選接下來怎麼做。',
            options: [
              { value: 'renew', label: `和${who}續約`, note: '填新的租期和租金，寄給對方簽' },
              { value: 'find', label: `${who}不續租，找下一位承租人`, note: `記下住到 ${c.to}，同時開始找人` },
              { value: 'leave', label: `${who}不續租，先不找人`, note: `記下住到 ${c.to}` },
            ],
          },
        ],
        ok: '下一步',
        go: (v) =>
          v.next === 'renew'
            ? act([{ type: 'renew', id, newId: newId(s) }], '', termsPath({ type: 'lease', id: newId(s) }))
            : act([{ type: 'leave', id, date: c.to }, ...(v.next === 'find' ? [{ type: 'arrange', kind: 'lease', units: c.units, id: newId(s) }] : [])], cj(`記下${who}住到 ${c.to}。${v.next === 'find' ? '可以開始找下一位承租人了。' : ''}`), rentPath(v.next === 'find' ? newId(s) : id)),
      }),
    } as Act,
    /* 沒有期限的合約：承租人隨時能說要走；你要收回，得有法律列的理由，並提前通知 */
    end: {
      label: '結束合約',
      ask: () => ({
        title: cj(`結束${where}${who}的合約`),
        text: '這份合約沒有到期日。你要收回房子，需要法律列的理由，例如自己要住、重建、租金逾期兩個月以上，而且要提前通知。',
        fields: [
          {
            id: 'by',
            label: '是誰要結束',
            kind: 'radio',
            missing: '還沒選是誰要結束。',
            options: [
              { value: 'tenant', label: `${who}說要搬`, note: '承租人隨時能說要搬，不用理由' },
              { value: 'both', label: '雙方說好', note: '最好留下訊息或紙本' },
              { value: 'owner', label: '你要收回房子', note: '要有理由，也要提前通知' },
            ],
          },
          { id: 'reason', label: '為什麼要收回', kind: 'radio', missing: '還沒選理由。沒有這幾種理由，要和承租人說好才能結束。', options: REASONS, show: (v) => v.by === 'owner' },
          { ...dateField('date', '最後一天'), hint: (v) => (v.by === 'owner' ? `最早 ${earliestEnd(s, v.reason)}，而且要落在月底。` : undefined) },
          { id: 'file', label: '通知或同意的紀錄', kind: 'file', optional: true },
        ],
        fill: (v, k) => ((k === 'reason' || k === 'by') && v.by === 'owner' ? { ...v, date: earliestEnd(s, v.reason) } : v),
        check: (v): Record<string, string> => ({ date: v.date < s.today ? `最後一天不能早於今天 ${s.today}。` : v.by === 'owner' && v.date < earliestEnd(s, v.reason) ? `最早只能到 ${earliestEnd(s, v.reason)}。` : '' }),
        law: ['end', 'roll'],
        ok: '記下來',
        go: (v) => act([{ type: 'leave', id, date: v.date, by: v.by, reason: v.reason, file: v.file }], `記下${who}住到 ${v.date}。${v.by === 'owner' ? '通知要真的送到對方手上才算。' : ''}`),
      }),
    } as Act,
    leave: {
      label: '承租人要搬走',
      ask: () => ({
        title: `${who}要搬走`,
        text: '記下最後一天。搬走當天再回來點交。',
        fields: [
          {
            id: 'why',
            label: '為什麼搬',
            kind: 'radio',
            options: [
              { value: 'end', label: '合約到期，不續租', note: `住到 ${c.to}` },
              { value: 'early', label: '雙方說好提早搬', note: '要兩邊都同意。這裡先寫成你自己記的，對方還沒確認' },
            ],
          },
          { ...dateField('date', '最後一天'), show: (v) => v.why === 'early' },
          { id: 'file', label: '說好的紀錄', kind: 'file', optional: true, hint: '例如對話截圖、雙方簽名的紙。', show: (v) => v.why === 'early' },
        ],
        check: (v): Record<string, string> => (v.why !== 'early' ? {} : { date: v.date < s.today ? `最後一天不能早於今天 ${s.today}。` : v.date > c.to ? `合約只到 ${c.to}。要住更久請用續約。` : '' }),
        ok: '記下來',
        go: (v) => act([{ type: 'leave', id, date: v.why === 'early' ? v.date : c.to, file: v.why === 'early' ? v.file : undefined }], `記下${who}住到 ${v.why === 'early' ? v.date : c.to}。`),
      }),
    } as Act,
    unleave: {
      label: '承租人不搬了',
      ask: () => ({
        title: `${who}不搬了`,
        text: `現在記的是住到 ${c.leaveDate}。`,
        fields: [
          {
            id: 'how',
            label: '是哪一種',
            kind: 'radio',
            missing: '還沒選是哪一種。',
            options: [
              { value: 'wrong', label: '記錯了，也還沒通知過對方', note: '直接拿掉這筆紀錄', off: told(c) ? `已經通知過${who}，要對方同意` : undefined },
              { value: 'told', label: `說好要搬，現在改成不搬，寄信請${who}同意`, note: '對方同意才算數', off: !c.email ? '沒有對方的 Email' : c.leaveDate <= s.today ? '今天就是最後一天，來不及寄信' : undefined },
              { value: 'paper', label: '說好要搬，現在改成不搬，雙方簽了紙本', note: '放上簽好的那一張，馬上算數' },
            ],
          },
          { id: 'why', label: '哪裡記錯', kind: 'text', placeholder: '例如：記成別的承租人', show: (v) => v.how === 'wrong' },
          { id: 'file', label: '雙方簽好的紙本', kind: 'file', show: (v) => v.how === 'paper' },
        ],
        ok: '送出',
        go: (v) => act([{ type: 'unleave', id, ...(v.how === 'told' ? { told: true } : v.how === 'paper' ? { file: v.file } : { why: v.why }) }], v.how === 'told' ? `已經請${who}同意。同意以前，仍照原本的日子搬。` : `拿掉了，${who}照原本的合約${c.to === NO_END || c.to < s.today ? '繼續住' : `住到 ${c.to}`}。`),
      }),
    } as Act,
    /* 租期滿了，對方還住著：先由你決定，不替你下結論 */
    decide: {
      label: '決定要不要續租',
      name: cj(`決定要不要續租：${where}`),
      ask: () => ({
        title: cj(`${where}租期滿了，${who}還住著。要續租嗎？`),
        text: '不想續租，要馬上明白告訴對方。太晚說，或照收租金，可能變成沒有期限的合約，之後要收回房子，就要有法律列的理由。',
        lines: sellingLines(s),
        fields: [
          {
            id: 'next',
            label: '你的決定',
            kind: 'radio',
            missing: '還沒選要怎麼做。',
            options: [
              { value: 'renew', label: `和${who}續租`, note: '填新的租期和租金，請對方簽', off: goingOf(s, c.units[0]) ? '已經在找下一位承租人' : undefined },
              { value: 'ask', label: `已經請${who}搬走`, note: '通知要真的送到對方手上，並留下看得到日期的紀錄' },
              { value: 'later', label: '先不決定', note: '這件事會一直列在要處理的事。拖得越久，越可能變成沒有期限的合約' },
            ],
          },
          { ...dateField('date', '哪一天通知'), show: (v) => v.next === 'ask' },
          { id: 'file', label: '通知的照片或檔案', kind: 'file', optional: true, show: (v) => v.next === 'ask' },
        ],
        init: { date: s.today },
        check: (v): Record<string, string> => (v.next === 'ask' ? { date: notFuture(s, v.date) || tooLate(s, c, v.date) } : {}),
        law: ['roll'],
        ok: (v) => ({ renew: '去填續約', ask: '記下來', later: '先不決定' })[v.next] ?? '下一步',
        go: (v) => (v.next === 'renew' ? act([{ type: 'renew', id, newId: newId(s) }], '', termsPath({ type: 'lease', id: newId(s) })) : v.next === 'ask' ? act([{ type: 'ask', id, date: v.date, file: v.file }], `記下 ${v.date} 請${who}搬走。`) : act([{ type: 'later', id }], `先不決定。${who}還住著，別忘了回來選。`)),
      }),
    } as Act,
    asked: {
      label: '記下已請承租人搬走',
      ask: () => ({
        title: `記下已請${who}搬走`,
        text: '租期滿了不想續租，要馬上明白告訴對方，通知也要真的送到。太晚說，或之後還照收租金，可能變成沒有期限的合約。',
        fields: [dateField('date', '哪一天通知'), { id: 'file', label: '通知的照片或檔案', kind: 'file', optional: true }],
        init: { date: s.today },
        check: (v) => ({ date: notFuture(s, v.date) || tooLate(s, c, v.date) }),
        law: ['roll'],
        ok: '記下來',
        go: (v) => act([{ type: 'ask', id, date: v.date, file: v.file }], `記下 ${v.date} 請${who}搬走。`),
      }),
    } as Act,
    moveOut: handAct(ui, c, 'out'),
    settle: settleAct(false),
    fixSettle: settleAct(true),
    unexisting: { label: '修正：這份合約填錯了', ask: () => ({ title: `拿掉${who}的合約，重新填？`, text: '這份合約、押金和合約檔案都會拿掉。', ok: '拿掉重填', go: () => act([{ type: 'unexisting', id }], cj(`${who}的合約拿掉了，請重新填。`), existingPath(c.units[0])) }) } as Act,
    find: find(),
    rescind: {
      label: '不租了，解除合約',
      ask: () => ({
        title: `和${who}解除合約`,
        text: `租期還沒開始，${who}同意之後才解除。收過的押金 ${yuan(dep.held)}全部退還，有補償才增減。${RIGHTS}`,
        fields: [
          { id: 'why', label: '為什麼', kind: 'text', placeholder: '例如：承租人臨時換工作', hint: '對方看得到。不要寫身分證字號、電話這類個資。' },
          {
            id: 'payer',
            label: '要不要補償',
            kind: 'select',
            options: [
              { value: 'none', label: '都不用補償' },
              { value: 'owner', label: `你補償${who}`, off: cap.max ? undefined : '現在不能要補償' },
              { value: 'tenant', label: `${who}補償你，從押金扣`, off: cap.max ? undefined : '現在不能要補償' },
            ],
            hint: cap.max ? undefined : `${cap.why}不能要補償。`,
          },
          { id: 'comp', label: '補償多少（元）', kind: 'money', hint: cap.max ? `${cap.why}最多一個月租金，${yuan(cap.max)}。` : undefined, show: (v) => v.payer === 'owner' || v.payer === 'tenant' },
        ],
        init: { payer: 'none' },
        check: (v): Record<string, string> => ({ why: v.why.length > 200 ? '最多 200 個字。' : '', comp: v.payer === 'none' ? '' : amount(v.comp) > cap.max ? `補償最多一個月租金，也就是 ${yuan(cap.max)}。` : v.payer === 'tenant' && amount(v.comp) > dep.held ? (dep.held ? `押金只有 ${yuan(dep.held)}，不能扣超過。` : '還沒收押金，沒有錢可以扣。') : '' }),
        ok: c.email ? `寄給${who}同意` : '寫好，用紙本簽',
        go: (v) => act([{ type: 'rescind', id, why: v.why, payer: v.payer === 'tenant' ? 'tenant' : 'owner', comp: v.payer === 'none' ? 0 : amount(v.comp) }], c.email ? `已經請${who}同意解除。同意以前，合約照舊。` : `內容寫好了，請${who}在紙本簽名。簽好以前，合約照舊。`),
      }),
    } as Act,
    rescindRefund: {
      label: '記下退還',
      ask: () => ({ title: '記下退還', text: `要還給${who} ${yuan(c.rescind?.refund ?? 0)}。`, fields: [dateField('date', '哪一天退還')], init: { date: s.today }, check: dayCheck(s), ok: '記下來', go: (v) => act([{ type: 'rescindRefund', id, date: v.date }], `退還${who} ${yuan(c.rescind.refund)}，這件事辦完了。`) }),
    } as Act,
  };
}
/** 押金在業者手上，記下業者交來。 */
export const depositBack = (ui: Ui, d: Deposit, m?: Case): Act => {
  const who = holderName(ui.s, d);
  const mandate = m ?? keeperOf(ui.s, d);
  return {
    label: '記下業者交來押金',
    name: cj(`記下業者交來押金：${label(ui.s, d.units)}`),
    ask: () => ({ title: `${who}把押金交給你了？`, text: cj(`${label(ui.s, d.units)}押金 ${yuan(d.amount)}，之後由你保管。`), ok: '記下來', go: () => ui.act([{ type: 'depositBack', dep: d.id }, ...(mandate ? [{ type: 'back', id: mandate.id, key: 'deposit' }] : [])], `記下${who}交來押金 ${yuan(d.amount)}。`) }),
  };
};

const sumOf = (list: { amount: number }[]) => list.reduce((t, d) => t + d.amount, 0);
/** 簽合約那一刻要提醒的，依據哪幾條。 */
const signLaw = (s: State) => [...(s.title?.limits.some((x: { kind: string }) => x.kind === 'mortgage') ? (['mortgage'] as const) : []), 'deposit' as const];
/** 欠多少、晚了幾天。收了一部分也一樣算欠；今天才到期的不算欠，另外寫。 */
const rentHead = (s: State, due: { due: string; left: number }[]) => {
  const late = lateOf(s, due);
  const now = due.filter((p) => !late.includes(p));
  const all = (list: { left: number }[]) => yuan(list.reduce((t, p) => t + p.left, 0));
  const days = late.length ? -daysTo(s, late[0].due) : 0;
  const today = now.length ? `今天要收 ${now[0].due.slice(0, 7)} 的租金 ${all(now)}` : '';
  return [late.length > 1 ? `欠 ${late.length} 期租金，共 ${all(late)}，最早的晚了 ${days} 天` : late.length ? `欠 ${late[0].due.slice(0, 7)} 的租金 ${all(late)}，晚了 ${days} 天` : '', today].filter(Boolean).join('，');
};
/** 催過幾次；欠到能依法結束合約時，說一聲。 */
function lateText(s: State, c: Case, owed: number, held: number): string {
  const last = (c.reminds ?? []).at(-1);
  if (!last) return '';
  const heavy = owed - held >= c.rent * 2 && last.by && last.by < s.today;
  return `催過 ${c.reminds.length} 次，最近是 ${last.on}${last.by ? `，請對方 ${last.by} 以前付` : ''}。${heavy ? '扣掉押金還欠兩個月以上，催的期限也過了，可以依法結束合約。' : ''}`;
}
export interface Now {
  headline: string;
  detail: string;
  main?: Act | null;
  second?: Act[];
  more?: Act[];
  skip?: Skip | null;
  skips?: Skip[];
  /** 同一份合約還有別的事，急的在前。 */
  others?: Matter[];
}
/** 住著的時候要處理的一件事。rank 越小越急：0 過了期限，1 過期沒記的租金，2 今天要做，4 快到期；3 留給空著的單位。 */
export interface Matter extends Now {
  kind: 'check' | 'rent' | 'excess' | 'short' | 'over' | 'leave' | 'soon';
  rank: number;
  day: string;
}
/** 這一件現在該做什麼。資產頁的「要處理的事」與流程頁的上半部是同一份。 */
export function leaseNow(ui: Ui, c: Case): Now {
  const { s } = ui;
  const a = leaseActs(ui, c);
  const step = stepOf(s, c);
  const where = label(s, c.units);
  const agent = agentOf(s, c);
  const dep = depositState(s, c);
  const skips = leaseSkips(s, c);
  const wait = waitOf(c);
  const again = !!c.renewOf;
  const who = c.who;
  const old = oldOf(s, c);
  const cancel = dep.held && !again ? [a.uncollect] : [];
  const now = (headline: string, detail: string, rest: Partial<Now> = {}): Now => ({ headline: cj(headline), detail: cj(detail), ...rest });
  if (s.transfer && c.refusedOn && !c.closedOn) return dep.atAgent.length ? now(`押金還在${holderName(s, dep.atAgent[0])}`, '要先交回給你，才能退給承租人。', { main: depositBack(ui, dep.atAgent[0]), more: [a.unrefuse] }) : now(`買方不承接，和${who}說好怎麼結束`, `合約還在你和${who}之間。說好哪天結束、要不要補償，再把押金和多收的租金退清。`, { main: a.settle, more: [a.unrefuse] });
  switch (step) {
    case 'finding':
      if (seizedNow(ui, null, a.drop)) return { ...seizedNow(ui, null, a.drop)!, second: [a.fill] };
      return now('找到承租人了嗎？', '談好租金和租期之後，按「填寫合約」。還在找的話，可以先離開，之後再回來。', { main: a.fill, more: [a.drop] });
    case 'draft':
      if (!c.from) return now(`和${who}談好新的條件了嗎？`, '填好租期和租金，再寄給對方簽。', { main: a.fill, more: [a.drop] });
      if (seizedNow(ui, a.edit, a.drop)) return seizedNow(ui, a.edit, a.drop)!;
      if (old?.leaveDate && s.today <= R.tenancyEnd(s, old)) return now('原本的合約已經記了要結束', STILL_ENDING, { main: old.leaveAsk ? { label: `看${who}回覆了沒`, href: rentPath(old.id) } : { ...leaseActs(ui, old).unleave, label: `撤回終止，請${who}同意` }, second: [a.edit], more: [a.drop] });
      if (consentNow(ui, c, a.edit, a.drop)) return consentNow(ui, c, a.edit, a.drop)!;
      if (markGap(s).length) return markNow(ui, a.edit, a.drop);
      return now(`${again ? '續約' : '合約'}寫好了，請你簽名`, `先看過下面的內容。${c.email ? `你簽名之後，會寄到 ${c.email}，請${who}簽。` : `沒有${who}的 Email，印出來用紙本簽。`}`, { main: c.email ? a.send : a.paper, second: [a.text, a.edit], more: [...(c.email ? [a.paper] : []), a.drop] });
    case 'signing':
      if (wait) return { ...askNow(ui, c, wait), second: [...(askNow(ui, c, wait).second ?? []), a.text], more: [...(askNow(ui, c, wait).more ?? []), a.pull] };
      if (c.byPaper) return now(`印出來，和${who}一起簽名`, '印兩份，雙方都簽，各留一份。簽好之後，把有簽名的那一份上傳。', { main: a.scan, second: [{ ...a.text, label: '列印／下載', name: undefined }], more: [a.pull] });
      return now(`你簽好了，等${who}簽名`, `已經寄到 ${c.email}。對方簽好後，這裡會自動變成下一步。`, { second: [a.text], more: [a.pull], skips });
    case 'deposit':
      return now(`合約簽好了，向${who}收押金`, `還要收 ${yuan(dep.short)}。收到錢之後，按「記下收到押金」。`, { main: a.collect, more: s.today < c.from ? [a.rescind] : [] });
    case 'waiting':
      return now(again ? `續約簽好了，${c.from} 開始` : `等到 ${c.from} 交屋`, again ? (old && owedAtEnd(s, old) ? `到那天會自動接上。上一份還有 ${yuan(owedAtEnd(s, old))}租金沒收，收齊之後押金才會轉過去。` : '到那天會自動接上，押金也會轉過去，你不用做什麼。') : '現在不用做什麼。到那天再回來記下入住。', { more: again ? [a.rescind] : [a.rescind, ...cancel], skips });
    case 'blocked': {
      const x = insideOf(s, c)!;
      const old = x.caseId ? s.cases.find((o: Case) => o.id === x.caseId) : null;
      return now(`${x.who}還沒搬走，${who}不能入住`, old ? `先記下${x.who}搬走，才能讓${who}入住。` : `先記下${x.who}搬走。`, { main: old ? { label: `去辦${x.who}搬走`, href: rentPath(old.id) } : lendOut(ui, x.unit, x.who), more: cancel });
    }
    case 'handover':
      if (agent) return now(`等${agent.who}帶${who}看屋況、交鑰匙`, `點交由${agent.who}辦，${who}確認之後，這裡會自動變成出租中。`, { more: cancel, skips });
      return now(`可以把${where}交給${who}了`, `一起看過屋況、交了鑰匙之後，按「記下入住」，再請${who}確認。`, { main: a.moveIn, more: cancel });
    case 'checkin':
    case 'rescinding':
      return askNow(ui, c, wait!);
    case 'refund':
      if (dep.atAgent.length) return now(`押金還在${holderName(s, dep.atAgent[0])}`, '要先交回給你，才能退給承租人。', { main: depositBack(ui, dep.atAgent[0]) });
      return now(`要退還${who} ${yuan(c.rescind.refund)}`, '合約已經解除。錢退了之後，按「記下退還」。', { main: a.rescindRefund });
    case 'owing': {
      const next = startedNext(s, c)!;
      const last = currentOf(s, c);
      const see: Act = { label: '看續約', href: casePath(next) };
      if (last.movedOut) return now(`${who}搬走了，和續約那一份一起結清`, '押金和欠的租金，在續約那一頁一起算。', { main: { label: '去結清', href: rentPath(last.id) } });
      const list = rentTodo(s, c);
      const rest = `${who}照續約住著，從 ${next.from} 開始。`;
      if (!list.length) return now('續約開始了，這一份還沒結束', `${rest}更早那一份的租金收齊之後，會一起結束。`, { second: [see] });
      return { kind: 'rent', rank: 1, day: list[0].due, ...now(rentHead(s, list), `上一份合約已經到期，還有 ${yuan(owedAtEnd(s, c))}租金沒收到。欠款不會因為續約消失。你可以${dep.held ? '用押金抵（建議）、' : ''}記下收到、不向對方收了（按了不能反悔），或先結束上一份、之後再追。`, { main: a.rent, second: [...(dep.held && !dep.atAgent.length ? [a.offset] : []), a.waive, a.pursue, see], more: lateOf(s, list).length ? [a.remind] : [] }) } as Matter;
    }
    case 'settle': {
      const taken = goingOf(s, c.units[0]) || !canFind(s, c);
      const owed = owedAtEnd(s, c);
      const held = sumOf([...dep.before, ...dep.list.filter((d) => d.held)]);
      const pay = owed ? [a.rent] : [];
      const over = planOf(s, c).overLeft;
      if (c.pursue) return now('已經續約，上一份的錢還沒清', [held && `押金 ${yuan(held)}在你手上。`, owed ? `還有 ${yuan(owed)}租金沒收。` : '租金都收齊了。', '用押金抵、收到了、不收了都可以。都處理好就結清。'].filter(Boolean).join(''), { main: a.settle, second: [...pay, ...(owed ? [a.waive] : []), { label: '看續約', href: casePath(renewalOf(s, c)!) }], more: owed ? [a.remind] : [] });
      if (dep.atAgent.length) return now(`押金還在${holderName(s, dep.atAgent[0])}`, `要先交回給你，才能退給承租人。${owed ? `還有 ${yuan(owed)}租金沒收。` : ''}`, { main: depositBack(ui, dep.atAgent[0]), second: [...pay, ...(taken ? [] : [a.find])] });
      return now(held ? `${who}搬走了，退還押金` : `${who}搬走了`, [held && `押金 ${yuan(held)}在你手上。`, owed && `還有 ${yuan(owed)}租金沒收。承租人補付就記下來${held ? '，或從押金抵' : ''}。`, over && `租金多收了 ${yuan(over)}，結清時退還。`, !held && !owed && !over && '租金都收齊了，按「結清」就辦完了。'].filter(Boolean).join(''), { main: a.settle, second: [...pay, ...(taken ? [] : [a.find])] });
    }
    case 'closed': {
      const owed = owedAtEnd(s, c);
      const why = c.owedWhy ?? s.cases.find((x: Case) => x.settledWith?.includes(c.id))?.owedWhy;
      const own = (!s.transfer || c.lateSettle) && (c.endedBy !== '續約' || c.pursue) && !c.rescindedOn && !c.refusedOn;
      return now(c.endedBy === '續約' ? `已經續約，新的一份從 ${renewalOf(s, c)?.from ?? c.closedOn} 開始` : c.rescindedOn ? '合約已經解除，錢也退清了' : c.movedIn ? `${who}搬走了，押金也處理好了` : `${who}沒有入住，合約結清了`, `${c.comp ? `押金以外，另外補償了${who} ${yuan(c.comp)}。` : ''}${owed ? `還有 ${yuan(owed)}租金沒收${why ? `。結清時寫的原因：${why}` : ''}。之後收到，還是可以記。` : why ? '結清時沒收的租金，後來收齊了。' : '這裡留著當時的紀錄。'}`, { second: [...(owed ? [a.rent] : []), ...(own && !c.pursue && canFind(s, c) ? [a.find] : [])], more: own && depositResult(s, c) ? [a.fixSettle] : [] });
    }
  }
  // 住著
  const due = rentTodo(s, c);
  const next = renewalOf(s, c);
  const signed = signedNext(s, c);
  const going = goingOf(s, c.units[0]);
  const over = s.today > c.to;
  /** 沒有期限的合約，或說好、通知了哪天結束的。 */
  const open = endless(s, c);
  /** 租期滿了，屋主還沒決定。 */
  const undecided = staying(s, c);
  const left = daysTo(s, c.to);
  const credit = creditOf(s, c);
  const links: Act[] = [...(next ? [{ label: '看續約', href: casePath(next) }] : []), ...(going ? [{ label: '看下一位承租人', href: casePath(going) }] : [])];
  const rest = { second: links, more: wait ? [] : [...(!next && !going ? [a.renew] : []), ...(!next && !c.leaveDate && !over && !open ? [a.leave] : []), ...(!next && !c.leaveDate && open ? [a.end, ...(agent ? [] : [a.moveOut])] : []), ...(c.leaveDate && !c.leaveAsk && s.today <= R.tenancyEnd(s, c) ? [a.unleave] : []), ...(!going && !next && (c.leaveDate || over) ? [a.find] : []), ...(c.paper && !next && !agent && !s.entries.some((e: Entry) => e.caseId === c.id && e.cat !== '押金' && !R.voided(s, e)) ? [a.unexisting] : [])] };
  // 錢的事和住的事各算各的，一件不會蓋掉另一件
  const matters: Matter[] = [];
  const add = (kind: Matter['kind'], rank: number, day: string, headline: string, detail: string, more: Partial<Now> = {}) => matters.push({ kind, rank, day, ...now(headline, detail, more) });
  if (wait) matters.push({ kind: 'check', rank: askTurn(s, wait) ? 2 : 5, day: wait.day ?? wait.on, ...askNow(ui, c, wait) });
  else if (over && signed) void 0; // 續約簽好了，只是還沒到開始那天
  else if (over && next) add('over', 0, c.to, `${who}的續約還在辦`, `合約到 ${c.to} 就滿了。續約簽好，租期才接得上。`, myTurn(s, next) ? { main: { label: '繼續辦續約', href: casePath(next) } } : {});
  else if (undecided) add('over', 0, c.to, `租期滿了，${who}還住著`, `合約到 ${c.to} 就滿了，你還沒說要不要續租。${c.laterOn ? `${c.laterOn} 選了先不決定。` : ''}太晚說不續租，或照收租金，可能變成沒有期限的合約。${agent ? `${agent.who}還在代收，更要早點決定。` : ''}`, { main: a.decide, second: going ? [] : [a.renew], more: [...(afterDue(s, c).length ? [a.take] : []), ...(agent ? [] : [a.moveOut])], ...(agent ? { skips } : {}) });
  else if (open) void 0; // 沒有期限的合約，照常住著
  else if (over && !openEnded(s, c)) {
    const said = `合約到 ${c.to} 就滿了。${c.asked ? `${c.asked} 已經請${who}搬走。` : `說好住到 ${c.leaveDate}。`}`;
    if (agent) add('over', 0, c.to, `租期過了，${who}還沒搬`, `${said}點交由${agent.who}辦。`, { main: c.asked ? null : a.asked, skips });
    else add('over', 0, c.to, `租期過了，${who}還沒搬`, said, { main: a.moveOut, ...(c.asked ? { more: [{ ...a.asked, label: '再記一次通知' }] } : { second: [a.asked] }) });
  } else if (c.leaveDate && c.leaveDate <= s.today) {
    const late = c.leaveDate < s.today;
    if (agent) add('leave', late ? 0 : 2, c.leaveDate, `等${agent.who}和${who}點交`, `${late ? `說好住到 ${c.leaveDate}` : '今天是最後一天'}。點交由${agent.who}辦。`, { skips });
    else add('leave', late ? 0 : 2, c.leaveDate, late ? `${who}說好住到 ${c.leaveDate}，還沒記搬走` : `${who}今天搬走`, `一起看過屋況、收回鑰匙之後，按「記下搬走」，再請${who}確認。`, { main: a.moveOut });
  } else if (c.leaveDate) add('leave', 5, c.leaveDate, `${who}住到 ${c.leaveDate}`, `${c.leaveWhy}。${c.leaveBy === 'owner' ? '通知要真的送到對方手上才算。' : c.leaveWhy === '合約到期不續' ? '' : c.leaveFile ? `你自己記的，附了 ${c.leaveFile}。` : '你自己記的，對方還沒確認。'}當天再回來記下搬走。提早搬走的話，也可以先記。`, { more: agent ? [] : [a.moveOut], skips });
  else if (left <= SOON && !next && !going) add('soon', 4, c.to, `合約剩 ${left} 天`, `${who}租到 ${c.to}。先問要不要續租，才來得及找下一位。`, { main: a.expiring });
  const owedNow = lateOf(s, due).reduce((t, p) => t + p.left, 0);
  if (due.length) add('rent', due[0].due < s.today ? 1 : 2, due[0].due, rentHead(s, due), `${who}，${due[0].due} 要付 ${yuan(due[0].left)}。${lateText(s, c, owedNow, dep.held)}${agent ? `這是委託${agent.who}以前的，由你自己收。` : ''}收到之後記下來。`, { main: a.rent, second: [...(credit ? [a.useCredit] : []), ...(due[0].due < s.today ? [a.remind] : [])] });
  if (dep.excess) add('excess', 2, s.today, `要退還${who}押金差額 ${yuan(dep.excess)}`, '續約後押金變少，多出來的要還給承租人。', { main: dep.atAgent.length ? depositBack(ui, dep.atAgent[0]) : a.refundExcess });
  if (dep.short) add('short', 2, s.today, `向${who}補收押金 ${yuan(dep.short)}`, `約定的押金是 ${yuan(c.deposit)}，現在有 ${yuan(dep.proper)}。`, { main: a.collect });
  matters.sort((x, y) => x.rank - y.rank || (x.day < y.day ? -1 : 1));
  const [first, ...others] = matters;
  if (!first && over && signed) return now(`${who}住在${where}`, `上一份租到 ${c.to}，續約 ${signed.from} 開始。中間照原本的租金算。`, rest);
  if (!first && open) return now(`${who}住在${where}，沒有期限`, `這份合約沒有到期日。你要收回房子，需要法律列的理由，例如自己要住、重建、租金逾期兩個月以上，而且要提前通知。${agent ? `${agent.who}收租、修繕和點交。` : ''}`, rest);
  if (!first) return now(`${who}住在${where}`, `租到 ${c.to}，還有 ${left} 天。${agent ? `${agent.who}收租、修繕和點交，你不用做什麼。` : ''}`, rest);
  const asked = first.main?.label === '繼續辦續約';
  const more = [...rest.more.filter((x) => x !== a.renew || !undecided && first.kind !== 'soon' && !others.some((o) => o.kind === 'soon')), ...matters.flatMap((m) => m.more ?? [])];
  return { ...first, second: [...(first.second ?? []), ...(asked ? links.slice(1) : links)], more, skips: matters.find((m) => m.skips?.length)?.skips, others };
}
/** 住著的時候，每件要處理的事各一件；其他步驟只有一件。 */
export const matterList = (now: Now): Matter[] => ('kind' in now ? [now as Matter, ...(now.others ?? [])] : []);
const canFind = (s: State, c: Case) => !s.transfer && !goingOf(s, c.units[0]) && ['empty', 'none', 'leased', 'overdue'].includes(R.useOf(s, c.units[0]).kind) && !s.cases.some((x: Case) => x !== c && x.type === 'lease' && x.movedIn && !x.movedOut && !startedNext(s, x) && x.units.includes(c.units[0]));
/** 自己住或借用的人搬走，單位空出來。 */
export const leaveUnit = (ui: Ui, unit: string, act: { label: string; name?: string; ok?: string; title: string; text: string }): Act => ({
  label: act.label,
  name: act.name,
  ask: () => ({
    title: act.title,
    text: act.text,
    fields: [dateField('date', '哪一天搬走')],
    init: { date: ui.s.today },
    check: (v) => ({ date: badDay.leaveUse(ui.s, unit, v.date) }),
    ok: act.ok ?? act.label,
    go: (v) => ui.act([{ type: ui.s.transfer ? 'vacated' : 'use', unit, kind: 'empty', from: v.date, date: v.date }], cj(ui.s.transfer ? `${label(ui.s, [unit])}搬空了，可以交給買方。` : `${label(ui.s, [unit])}從 ${v.date} 起沒有人用。`)),
  }),
});
export const lendOut = (ui: Ui, unit: string, who: string): Act => leaveUnit(ui, unit, { label: `記下${who}搬走`, ok: '記下搬走', title: `${who}已經搬走了？`, text: cj(`從那天起，${label(ui.s, [unit])}會寫成沒有人用。借用的紀錄會留著。`) });
