// 一個單位現在怎樣、能對它做什麼。三種排法都問這裡，差別只在擺哪裡。
import { createContext, use } from 'react';
import type { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { MY_TURN, R, caseName, cj, depositOf, goingOf, label, register, stepOf, type Lease, type State, type Step, type Store } from './store';
import { ConfirmAction, GoButton, daysTo, leaseStatus, rentPath, yuan } from './ui';

/* R.useOf 這些是規則函式，不是 React Hook */
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/rules-of-hooks */
export type Status = React.ComponentProps<typeof StatusTag>['status'];

/** 開始一件事時先問的那個對話框。rent 與 self 帶著已經選好的單位；空的就讓屋主自己勾。 */
export interface Ask {
  kind: 'rent' | 'self' | 'expiring';
  units: string[];
}
interface Ui {
  store: Store;
  onChange: (next: Store) => void;
  ask: (what: Ask) => void;
}
export const UiContext = createContext<Ui>(null!);
export const useUi = () => use(UiContext);

/** 租約剩幾天以內算快到期。系統現有的規則是 60 天。 */
export const SOON = 60;

export interface Info {
  id: string;
  name: string;
  floor: number;
  kind: 'empty' | 'self' | 'leased' | 'none';
  who: string;
  /** 一句話：現在怎樣。 */
  line: string;
  tags: Status[];
  /** 住在裡面的那份租約。 */
  lease?: Lease;
  /** 正在辦的出租。 */
  going?: Lease;
  to: string;
  /** 租約剩幾天，只有快到期才有。 */
  left?: number;
  /** 現在這個狀況從哪天開始。 */
  since: string;
  /** 空了幾天。 */
  vacant: number;
  deposit: string;
  /** 和別的單位是同一份租約，或正在一起出租時，寫出是哪幾個。 */
  together: string;
}

/** 裡面還住著人的時候，正在辦的是新房客，標籤要說清楚。 */
const NEXT: Record<string, string> = { 找房客中: '找新房客中', 等對方簽名: '等新房客簽名', '已簽約，還沒入住': '新房客已簽約' };

/** 一份租約包含好幾個單位時，金額是合計，不是每個單位各一筆。 */
export const share = (s: State, c: Lease | undefined): string => (c && c.units.length > 1 ? `${c.units.length} ${s.asset.word}合計` : '');
const shared = (s: State, c: Lease | undefined) => (share(s, c) ? `（${share(s, c)}）` : '');
/** 每月租金，寫明是不是好幾個單位合計。 */
export const rentLine = (s: State, c: Lease): string => yuan(c.rent) + shared(s, c);

export function infoOf(s: State, u: { id: string; name: string; floor: number }): Info {
  const now = R.useOf(s, u.id);
  const lease = now.kind === 'leased' ? s.cases.find((c: Lease) => c.id === now.caseId) : undefined;
  const going = goingOf(s, u.id);
  const days = lease ? daysTo(s, lease.to) : 0;
  const left = lease && days <= SOON ? days : undefined;
  const vacant = now.kind === 'empty' ? -daysTo(s, now.from) : 0;
  const tags: Status[] = [];
  let line = '不知道誰在用';
  if (now.kind === 'self') {
    line = '你自己住';
    tags.push({ label: '自己住', tone: 'neutral' });
  } else if (lease) {
    line = `租給${lease.who}，到 ${lease.to}`;
    tags.push(leaseStatus(s, lease));
    if (left !== undefined) tags.push({ label: `剩 ${left} 天`, tone: 'warning' });
  } else {
    if (now.kind === 'empty') line = vacant ? `空了 ${vacant} 天` : '今天起空著';
    tags.push({ label: now.kind === 'empty' ? '沒有人用' : '還沒登記', tone: 'warning' });
  }
  if (going) {
    const t = leaseStatus(s, going);
    tags.push(lease ? { ...t, label: NEXT[t.label] ?? t.label } : t);
  }
  const others = (c: Lease | undefined) => (c && c.units.length > 1 ? label(s, c.units.filter((x: string) => x !== u.id)) : '');
  const together = cj([others(lease) && `和${others(lease)}同一份租約`, others(going) && `和${others(going)}一起出租`].filter(Boolean).join('，'));
  return { ...u, together, kind: now.kind, who: now.kind === 'self' ? '你' : (lease?.who ?? ''), line, tags, lease, going, to: lease?.to ?? '', since: now.from ?? '', left, vacant, deposit: depositLine(s, lease ?? going, true) };
}
export const infos = (s: State): Info[] => s.units.map((u: any) => infoOf(s, u));

const NOW: Record<Step, string> = { finding: '正在找房客', draft: '租約等你簽名', signing: '等對方簽名', deposit: '該收押金了', waiting: '等開始日交屋', handover: '可以交屋了', done: '出租中' };
export function goingText(s: State, c: Lease): { title: string; now: string; detail: string } {
  const step = stepOf(s, c);
  const detail: Record<Step, string> = {
    finding: '談好租金和租期之後，再填租約。',
    draft: `你簽名之後，租約會寄給${c.who}。`,
    signing: `租約已經寄給${c.who}。`,
    deposit: `向${c.who}收 ${yuan(c.deposit ?? 0)}。`,
    waiting: `${c.who}從 ${c.from} 開始租。`,
    handover: `${c.who}今天可以入住。`,
    done: '',
  };
  return { title: cj(`${label(s, c.units)}${NOW[step]}`), now: NOW[step], detail: detail[step] };
}

export type Todo = { key: string; title: string; detail: string; going?: Lease; unit?: Info };
/** 要處理的事，照順序：已經開始辦的，再來是空著的（空越久越前面），最後是快到期的（越近越前面）。 */
export function todosOf(s: State): Todo[] {
  const cases = s.cases.filter((c: Lease) => c.type === 'lease' && !c.movedIn && MY_TURN.includes(stepOf(s, c)));
  const all = infos(s).filter((i) => !i.going);
  return [
    ...cases.map((c: Lease) => ({ key: c.id, ...goingText(s, c), going: c })),
    ...all.filter((i) => i.kind === 'empty').sort((a, b) => b.vacant - a.vacant).map((i) => ({ key: i.id, title: cj(`${i.name}沒有人用`), detail: i.line, unit: i })),
    ...all.filter((i) => i.left !== undefined).sort((a, b) => a.left! - b.left!).map((i) => ({ key: i.id, title: cj(`${i.name}租約剩 ${i.left} 天`), detail: [`${i.who}租到 ${i.to}`, `每月租金 ${rentLine(s, i.lease)}`, `押金 ${i.deposit}${i.lease.deposit ? shared(s, i.lease) : ''}`, i.together].filter(Boolean).join('，'), unit: i })),
  ];
}

/** 一件正在辦的出租：回去接著辦，或只是看看。 */
export function CaseButton({ lease, primary }: { lease: Lease; primary?: boolean }) {
  const { store } = useUi();
  const text = MY_TURN.includes(stepOf(store.state, lease)) ? '繼續辦' : '看進度';
  return (
    <GoButton href={rentPath(lease.id)} primary={primary && text === '繼續辦'} name={`${text}：${caseName(store.state, lease)}`}>
      {text}
    </GoButton>
  );
}

const LeaseButton = ({ unit }: { unit: Info }) => (
  <GoButton href={rentPath(unit.lease.id)} name={cj(`看租約：${unit.name}`)}>
    看租約
  </GoButton>
);

/** 對一個單位最該做的那件事。按鈕上寫著是哪一個單位，由那一列帶進來。 */
export function MainAction({ unit, primary }: { unit: Info; primary?: boolean }) {
  const { ask } = useUi();
  const variant = primary ? 'default' : 'outline';
  if (unit.going) return <CaseButton lease={unit.going} primary={primary} />;
  if (unit.left !== undefined)
    return (
      <Button variant={variant} aria-label={cj(`${unit.name}續約或換房客`)} onClick={() => ask({ kind: 'expiring', units: [unit.id] })}>
        續約或換房客
      </Button>
    );
  if (unit.lease) return <LeaseButton unit={unit} />;
  return (
    <Button variant={unit.kind === 'self' ? 'outline' : variant} onClick={() => ask({ kind: 'rent', units: [unit.id] })}>
      {cj(`出租${unit.name}`)}
    </Button>
  );
}

/** 另一件事：改成自己住、不再自己住；快到期的是看租約。 */
export function OtherAction({ unit }: { unit: Info }) {
  const { store, onChange } = useUi();
  const s = store.state;
  if (unit.going) return null;
  if (unit.left !== undefined) return <LeaseButton unit={unit} />;
  if (unit.kind === 'empty') return <ConfirmAction outline label="改成自己住" title={cj(`${unit.name}改成你自己住？`)} description={`從今天 ${s.today} 起算。之後想出租，隨時可以再改。`} confirm="改成自己住" onConfirm={() => onChange(register(store, 'self', [unit.id]))} />;
  if (unit.kind === 'self') return <ConfirmAction outline label="不再自己住" title={cj(`${unit.name}不再自己住了？`)} description={cj(`從今天 ${s.today} 起，${unit.name}會寫成沒有人用。原本自己住的紀錄會留著。`)} confirm="不再自己住" onConfirm={() => onChange(register(store, 'empty', [unit.id]))} />;
  return null;
}

/** 一份租約的押金現在怎樣。short 只寫金額，給表格用。 */
export function depositLine(s: State, c: Lease | undefined, short = false): string {
  if (!c?.signedOn) return '';
  if (c.deposit === 0) return '不收';
  const d = depositOf(s, c);
  return d?.held ? yuan(d.amount) + (short ? '' : `${shared(s, c)}，你保管`) : '';
}
