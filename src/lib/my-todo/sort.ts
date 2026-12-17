// 「我的待辦」的固定排序（#841）。純函式：輸入最小的介面型別，不依賴資料庫 schema。
// 順序固定：已逾期、期限將到、輪到我、等別人；同組依剩餘天數遞增，沒有截止日的排最後（同值保持輸入順序）。
// 沒有日數的 4 種法定義務只進「輪到我」，不進「已逾期」，也不當剩餘天數的截止日。

import { getRule, hasDeadline, type DeadlineRule, type RuleKey } from './deadline-rules';

export type TodoGroup = 'overdue' | 'dueSoon' | 'myTurn' | 'waiting';

export const TODO_GROUP_ORDER: readonly TodoGroup[] = ['overdue', 'dueSoon', 'myTurn', 'waiting'];

export const TODO_GROUP_LABEL: Readonly<Record<TodoGroup, string>> = {
  overdue: '已逾期',
  dueSoon: '期限將到',
  myTurn: '輪到我',
  waiting: '等別人',
};

export interface MyTodoInput {
  id: string;
  ruleKey: RuleKey;
  /** 截止日，台北日曆日 YYYY-MM-DD。由呼叫端依起算點與規則算出；沒有則 null。 */
  dueDate?: string | null;
  /** 球在別人手上（屋主、承租人、對方組織）。 */
  waitingOnOthers: boolean;
}

export interface SortedTodo extends MyTodoInput {
  /** 剩餘日曆日，負數是逾期天數。沒有可排序的截止日時是 null。 */
  remainingDays: number | null;
  label: string;
  origin: DeadlineRule['origin'];
  /** 畫面的來源標籤：「依法規」或「組織預設」，不寫「法定」。 */
  originLabel: string;
  /** 條文依據；組織預設值是空陣列。 */
  legalBasis: readonly string[];
}

export interface SortedGroup {
  group: TodoGroup;
  label: string;
  items: SortedTodo[];
}

export interface SortOptions {
  /** 今天，台北日曆日 YYYY-MM-DD。 */
  today: string;
  /** 沒有自訂窗口的規則，剩餘天數 ≤ 此值進「期限將到」。預設 7。 */
  defaultSoonWindowDays?: number;
  /** 組織對個別規則設定的「期限將到」窗口（日），優先於規則表的預設。 */
  soonWindowOverrides?: Partial<Record<MyTodoInput['ruleKey'], number>>;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toDayNumber(s: string): number {
  const m = DATE_RE.exec(s);
  if (!m) throw new Error(`日期必須是 YYYY-MM-DD：${s}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) {
    throw new Error(`不存在的日期：${s}`);
  }
  return t / 86_400_000;
}

/** 從 today 到 due 的日曆日數（due 在前則為負）。 */
export function remainingDays(today: string, due: string): number {
  return toDayNumber(due) - toDayNumber(today);
}

export function sortMyTodo(items: readonly MyTodoInput[], opts: SortOptions): SortedGroup[] {
  const defaultWindow = opts.defaultSoonWindowDays ?? 7;
  for (const [k, v] of Object.entries({ defaultSoonWindowDays: defaultWindow, ...opts.soonWindowOverrides })) {
    if (!Number.isInteger(v) || (v as number) < 0) throw new Error(`期限將到的窗口必須是非負整數：${k}=${v}`);
  }
  const buckets: Record<TodoGroup, SortedTodo[]> = { overdue: [], dueSoon: [], myTurn: [], waiting: [] };

  for (const it of items) {
    const rule = getRule(it.ruleKey);
    const days = hasDeadline(rule) && it.dueDate ? remainingDays(opts.today, it.dueDate) : null;
    const sorted: SortedTodo = {
      ...it,
      remainingDays: days,
      label: rule.label,
      origin: rule.origin,
      originLabel: rule.originLabel,
      legalBasis: rule.origin === 'statutory' ? rule.legalBasis : [],
    };
    let group: TodoGroup;
    if (it.waitingOnOthers) group = 'waiting';
    else if (days === null) group = 'myTurn';
    else if (days < 0) group = 'overdue';
    else if (days <= (opts.soonWindowOverrides?.[it.ruleKey] ?? rule.soonWindowDays ?? defaultWindow)) group = 'dueSoon';
    else group = 'myTurn';
    buckets[group].push(sorted);
  }

  // Array.prototype.sort 是穩定排序，同值保持輸入順序。
  const cmp = (a: SortedTodo, b: SortedTodo) => {
    if (a.remainingDays === null && b.remainingDays === null) return 0;
    if (a.remainingDays === null) return 1;
    if (b.remainingDays === null) return -1;
    return a.remainingDays - b.remainingDays;
  };

  return TODO_GROUP_ORDER.map((group) => ({
    group,
    label: TODO_GROUP_LABEL[group],
    items: buckets[group].sort(cmp),
  }));
}
