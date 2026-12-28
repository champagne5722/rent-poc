// 一個單位現在怎樣、能做什麼，還有整棟「要處理的事」的順序。排法 A、B、C 都能問這裡，差別只在擺哪裡。
import type { FieldDef } from './form';
import { selling, warnLines } from './title-acts';
import { FAIL, staying, endText, mortgageOf, seizureOf, myTurn, waitOf, NO_END, R, caseName, cj, daysTo, goingOf, label, mandateStep, newId, saleOf, stepOf, untilText, whyNot, type Case, type State } from './store';
import { gaveAct, slipsLeft } from './confirm-acts';
import { leaseNow, leaveUnit, lendOut, matterList } from './lease-acts';
import { mandateNow as mandateGuide } from './mandate-acts';
import { PATH, casePath, existingPath, mandatePath, rentPath, type Act, type Ui } from './ui';

/* R.useOf 是規則函式，不是 React Hook */
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/rules-of-hooks */
export interface Info {
  id: string;
  name: string;
  kind: 'none' | 'self' | 'lend' | 'lendLate' | 'empty' | 'leased' | 'overdue';
  who: string;
  /** 一句話：現在怎樣。 */
  line: string;
  since?: string;
  to?: string;
  regId?: string;
  /** 租期滿了還住著，屋主還沒決定要不要續租。 */
  staying?: boolean;
  /** 住在裡面的那份租約。 */
  lease?: Case;
  /** 正在辦、還沒入住的出租。 */
  going?: Case;
  agent?: Case;
}
export function infoOf(s: State, u: { id: string; name: string }): Info {
  const x = R.useOf(s, u.id);
  const lease = x.kind === 'leased' || x.kind === 'overdue' ? s.cases.find((c: Case) => c.id === x.caseId) : undefined;
  const agent = R.manageOf(s, u.id).caseId;
  const days = x.kind === 'empty' ? -daysTo(s, x.from) : 0;
  const line: Record<Info['kind'], string> = {
    none: '還沒登記誰在用',
    self: `你自己住，${x.from} 起`,
    lend: `借給${x.who}，${untilText(x.to ?? '')}`,
    lendLate: `借給${x.who}，${x.to} 就到期了，還沒還`,
    empty: days ? `沒有人用，空了 ${days} 天` : '沒有人用，今天起空著',
    leased: `租給${x.who}，${endText(x.to ?? '')}`,
    overdue: `租給${x.who}，${x.to} 就到期了，${lease && staying(s, lease) ? '還住著' : '還沒搬'}`,
  };
  const kind = x.kind as Info['kind'];
  // 上一份到期、續約簽好還沒開始的那幾天：承租人照樣住著
  const next = lease && s.today > lease.to ? R.nextOf(s, lease) : undefined;
  if (kind === 'leased' && next) line.leased = `租給${x.who}，續約 ${next.from} 開始，到 ${next.to}`;
  const m = agent && s.cases.find((c: Case) => c.id === agent);
  if (m) line.empty += `，由${m.who}代管`;
  // 搬走點交寄出了、承租人還沒確認：仍算住著
  const out = s.cases.find((c: Case) => c.type === 'lease' && c.units.includes(u.id) && !!waitOf(c, 'out'));
  if (out) line.leased = line.overdue = `租給${x.who}，等對方確認搬走點交`;
  return { ...u, kind, who: kind === 'self' ? '你' : (x.who ?? ''), line: cj(line[kind]), since: x.from, to: x.to, regId: x.regId, lease, staying: !!lease && staying(s, lease), going: goingOf(s, u.id), agent: m };
}
export const infos = (s: State): Info[] => s.units.map((u: any) => infoOf(s, u));

const COUNT: [Info['kind'] | 'staying', string][] = [['self', '自己住'], ['lend', '借人'], ['lendLate', '借人過期還沒還'], ['leased', '出租'], ['staying', '租期滿了還住著'], ['overdue', '租期過了還沒搬'], ['empty', '沒有人用'], ['none', '還沒登記']];
/** 整棟誰在用，一句話。 */
export function whoLine(s: State): string {
  const all = infos(s).map((i) => (i.staying ? 'staying' : i.kind));
  if (all.length === 1) return infos(s)[0].line;
  return COUNT.map(([kind, text]) => [text, all.filter((k) => k === kind).length] as const).filter(([, n]) => n).map(([text, n]) => `${text}\u00a0${n}`).join('、');
}

export const LEND_TERM = [
  { value: 'date', label: '說好借到哪一天' },
  { value: 'open', label: '沒有定日期' },
];
export const lendTo = (term: string, to: string) => (term === 'open' ? NO_END : to);
const lendFields = (s: State, who?: string): FieldDef[] => [
  ...(who ? [] : [{ id: 'who', label: '借給誰', kind: 'text', placeholder: '例如：弟弟' } as FieldDef]),
  { id: 'term', label: '借多久', kind: 'select', options: LEND_TERM },
  { id: 'to', label: '借到哪一天', kind: 'date', hint: '到期前會列在資產頁提醒你。', show: (v) => v.term !== 'open' },
  { id: 'file', label: '借用契約', kind: 'file', optional: true },
];
const lendCheck = (s: State) => (v: Record<string, string>): Record<string, string> => ({ to: v.term !== 'open' && v.to < s.today ? `要在今天 ${s.today} 之後。` : '' });

/** 換人用、開始出租、委託：對一個單位能做的所有事。 */
export function unitActs(ui: Ui, i: Info) {
  const { s, act } = ui;
  const use = (kind: string, more: object = {}) => ({ type: 'use', unit: i.id, kind, ...more });
  const reg = s.regs.find((r: any) => r.id === i.regId);
  return {
    register: {
      label: '登記誰在用',
      name: cj(`登記誰在用：${i.name}`),
      ask: () => ({
        title: cj(`現在誰在用${i.name}？`),
        text: '從今天起算，之後隨時可以改。',
        fields: [
          {
            id: 'kind',
            label: '誰在用',
            kind: 'radio',
            options: [
              { value: 'self', label: '自己住' },
              { value: 'lend', label: '借給別人', note: '沒有收租金' },
              { value: 'leased', label: '已經租給別人', note: '接著補上現在的租約' },
              { value: 'empty', label: '沒有人用' },
            ],
          },
          ...lendFields(s).map((f) => ({ ...f, show: (v: Record<string, string>) => v.kind === 'lend' && (!f.show || f.show(v)) })),
        ],
        init: { term: 'date' },
        check: (v) => (v.kind === 'lend' ? lendCheck(s)(v) : {}),
        ok: '存好',
        go: (v) => (v.kind === 'leased' ? void (window.location.hash = existingPath(i.id)) : act([use(v.kind, v.kind === 'lend' ? { who: v.who, to: lendTo(v.term, v.to), file: v.file } : {})], cj(`${i.name}記好了。`))),
      }),
    } as Act,
    existing: { label: '補上現在的租約', href: existingPath(i.id) } as Act,
    self: { label: '改成自己住', ask: () => ({ title: cj(`${i.name}改成你自己住？`), text: `從今天 ${s.today} 起算。之後想出租，隨時可以再改。${i.agent ? `這裡正由${i.agent.who}代管，改成自己住，委託不會自動結束，要另外和${i.agent.who}談。` : ''}`, ok: '改成自己住', go: () => act([use('self')], cj(`${i.name}從今天起你自己住。`)) }) } as Act,
    lend: { label: '借給別人', ask: () => ({ title: cj(`把${i.name}借給別人`), text: `從今天 ${s.today} 起算，沒有收租金。`, fields: lendFields(s), init: { term: 'date' }, check: lendCheck(s), ok: '存好', go: (v) => act([use('lend', { who: v.who, to: lendTo(v.term, v.to), file: v.file })], cj(`${i.name}從今天起借給${v.who}。`)) }) } as Act,
    longer: { label: i.to === NO_END ? '改借到哪一天' : '延長借用', ask: () => ({ title: `讓${i.who}繼續借`, text: i.to === NO_END ? '原本沒有定到哪天。' : `原本借到 ${i.to}。`, fields: lendFields(s, i.who), init: { term: 'date' }, check: lendCheck(s), ok: '存好', go: (v) => act([use('lend', { who: i.who, to: lendTo(v.term, v.to), file: v.file })], cj(`${i.name}借給${i.who}，${untilText(lendTo(v.term, v.to))}。`)) }) } as Act,
    empty: leaveUnit(ui, i.id, { label: '不再自己住', title: cj(`${i.name}不再自己住了？`), text: cj(`從那天起，${i.name}會寫成沒有人用。自己住的紀錄會留著。`) }),
    lendOut: lendOut(ui, i.id, i.who),
    fix: reg?.prev ? ({ label: '更正：這筆記錯了', off: whyNot(s, { type: 'unuse', id: i.regId }), ask: () => ({ title: cj(`拿掉${i.name}這筆登記？`), text: cj(`現在記的是「${i.line}」。拿掉後，會回到登記之前的樣子。`), ok: '拿掉', go: () => act([{ type: 'unuse', id: i.regId }], cj(`${i.name}剛才那筆登記拿掉了。`)) }) } as Act) : null,
    rent: rentOut(ui, i.id),
  };
}
const lawOf = (s: State) => [...(seizureOf(s) ? (['seized'] as const) : []), ...(mortgageOf(s) ? (['mortgage'] as const) : [])];
/** 開始出租。先選哪幾個單位，日期和租金等談好再填。 */
export function rentOut(ui: Ui, unit?: string): Act {
  const { s, act } = ui;
  const free = infos(s).filter((i) => !i.going);
  const name = unit ? label(s, [unit]) : '';
  return {
    label: cj(`出租${name}`),
    ask: () => ({
      title: cj(`出租${free.length > 1 ? '' : name}`),
      text: '先開始找承租人。租期和租金，談好之後再填。',
      lines: warnLines(s, 'lease'),
      law: lawOf(s),
      fields: free.length > 1 ? [{ id: 'units', label: '出租哪裡', kind: 'checks', missing: '還沒選要出租哪裡。', options: free.map((i) => ({ value: i.id, label: i.name, note: i.line })), hint: '租給同一個人才一起選。' }] : [],
      init: { units: unit ?? '' },
      ok: '開始出租',
      go: (v) => {
        const units = (v.units || unit || '').split(',');
        return act([{ type: 'arrange', kind: 'lease', units, id: newId(s) }], cj(`${label(s, units)}開始找承租人。`), rentPath(newId(s)));
      },
    }),
  };
}
export function entrust(ui: Ui): Act {
  const { s, act } = ui;
  return {
    label: '委託代管',
    ask: () => ({
      title: '委託業者代管',
      text: '業者幫你收租、處理修繕和點交。先選哪裡要交給業者。',
      lines: warnLines(s, 'mandate'),
      law: lawOf(s),
      fields: [
        {
          id: 'units',
          label: '交給業者管哪裡',
          kind: 'checks',
          missing: '還沒選要交給業者管哪裡。',
          options: infos(s).map((i) => {
            const m = s.cases.find((c: Case) => c.type === 'mandate' && c.units.includes(i.id) && !['returning', 'done'].includes(mandateStep(s, c)));
            return { value: i.id, label: i.name, note: i.line, off: m ? (m.who ? `已經在和${m.who}辦委託` : '已經在找業者') : undefined };
          }),
        },
      ],
      ok: '開始找業者',
      go: (v) => act([{ type: 'arrange', kind: 'mandate', units: v.units.split(','), id: newId(s) }], cj(`${label(s, v.units.split(','))}開始找業者。`), mandatePath(newId(s))),
    }),
  };
}

/** 一個單位的動作：最該做的一件，和其他的。 */
export function unitDo(ui: Ui, i: Info): { main: Act | null; side?: Act; more: Act[] } {
  const a = unitActs(ui, i);
  const fix = a.fix ? [a.fix] : [];
  const see = (c: Case, text: string): Act => ({ label: text, name: `${text}：${caseName(ui.s, c)}`, href: casePath(c) });
  const agent = i.agent ? [see(i.agent, '看代管')] : [];
  // 等過戶：不叫人把房子租出去。真的要租，收在「其他」，按下去會先提醒
  const sale = selling(ui.s);
  const go = i.going && see(i.going, myTurn(ui.s, i.going) ? '繼續辦' : '看進度');
  switch (i.kind) {
    case 'leased':
    case 'overdue':
      return { main: see(i.lease!, '看租約'), more: [...(go ? [{ ...go, label: '看下一位承租人' }] : []), ...agent] };
    case 'none':
      return { main: go ?? a.register, side: agent[0], more: go ? [a.register] : [a.rent] };
    case 'self':
      return sale && !go ? { main: leaveUnit(ui, i.id, { label: '記下搬走', name: cj(`記下搬走：${i.name}`), title: cj(`${i.name}已經搬空了？`), text: cj(`從那天起，${i.name}會寫成沒有人用。`) }), side: agent[0], more: [a.rent, ...fix] } : { main: go ?? a.rent, side: agent[0], more: [a.empty, a.lend, ...fix] };
    case 'lend':
      return { main: go ?? { ...a.lendOut, label: '記下搬走', name: cj(`記下搬走：${i.name}`) }, side: agent[0], more: [...(go ? [a.lendOut] : [a.rent]), a.longer, a.self, ...fix] };
    case 'lendLate':
      return { main: a.lendOut, side: agent[0], more: [a.longer, ...(go ? [go] : [])] };
    default:
      if (sale && !go) return { main: null, side: agent[0], more: [a.rent, ...fix] };
      return { main: go ?? a.rent, side: agent[0], more: [a.self, a.lend, ...fix] };
  }
}

export interface Todo {
  key: string;
  title: string;
  detail: string;
  main: Act;
  /** 要到另一頁才能辦的，那一頁等著你按的動作叫什麼。主頁把「去處理」寫成「去辦：這個動作」。 */
  what?: string;
  /** 直接看得到的第二顆，例如「看代管」。 */
  side?: Act;
  more: Act[];
  units: string[];
}
/** 要處理的事。順序：過期的，輪到你做的，空著的（空越久越前面），快到期的（越近越前面）。 */
export function todosOf(ui: Ui): Todo[] {
  const { s } = ui;
  if (s.transfer) return [];
  const list: (Todo & { rank: number; day: number })[] = [];
  const all = infos(s);
  const push = (rank: number, day: number, t: Todo) => list.push({ ...t, rank, day });
  const see = (c: Case, text = '看租約'): Act => ({ label: text, name: `${text}：${caseName(s, c)}`, href: casePath(c) });
  for (const c of s.cases as Case[]) {
    const where = label(s, c.units);
    if (c.type === 'lease') {
      const step = stepOf(s, c);
      const now = leaseNow(ui, c);
      const base = { key: c.id, units: c.units };
      // 同一份租約有好幾件事時，一件一列，不會只剩最前面那件
      for (const m of matterList(now)) {
        if (!m.main) continue;
        // 收租、續約或換承租人，在這裡就能做；其他的進去那一頁做
        const here = ['rent', 'soon'].includes(m.kind);
        const title = cj(['rent', 'soon', 'over'].includes(m.kind) ? `${where}${m.headline}` : m.kind === 'check' ? `${where}：${m.headline}` : m.headline);
        push(m.rank, daysTo(s, m.day), { ...base, key: `${c.id}-${m.kind}`, title, detail: m.kind === 'soon' ? cj(`${c.who}租到 ${c.to}，每月租金 ${R.money(c.rent)} 元`) : m.detail, main: here ? { ...m.main, name: cj(`${m.main.label}：${where}`) } : { ...see(c, '去處理'), name: `去處理：${title}` }, what: here ? undefined : m.main.label, more: here ? [see(c)] : [] });
      }
      if (step !== 'living' && now.main && myTurn(s, c)) {
        // 等過戶時還在找承租人的，不排在過戶前面
        push(selling(s) && ['finding', 'draft'].includes(step) ? 4 : 2, 0, { ...base, title: cj(`${where}：${now.headline}`), detail: now.detail, main: see(c, '繼續辦'), more: [] });
      }
      if (slipsLeft(c).length) push(4, 0, { ...base, key: `${c.id}-slip`, title: cj(`${where}${c.renewOf ? '續約' : ''}：${slipsLeft(c).length} 份文件要印出來交給${c.who}`), detail: '沒有對方的 Email，寄不出去', main: gaveAct(ui, c), more: [see(c)] });
    } else if (c.type === 'mandate') {
      const now = mandateGuide(ui, c);
      if (now.main && now.turn) push(now.late ? 0 : 2, 0, { key: c.id, units: [], title: cj(`${where}：${now.headline}`), detail: now.detail, main: see(c, mandateStep(s, c) === 'running' ? '去處理' : '繼續辦'), more: [] });
    }
  }
  const seized = seizureOf(s);
  if (seized) push(0, daysTo(s, seized.on), { key: 'seizure', units: [], title: '房子有查封登記', detail: `法院 ${seized.on} 登記的。塗銷以前，不能簽新的租約、續約或委託，也不能辦買賣或贈與過戶`, main: { label: '看登記', name: '看登記：查封', href: PATH.title }, more: [] });
  if (s.recheck?.stage === 'failed') push(2, 0, { key: 'copy', units: [], title: '新謄本沒有通過核對，要補件', detail: `${FAIL[s.recheck.fail as keyof typeof FAIL].short}。${s.recheck.submittedOn} 送出的`, main: { label: '去補件', name: '去補件：新謄本', href: PATH.title }, more: [] });
  if (saleOf(s)) push(2, 1, { key: 'sale', units: [], title: `${label(s, s.units.map((u: any) => u.id))}：簽了買賣契約，等過戶`, detail: '過戶之後，回來記下日期。', main: { label: '繼續辦', name: `繼續辦：${label(s, s.units.map((u: any) => u.id))}出售`, href: PATH.sale }, more: [] });
  for (const i of all) {
    if (i.kind === 'lendLate') push(0, daysTo(s, i.to!), { key: i.id, units: [i.id], title: cj(`${i.name}${i.who}過了期限還沒還`), detail: `借到 ${i.to}`, main: unitActs(ui, i).lendOut, more: [unitActs(ui, i).longer] });
    if (i.kind === 'empty' && !selling(s) && !i.going && !s.cases.some((c: Case) => c.type === 'lease' && c.units.includes(i.id) && stepOf(s, c) === 'settle')) push(3, daysTo(s, i.since!), { key: i.id, units: [i.id], title: cj(`${i.name}沒有人用`), detail: cj(i.line.replace('沒有人用，', '')), main: unitDo(ui, i).main!, side: unitDo(ui, i).side, more: unitDo(ui, i).more });
  }
  return list.sort((a, b) => a.rank - b.rank || a.day - b.day);
}
/** 接下來 90 天會到期的，全部列出來（#1586：期限清單看 90 天）。已經過期的在「要處理的事」。 */
export function upcomingOf(s: State): { date: string; text: string; days: number; href: string | null }[] {
  if (s.transfer) return [];
  return R.upcoming(s)
    .filter((x: any) => x.days <= 90)
    .map((x: any) => {
      const c = s.cases.find((y: Case) => y.type === x.kind && y.stage === 'signed' && (y.type === 'mandate' ? R.mandateEnd(y) : y.to) === x.date);
      return { date: x.date, days: x.days, text: cj(x.text.replace('（', '，').replace('）', '').replace('委託結束', '委託結束').replace('借用到期', '借用到期')), href: c ? casePath(c) : null };
    });
}
