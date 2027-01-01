import type { LawKey } from './laws';
import type { Act, Status } from './ui';

// 兩頁的畫面內容，全部是資料：每一塊是哪一種、寫什麼、能做什麼。畫法只有一處（components/asset-prototype/Blocks.tsx）。

/** 一列能做的事。main 最常用；rest 有完整名稱；more 只寫動作。 */
export interface RowDo {
  main?: Act | null;
  rest?: readonly (Act | null | undefined | false)[];
  more?: readonly Act[];
  /** more 一律留在「其他」裡，不因為動作少就露出來。例：等過戶時不叫人把房子租出去。 */
  tuck?: boolean;
}
/** 露出哪幾個、收起哪幾個：一共只有一兩個就都露出來，三個以上只露最常用的一個。 */
export function split({ main, rest = [], more = [], tuck }: RowDo): { shown: Act[]; hidden: Act[] } {
  const front = [...(main ? [main] : []), ...rest.filter((a): a is Act => !!a)];
  const all = tuck ? front : [...front, ...more];
  const shown = all.length <= 2 ? all : all.slice(0, 1);
  return { shown, hidden: [...front, ...more].filter((a) => !shown.includes(a)) };
}

/** 待辦的一件。 */
export interface Line extends RowDo {
  id: string;
  title: string;
  note?: string;
  /** 有寫才分「還沒」與「好了」。 */
  done?: boolean;
  /** 兩個答案都要看得到時（買方承不承接），第二個答案。 */
  other?: Act | null;
}
/** 長期的事：一件一句，細節按了才展開。 */
export interface Heed {
  id: string;
  lead: string;
  text: string;
  more?: readonly string[];
  act?: Act;
}
export interface Stage {
  label: string;
  note?: string;
  state: 'done' | 'now' | 'next';
}
/** 清單上沒有可以按的事時，待辦上面那一塊：現在該做什麼，加這一頁唯一的主要按鈕。 */
export interface Lead {
  title: string;
  note?: string;
  main?: Act | null;
  second?: readonly Act[];
}
export type Cell = string | { strong: string } | { status?: Status; text: string } | { href: string; text: string };
export interface Column {
  label: string;
  /** 金額靠右對齊，欄名也靠右。 */
  right?: boolean;
}
export interface Row {
  id: string;
  cells: readonly Cell[];
  /** 這一列的名稱，給「其他」選單的報讀名稱用。 */
  name: string;
  acts?: RowDo | null;
}
/** 經過的一筆。 */
export interface Moment {
  id: string;
  date: string;
  title: string;
  note?: string;
  tag?: string;
  href?: string;
}

export type Block =
  | { kind: 'todo'; title: string; count?: string; lines: readonly Line[]; empty: string; /** 第一件放大，並帶這一頁唯一的主要按鈕。 */ hero: boolean; label?: string; /** 超過這麼多列時，辦好的先收起來。 */ fold?: number }
  | { kind: 'lead'; lead: Lead }
  | { kind: 'stages'; items: readonly Stage[] }
  | { kind: 'heeds'; title: string; items: readonly Heed[] }
  | { kind: 'table'; title?: string; note?: string; name: string; columns: readonly Column[]; rows: readonly Row[]; footer?: readonly string[]; /** 超過這麼多列時先顯示前幾列，按了才看全部。 */ first?: number; /** 一列怎麼數：筆、份、件。 */ per?: '筆' | '份' | '件' }
  | { kind: 'pick'; label: string; value: string; options: readonly { value: string; label: string }[]; /** 選了就換到這個網址，畫面跟著網址變。 */ href: (value: string) => string }
  | { kind: 'head'; title?: string; note?: string; acts?: readonly Act[]; menu?: readonly Act[] }
  | { kind: 'facts'; items: readonly (readonly [string, string])[] }
  | { kind: 'text'; lines: readonly string[] }
  | { kind: 'empty'; text: string }
  | { kind: 'past'; items: readonly Moment[] }
  | { kind: 'law'; of: readonly LawKey[] };

export interface TabView {
  key: string;
  label: string;
  count?: number;
  blocks: readonly Block[];
}
export interface PageView {
  title: string;
  statuses: readonly Status[];
  context: string;
  figure?: { label: string; value: string; note?: string; link?: { label: string; tab: string } };
  /** 這一頁的主要動作，頁首最右端。有它時，待辦的第一件不再放主要按鈕。 */
  primary?: Act;
  /** 頁首右端的次要動作，和收在「其他」裡的。 */
  actions: readonly Act[];
  menu: readonly Act[];
  /** 剛記完之後，哪些地方變了。 */
  changed: readonly string[];
  main: readonly Block[];
  tabs: readonly TabView[];
}

/** 把一句紀錄拆成標題和說明：第一個逗號或句號以前是標題。 */
export function moment(id: string, date: string, text: string, more: Partial<Moment> = {}): Moment {
  const fix = text.startsWith('修正：');
  const body = fix ? text.slice(3) : text;
  const at = body.search(/[，。]/);
  return { id, date, title: at > 0 ? body.slice(0, at) : body, note: at > 0 ? body.slice(at + 1).replace(/。$/, '') : undefined, tag: fix ? '修正' : undefined, ...more };
}

/** 把頁籤的內容分組：每遇到一個有標題的 head 就開一個新的分區，分區之間的距離比分區裡面大。 */
export function sectionsOf(blocks: readonly Block[]): Block[][] {
  const out: Block[][] = [];
  for (const block of blocks) {
    if (!out.length || (block.kind === 'head' && block.title)) out.push([]);
    out[out.length - 1].push(block);
  }
  return out;
}
