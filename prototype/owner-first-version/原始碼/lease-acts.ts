// 一件出租現在怎樣、能做什麼。流程頁和資產頁都問這裡，同一件事只有一種寫法。
import type { FieldDef } from './form';
import { MY_TURN, R, bundleOf, currentOf, mineDue, rentTodo, startedNext, addDays, badDay, whyNot, agentOf, cj, daysTo, depositState, goingOf, holderName, insideOf, keeperOf, label, leaseSkip, newId, oldOf, owedAtEnd, renewalOf, stepOf, amount, type Case, type Deposit, type Entry, type Skip, type State } from './store';
import { consentNow, signLines } from './title-acts';
import { casePath, existingPath, rentPath, termsPath, yuan, PATH, type Act, type Status, type Ui } from './ui';

/* R.useOf 是規則函式，不是 React Hook */
/* eslint-disable react-hooks/rules-of-hooks */
/** 租約剩幾天以內算快到期。系統現有的規則是 60 天。 */
export const SOON = 60;

/** 雙方都簽好的續約。 */
const signedNext = (s: State, c: Case): Case | undefined => {
  const n = renewalOf(s, c);
  return n?.stage === 'signed' ? n : undefined;
};
export function leaseStatus(s: State, c: Case): Status {
  const again = !!c.renewOf;
  // 賣掉以後，跟著房子走的租約由買方當房東
  if (s.transfer && !['settle', 'refund', 'closed'].includes(stepOf(s, c))) return R.landlord(s, c) === R.BUYER ? { label: '房東換成買方了', tone: 'neutral' } : { label: '等買方決定', tone: 'warning' };
  switch (stepOf(s, c)) {
    case 'finding':
      return { label: '找房客中', tone: 'progress' };
    case 'draft':
      return { label: again ? '續約還沒送出' : '租約還沒送出', tone: 'neutral' };
    case 'signing':
      return { label: '等對方簽名', tone: 'progress' };
    case 'rescinding':
      return { label: '等房客同意解除', tone: 'progress' };
    case 'refund':
      return { label: '已解除，錢還沒退', tone: 'warning' };
    case 'settle':
      return { label: '已搬走，還沒結清', tone: 'warning' };
    case 'closed':
      return { label: c.endedBy === '續約' ? '已續約' : c.rescindedOn ? '已解除' : '已搬走', tone: 'neutral' };
    case 'owing':
      return { label: rentTodo(s, c).length ? '已續約，還有租金沒收' : '已續約，還沒結束', tone: 'warning' };
    case 'living':
      return s.today > c.to && signedNext(s, c) ? { label: `續約 ${signedNext(s, c)!.from} 開始`, tone: 'success' } : s.today > c.to ? { label: '租期過了還沒搬', tone: 'error' } : c.leaveDate ? { label: `住到 ${c.leaveDate}`, tone: 'warning' } : { label: '出租中', tone: 'success' };
    default:
      return again ? { label: '續約簽好了，還沒開始', tone: 'warning' } : { label: '已簽約，還沒入住', tone: 'warning' };
  }
}

const dateField = (id: string, name: string): FieldDef => ({ id, label: name, kind: 'date' });
const notFuture = (s: State, v: string) => (v > s.today ? `今天是 ${s.today}，還沒到這一天。請填真的發生的日期。` : '');
export const dayCheck = (s: State) => (v: Record<string, string>) => ({ date: notFuture(s, v.date) });

/** 一件出租的所有動作。 */
export function leaseActs(ui: Ui, c: Case) {
  const { s, act } = ui;
  const where = label(s, c.units);
  const who = c.who as string;
  const id = c.id as string;
  const dep = depositState(s, c);
  const terms = [`房客：${who}`, `租期：${c.from} 到 ${c.to}`, `每月租金：${yuan(c.rent ?? 0)}`, `押金：${c.deposit ? yuan(c.deposit) : '不收'}`, ...(c.email ? [`寄到：${c.email}`] : [])];
  // 搬走之後，沒結束的上一份也在這裡一起記
  const due = (c.movedOut ? bundleOf(s, c) : [c]).flatMap((x) => mineDue(s, x).map((p) => ({ ...p, id: x.id as string, value: `${x.id}|${p.key}` })));
  /** 押金在這一份或還沒結束的上一份，結清時一起退。 */
  const held = dep.held + dep.before.reduce((t, d) => t + d.amount, 0);
  const find = (): Act => ({
    label: '找下一位房客',
    ask: () => ({ title: cj(`開始找${where}的下一位房客？`), text: cj(who && !c.movedOut ? `${who}搬走以前，可以先找人、先簽約。新的租約要從 ${addDays(c.to, 1)} 起。` : '找到之後再填租約。'), ok: '開始找', go: () => act([{ type: 'arrange', kind: 'lease', units: c.units, id: newId(s) }], cj(`開始找${where}的下一位房客。`), rentPath(newId(s))) }),
  });
  return {
    fill: { label: c.renewOf ? '填寫續約' : '填寫租約', href: termsPath(c) } as Act,
    edit: { label: c.renewOf ? '修改續約' : '修改租約', href: termsPath(c) } as Act,
    drop: {
      label: c.renewOf ? '先不續約' : '先不出租',
      ask: () => ({
        title: cj(c.renewOf ? `先不和${who}續約？` : `先不出租${where}？`),
        text: cj(c.renewOf ? `這份續約會拿掉，現在的租約不變。` : `這件事會拿掉，填過的內容也會清掉。${where}現在的狀況不變。`),
        ok: c.renewOf ? '先不續約' : '先不出租',
        cancel: '繼續辦',
        go: () => act([{ type: 'drop', id }], cj(c.renewOf ? `不和${who}續約了，現在的租約不變。` : `${where}先不出租。`), c.renewOf ? rentPath(c.renewOf) : PATH.house),
      }),
    } as Act,
    send: { label: '簽名並寄出', ask: () => ({ title: `簽名，並把${c.renewOf ? '續約' : '租約'}寄給${who}？`, text: '寄出後，內容就不能直接改了。', lines: [...terms, ...signLines(s)], ok: '簽名並寄出', go: () => act([{ type: 'sendSign', id }], `你簽好了，已經寄給${who}。`) }) } as Act,
    pull: { label: '收回租約', ask: () => ({ title: `把寄給${who}的租約收回來？`, text: `收回後${who}就不能簽這一份。你可以改內容，再寄一次。`, ok: '收回租約', go: () => act([{ type: 'pullBack', id }], '租約收回來了，可以修改。') }) } as Act,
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
    uncollect: { label: '更正：沒有收到押金', ask: () => ({ title: '取消收到押金的紀錄？', text: '原本那筆會留在現金帳，並多一筆把它抵掉。租約不變。', ok: '取消這筆紀錄', go: () => act([{ type: 'uncollect', id }], '押金紀錄取消了，變回等你收押金。') }) } as Act,
    moveIn: { label: '記下入住', ask: () => ({ title: cj(`${who}入住${where}了？`), text: '請確認屋況看過了，鑰匙也交了。', fields: [dateField('date', '哪一天入住')], init: { date: s.today }, check: (v) => ({ date: badDay.moveIn(s, c, v.date) }), ok: '記下入住', go: (v) => act([{ type: 'moveIn', id, date: v.date }], cj(`${who} ${v.date} 住進${where}。`)) }) } as Act,
    unmoveIn: { label: '更正：還沒入住', ask: () => ({ title: `取消${who}的入住紀錄？`, text: cj(`入住和點交紀錄會拿掉，${where}變回還沒入住。租約和押金不變。`), ok: '取消入住紀錄', go: () => act([{ type: 'unmoveIn', id }], '入住紀錄取消了。') }) } as Act,
    rent: {
      label: '記下收到租金',
      name: cj(`記下收到租金：${where}`),
      ask: () => ({
        title: '記下收到租金',
        text: cj(`${where}，${who}。${due.length > 1 ? '' : `這一期是 ${due[0].from} 到 ${due[0].to}。`}記下後會自動出現在現金帳。`),
        fields: [
          ...(due.length > 1 ? [{ id: 'period', label: '哪一期', kind: 'select', options: due.map((p) => ({ value: p.value, label: `${p.from} 到 ${p.to}，還沒收 ${yuan(p.left)}` })) } as FieldDef] : []),
          { id: 'amount', label: '收到多少（元）', kind: 'money', half: true, hint: '只收到一部分，就填收到的金額。' },
          { ...dateField('date', '哪一天收到'), half: true },
        ],
        init: { period: due[0].value, amount: String(due[0].left), date: s.today },
        fill: (v, k) => (k === 'period' ? { ...v, amount: String(due.find((p) => p.value === v.period)!.left) } : v),
        check: (v) => {
          const p = due.find((x) => x.value === v.period)!;
          return { date: notFuture(s, v.date), amount: amount(v.amount) > p.left ? `這一期只剩 ${yuan(p.left)}沒收。` : '' };
        },
        ok: '記下來',
        go: (v) => act([{ type: 'rent', id: v.period.split('|')[0], period: v.period.split('|')[1], date: v.date, amount: amount(v.amount) }], `記下收到${who}的租金 ${yuan(amount(v.amount))}。`),
      }),
    } as Act,
    refundExcess: {
      label: '記下退還押金差額',
      ask: () => ({ title: '記下退還押金差額', text: `續約後押金變少，要還給${who} ${yuan(dep.excess)}。`, fields: [dateField('date', '哪一天退還')], init: { date: s.today }, check: dayCheck(s), ok: '記下來', go: (v) => act([{ type: 'refundExcess', id, date: v.date }], `退還${who}押金差額 ${yuan(dep.excess)}。`) }),
    } as Act,
    renew: {
      label: '續約',
      ask: () => ({ title: `和${who}續約？`, text: '接著填新的租期和租金，再寄給對方簽。簽好以前，現在的租約不變。', ok: '開始續約', go: () => act([{ type: 'renew', id, newId: newId(s) }], '', termsPath({ type: 'lease', id: newId(s) })) }),
    } as Act,
    expiring: {
      label: '續約或換房客',
      name: cj(`續約或換房客：${where}`),
      ask: () => ({
        title: cj(`${where}租約到 ${c.to}，接下來呢？`),
        text: `先問過${who}再選。`,
        fields: [
          {
            id: 'next',
            label: '接下來',
            kind: 'radio',
            missing: '還沒選接下來怎麼做。',
            options: [
              { value: 'renew', label: `和${who}續約`, note: '填新的租期和租金，寄給對方簽' },
              { value: 'find', label: `${who}不續租，找下一位房客`, note: `記下住到 ${c.to}，同時開始找人` },
              { value: 'leave', label: `${who}不續租，先不找人`, note: `記下住到 ${c.to}` },
            ],
          },
        ],
        ok: '下一步',
        go: (v) =>
          v.next === 'renew'
            ? act([{ type: 'renew', id, newId: newId(s) }], '', termsPath({ type: 'lease', id: newId(s) }))
            : act([{ type: 'leave', id, date: c.to }, ...(v.next === 'find' ? [{ type: 'arrange', kind: 'lease', units: c.units, id: newId(s) }] : [])], cj(`記下${who}住到 ${c.to}。${v.next === 'find' ? '可以開始找下一位房客了。' : ''}`), rentPath(v.next === 'find' ? newId(s) : id)),
      }),
    } as Act,
    leave: {
      label: '房客要搬走',
      ask: () => ({
        title: `${who}要搬走`,
        text: '記下最後一天。搬走當天再回來點交。',
        fields: [
          {
            id: 'why',
            label: '為什麼搬',
            kind: 'radio',
            options: [
              { value: 'end', label: '租約到期，不續租', note: `住到 ${c.to}` },
              { value: 'early', label: '雙方說好提早搬', note: '要兩邊都同意' },
            ],
          },
          { ...dateField('date', '最後一天'), show: (v) => v.why === 'early' },
        ],
        check: (v): Record<string, string> => (v.why !== 'early' ? {} : { date: v.date < s.today ? `最後一天不能早於今天 ${s.today}。` : v.date > c.to ? `租約只到 ${c.to}。要住更久請用續約。` : '' }),
        ok: '記下來',
        go: (v) => act([{ type: 'leave', id, date: v.why === 'early' ? v.date : c.to }], `記下${who}住到 ${v.why === 'early' ? v.date : c.to}。`),
      }),
    } as Act,
    unleave: {
      label: '房客不搬了',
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
              { value: 'wrong', label: '記錯了，沒有說過要搬', note: '直接取消這筆紀錄' },
              { value: 'told', label: '說好要搬，現在改成不搬', note: `要${who}同意才算數` },
            ],
          },
          { id: 'why', label: '哪裡記錯', kind: 'text', placeholder: '例如：記成別的房客', show: (v) => v.how === 'wrong' },
        ],
        ok: '送出',
        go: (v) => act([v.how === 'told' ? { type: 'unleave', id, told: true } : { type: 'unleave', id, why: v.why }], v.how === 'told' ? `已經請${who}同意。同意以前，仍照原本的日子搬。` : `取消了，${who}照原本的租約住到 ${c.to}。`),
      }),
    } as Act,
    unleaveDrop: { label: '不用問了，照原本搬', run: () => void act([{ type: 'unleaveDrop', id }], `照原本的日子，住到 ${c.leaveDate}。`) } as Act,
    asked: {
      label: '記下已請房客搬走',
      ask: () => ({
        title: `記下已請${who}搬走`,
        text: '租期滿了不想續租，要明白告訴對方。留下紀錄，以後說得清楚。',
        fields: [dateField('date', '哪一天通知'), { id: 'file', label: '通知的照片或檔案', kind: 'file', optional: true }],
        init: { date: s.today },
        check: (v) => ({ date: notFuture(s, v.date) }),
        ok: '記下來',
        go: (v) => act([{ type: 'ask', id, date: v.date, file: v.file }], `記下 ${v.date} 請${who}搬走。`),
      }),
    } as Act,
    moveOut: { label: '記下搬走', ask: () => ({ title: `${who}搬走了？`, text: '請確認屋況看過了，鑰匙也收回來了。押金下一步再退。', fields: [dateField('date', '哪一天搬走')], init: { date: s.today }, check: (v) => ({ date: badDay.moveOut(s, c, v.date) }), ok: '記下搬走', go: (v) => act([{ type: 'moveOut', id, date: v.date }], cj(`${who} ${v.date} 搬走，接著退押金。`)) }) } as Act,
    unmoveOut: { label: '更正：還沒搬走', off: c.movedOut && !c.closedOn ? whyNot(s, { type: 'unmoveOut', id }) : '', ask: () => ({ title: `取消${who}搬走的紀錄？`, text: '還屋點交紀錄會拿掉，變回還住著。', ok: '取消搬走紀錄', go: () => act([{ type: 'unmoveOut', id }], `${who}搬走的紀錄取消了。`) }) } as Act,
    settle: {
      label: held ? '退押金並結清' : '結清',
      ask: () => {
        const owed = owedAtEnd(s, c);
        const left = (v: Record<string, string>) => held - (amount(v.rentPart) || 0) - (amount(v.fixPart) || 0);
        return {
          title: held ? '退押金並結清' : '結清這份租約',
          text: [held && `押金 ${yuan(held)}。`, owed && `還有 ${yuan(owed)}租金沒收。`, !held && !owed && '租金都收齊了，沒有押金要退。'].filter(Boolean).join(''),
          fields: [
            ...(owed && held ? [{ id: 'rentPart', label: '從押金抵租金（元）', kind: 'money', zero: true, half: true } as FieldDef] : []),
            ...(held
              ? [
                  { id: 'fixPart', label: '扣修理費（元）', kind: 'money', zero: true, half: true } as FieldDef,
                  { id: 'why', label: '修理什麼', kind: 'text', placeholder: '例如：補牆壁的洞', show: (v) => amount(v.fixPart) > 0 } as FieldDef,
                ]
              : []),
            { id: 'owedWhy', label: '租金沒收齊，為什麼先結清', kind: 'text', placeholder: '例如：說好不收了', show: (v) => owed > (held ? amount(v.rentPart) || 0 : 0) } as FieldDef,
            { ...dateField('date', held ? '哪一天退還' : '哪一天結清'), hint: held ? (v) => (left(v) >= 0 ? `要還給${who} ${yuan(left(v))}` : undefined) : undefined },
          ],
          init: { date: s.today, rentPart: String(Math.min(owed, held)), fixPart: '0' },
          check: (v) => ({ date: badDay.settle(s, c, v.date), fixPart: left(v) < 0 ? `押金只有 ${yuan(held)}，不能扣超過。` : '', rentPart: (amount(v.rentPart) || 0) > owed ? `只有 ${yuan(owed)}租金沒收。` : '' }),
          ok: held ? '記下退還並結清' : '結清',
          go: (v) => act([{ type: 'settle', id, date: v.date, rentPart: held && owed ? amount(v.rentPart) : 0, fixPart: held ? amount(v.fixPart) : 0, why: v.why, owedWhy: v.owedWhy }], held ? `還給${who} ${yuan(left(v))}，這份租約結清了。` : '這份租約結清了。'),
        };
      },
    } as Act,
    unsettle: { label: '更正：還沒結清', ask: () => ({ title: '取消結清？', text: '退還的押金會變回在你手上，扣下的錢也會抵掉。原本的帳都留著。', ok: '取消結清', go: () => act([{ type: 'unsettle', id }], '結清取消了，押金回到你手上。') }) } as Act,
    unexisting: { label: '更正：這份租約填錯了', ask: () => ({ title: `拿掉${who}的租約，重新填？`, text: '這份租約、押金和租約檔案都會拿掉。', ok: '拿掉重填', go: () => act([{ type: 'unexisting', id }], cj(`${who}的租約拿掉了，請重新填。`), existingPath(c.units[0])) }) } as Act,
    find: find(),
    rescind: {
      label: '不租了，解除租約',
      ask: () => ({
        title: `和${who}解除租約`,
        text: `租期還沒開始。${who}同意才算數，一方不能自己決定。`,
        fields: [
          { id: 'why', label: '為什麼', kind: 'text', placeholder: '例如：房客臨時換工作' },
          {
            id: 'payer',
            label: '要不要補償',
            kind: 'select',
            options: [
              { value: 'none', label: '都不用補償' },
              { value: 'owner', label: `你補償${who}` },
              { value: 'tenant', label: `${who}補償你，從押金扣` },
            ],
          },
          { id: 'comp', label: '補償多少（元）', kind: 'money', hint: `最多一個月租金，${yuan(c.rent)}。`, show: (v) => v.payer === 'owner' || v.payer === 'tenant' },
        ],
        init: { payer: 'none' },
        check: (v): Record<string, string> => ({ comp: v.payer === 'none' ? '' : amount(v.comp) > c.rent ? `補償最多一個月租金，也就是 ${yuan(c.rent)}。` : v.payer === 'tenant' && amount(v.comp) > dep.held ? (dep.held ? `押金只有 ${yuan(dep.held)}，不能扣超過。` : '還沒收押金，沒有錢可以扣。') : '' }),
        ok: `請${who}同意`,
        go: (v) => act([{ type: 'rescind', id, why: v.why, payer: v.payer === 'tenant' ? 'tenant' : 'owner', comp: v.payer === 'none' ? 0 : amount(v.comp) }], `已經請${who}同意解除。同意以前，租約照舊。`),
      }),
    } as Act,
    rescindDrop: { label: '收回，租約照舊', ask: () => ({ title: '收回解除？', text: `${who}就不用回覆了，租約照舊。`, ok: '收回', go: () => act([{ type: 'rescindDrop', id }], '收回了，租約照舊。') }) } as Act,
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
const rentHead = (due: { due: string; left: number }[]) => (due.length > 1 ? `${due.length} 期租金還沒記，共 ${yuan(due.reduce((t, p) => t + p.left, 0))}` : `${due[0].due.slice(0, 7)} 的租金還沒記`);
export interface Now {
  headline: string;
  detail: string;
  main?: Act | null;
  second?: Act[];
  more?: Act[];
  skip?: Skip | null;
  skips?: Skip[];
  /** 同一份租約還有別的事，急的在前。 */
  others?: Matter[];
}
/** 住著的時候要處理的一件事。rank 越小越急：0 過了期限，1 過期沒記的租金，2 今天要做，4 快到期；3 留給空著的單位。 */
export interface Matter extends Now {
  kind: 'rent' | 'excess' | 'short' | 'ask' | 'over' | 'leave' | 'soon';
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
  const skip = leaseSkip(s, c);
  const again = !!c.renewOf;
  const who = c.who;
  const old = oldOf(s, c);
  const cancel = dep.held && !again ? [a.uncollect] : [];
  const now = (headline: string, detail: string, rest: Partial<Now> = {}): Now => ({ headline: cj(headline), detail: cj(detail), ...rest });
  switch (step) {
    case 'finding':
      return now('找到房客了嗎？', '談好租金和租期之後，按「填寫租約」。還在找的話，可以先離開，之後再回來。', { main: a.fill, more: [a.drop] });
    case 'draft':
      if (!c.from) return now(`和${who}談好新的條件了嗎？`, '填好租期和租金，再寄給對方簽。', { main: a.fill, more: [a.drop] });
      if (consentNow(ui, c, a.edit, a.drop)) return consentNow(ui, c, a.edit, a.drop)!;
      return now(`${again ? '續約' : '租約'}寫好了，請你簽名`, `先看過下面的內容。你簽名之後，會寄到 ${c.email}，請${who}簽。`, { main: a.send, second: [a.edit], more: [a.drop] });
    case 'signing':
      return now(`你簽好了，等${who}簽名`, `已經寄到 ${c.email}。對方簽好後，這裡會自動變成下一步。`, { more: [a.pull], skip });
    case 'deposit':
      return now(`租約簽好了，向${who}收押金`, `還要收 ${yuan(dep.short)}。收到錢之後，按「記下收到押金」。`, { main: a.collect, more: s.today < c.from ? [a.rescind] : [] });
    case 'waiting':
      return now(again ? `續約簽好了，${c.from} 開始` : `等到 ${c.from} 交屋`, again ? (old && owedAtEnd(s, old) ? `到那天會自動接上。上一份還有 ${yuan(owedAtEnd(s, old))}租金沒收，收齊之後押金才會轉過去。` : '到那天會自動接上，押金也會轉過去，你不用做什麼。') : '現在不用做什麼。到那天再回來記下入住。', { more: again ? [a.rescind] : [a.rescind, ...cancel], skip });
    case 'blocked': {
      const x = insideOf(s, c)!;
      const old = x.caseId ? s.cases.find((o: Case) => o.id === x.caseId) : null;
      return now(`${x.who}還沒搬走，${who}不能入住`, old ? `先記下${x.who}搬走，才能讓${who}入住。` : `先記下${x.who}搬走。`, { main: old ? { label: `去辦${x.who}搬走`, href: rentPath(old.id) } : lendOut(ui, x.unit, x.who), more: cancel });
    }
    case 'handover':
      if (agent) return now(`等${agent.who}帶${who}看屋況、交鑰匙`, `點交由${agent.who}辦。辦好之後，這裡會自動變成出租中。`, { more: cancel, skip });
      return now(`可以把${where}交給${who}了`, '一起看過屋況、交了鑰匙之後，按「記下入住」。', { main: a.moveIn, more: cancel });
    case 'rescinding':
      return now(`等${who}同意解除租約`, `${c.rescind.until} 以前沒有回覆，租約就照舊。`, { second: [a.rescindDrop], skip });
    case 'refund':
      if (dep.atAgent.length) return now(`押金還在${holderName(s, dep.atAgent[0])}`, '要先交回給你，才能退給房客。', { main: depositBack(ui, dep.atAgent[0]) });
      return now(`要退還${who} ${yuan(c.rescind.refund)}`, '租約已經解除。錢退了之後，按「記下退還」。', { main: a.rescindRefund });
    case 'owing': {
      const next = startedNext(s, c)!;
      const last = currentOf(s, c);
      const see: Act = { label: '看續約', href: casePath(next) };
      if (last.movedOut) return now(`${who}搬走了，和續約那一份一起結清`, '押金和欠的租金，在續約那一頁一起算。', { main: { label: '去結清', href: rentPath(last.id) } });
      const list = rentTodo(s, c);
      const rest = `${who}照續約住著，從 ${next.from} 開始。`;
      if (!list.length) return now('續約開始了，這一份還沒結束', `${rest}更早那一份的租金收齊之後，會一起結束。`, { second: [see] });
      return { kind: 'rent', rank: 1, day: list[0].due, ...now(rentHead(list), `${rest}收齊之後，這一份才結束${dep.held ? '，押金也才轉到續約' : ''}。`, { main: a.rent, second: [see] }) } as Matter;
    }
    case 'settle': {
      const taken = goingOf(s, c.units[0]) || !canFind(s, c);
      const owed = owedAtEnd(s, c);
      const held = sumOf([...dep.before, ...dep.list.filter((d) => d.held)]);
      const pay = owed ? [a.rent] : [];
      if (dep.atAgent.length) return now(`押金還在${holderName(s, dep.atAgent[0])}`, `要先交回給你，才能退給房客。${owed ? `還有 ${yuan(owed)}租金沒收。` : ''}`, { main: depositBack(ui, dep.atAgent[0]), second: [...pay, ...(taken ? [] : [a.find])], more: [a.unmoveOut] });
      return now(held ? `${who}搬走了，退還押金` : `${who}搬走了`, [held && `押金 ${yuan(held)}在你手上。`, owed && `還有 ${yuan(owed)}租金沒收。房客補付就記下來${held ? '，或從押金抵' : ''}。`, !held && !owed && '租金都收齊了，按「結清」就辦完了。'].filter(Boolean).join(''), { main: a.settle, second: [...pay, ...(taken ? [] : [a.find])], more: [a.unmoveOut] });
    }
    case 'closed': {
      const owed = owedAtEnd(s, c);
      const why = c.owedWhy ?? s.cases.find((x: Case) => x.settledWith?.includes(c.id))?.owedWhy;
      const own = !s.transfer && c.endedBy !== '續約' && !c.rescindedOn;
      return now(c.endedBy === '續約' ? `已經續約，新的一份從 ${c.closedOn} 開始` : c.rescindedOn ? '租約已經解除，錢也退清了' : `${who}搬走了，押金也處理好了`, owed ? `還有 ${yuan(owed)}租金沒收${why ? `。結清時寫的原因：${why}` : ''}。之後收到，還是可以記。` : why ? '結清時沒收的租金，後來收齊了。' : '這裡留著當時的紀錄。', { second: [...(owed ? [a.rent] : []), ...(own && canFind(s, c) ? [a.find] : [])], more: own ? [a.unsettle] : [] });
    }
  }
  // 住著
  const due = rentTodo(s, c);
  const next = renewalOf(s, c);
  const signed = signedNext(s, c);
  const going = goingOf(s, c.units[0]);
  const over = s.today > c.to;
  const left = daysTo(s, c.to);
  const links: Act[] = [...(next ? [{ label: '看續約', href: casePath(next) }] : []), ...(going ? [{ label: '看下一位房客', href: casePath(going) }] : [])];
  const canUnmove = c.before && !c.leavingOn && !next && !s.entries.some((e: Entry) => e.caseId === c.id && e.period && !R.voided(s, e));
  const rest = { second: links, more: [...(!next && !going && (over || !c.leaveDate) ? [a.renew] : []), ...(!next && !c.leaveDate && !over ? [a.leave] : []), ...(c.leaveDate && !c.leaveAsk && !over ? [a.unleave] : []), ...(!going && !next && (c.leaveDate || over) ? [a.find] : []), ...(canUnmove ? [a.unmoveIn] : []), ...(c.paper && !next && !agent && !s.entries.some((e: Entry) => e.caseId === c.id && e.cat !== '押金' && !R.voided(s, e)) ? [a.unexisting] : [])] };
  // 錢的事和住的事各算各的，一件不會蓋掉另一件
  const matters: Matter[] = [];
  const add = (kind: Matter['kind'], rank: number, day: string, headline: string, detail: string, more: Partial<Now> = {}) => matters.push({ kind, rank, day, ...now(headline, detail, more) });
  if (over && signed) void 0; // 續約簽好了，只是還沒到開始那天
  else if (over && next) add('over', 0, c.to, `${who}的續約還在辦`, `租約到 ${c.to} 就滿了。續約簽好，租期才接得上。`, MY_TURN.includes(stepOf(s, next)) ? { main: { label: '繼續辦續約', href: casePath(next) } } : {});
  else if (over && agent) add('over', 0, c.to, `租期過了，${who}還沒搬`, `租約到 ${c.to} 就滿了。點交由${agent.who}辦，你可以決定續約，或請對方搬走。`, { main: c.asked ? null : a.asked, skip });
  else if (over) add('over', 0, c.to, `租期過了，${who}還沒搬`, `租約到 ${c.to} 就滿了。${c.asked ? `${c.asked} 已經請${who}搬走。` : '一直收租又不表示，可能變成沒有期限的租約。要續約或請對方搬，早點說清楚。'}`, { main: c.asked ? a.moveOut : a.asked, more: [c.asked ? { ...a.asked, label: '再記一次通知' } : a.moveOut] });
  else if (c.leaveAsk) add('ask', 5, c.leaveDate, `等${who}同意不搬`, `${c.leaveAsk.until} 以前沒有回覆，就照原本的日子，住到 ${c.leaveDate}。`, { second: [a.unleaveDrop], skip });
  else if (c.leaveDate && c.leaveDate <= s.today) {
    const late = c.leaveDate < s.today;
    if (agent) add('leave', late ? 0 : 2, c.leaveDate, `等${agent.who}和${who}點交`, `${late ? `說好住到 ${c.leaveDate}` : '今天是最後一天'}。點交由${agent.who}辦。`, { skip });
    else add('leave', late ? 0 : 2, c.leaveDate, late ? `${who}說好住到 ${c.leaveDate}，還沒記搬走` : `${who}今天搬走`, '一起看過屋況、收回鑰匙之後，按「記下搬走」。', { main: a.moveOut });
  } else if (c.leaveDate) add('leave', 5, c.leaveDate, `${who}住到 ${c.leaveDate}`, `${c.leaveWhy}。當天再回來記下搬走。提早搬走的話，也可以先記。`, { more: agent ? [] : [a.moveOut], skip });
  else if (left <= SOON && !next && !going) add('soon', 4, c.to, `租約剩 ${left} 天`, `${who}租到 ${c.to}。先問要不要續租，才來得及找下一位。`, { main: a.expiring });
  if (due.length) add('rent', due[0].due < s.today ? 1 : 2, due[0].due, rentHead(due), `${who}，${due[0].due} 要付 ${yuan(due[0].left)}。${agent ? `這是委託${agent.who}以前的，由你自己收。` : ''}收到之後記下來。`, { main: a.rent });
  if (dep.excess) add('excess', 2, s.today, `要退還${who}押金差額 ${yuan(dep.excess)}`, '續約後押金變少，多出來的要還給房客。', { main: dep.atAgent.length ? depositBack(ui, dep.atAgent[0]) : a.refundExcess });
  if (dep.short) add('short', 2, s.today, `向${who}補收押金 ${yuan(dep.short)}`, `約定的押金是 ${yuan(c.deposit)}，現在有 ${yuan(dep.proper)}。`, { main: a.collect });
  matters.sort((x, y) => x.rank - y.rank || (x.day < y.day ? -1 : 1));
  const [first, ...others] = matters;
  if (!first && over && signed) return now(`${who}住在${where}`, `上一份租到 ${c.to}，續約 ${signed.from} 開始。中間照原本的租金算。`, rest);
  if (!first) return now(`${who}住在${where}`, `租到 ${c.to}，還有 ${left} 天。${agent ? `${agent.who}收租、修繕和點交，你不用做什麼。` : ''}`, rest);
  const asked = first.main?.label === '繼續辦續約';
  const more = [...rest.more.filter((x) => x !== a.renew || first.kind !== 'soon' && !others.some((o) => o.kind === 'soon')), ...matters.flatMap((m) => m.more ?? [])];
  return { ...first, second: [...(first.second ?? []), ...(asked ? links.slice(1) : links)], more, skip: matters.find((m) => m.skip)?.skip, others };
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
