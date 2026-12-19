// 日期區間條件的純函式（#954）。日期一律是台北日期字串 YYYY-MM-DD，用字串比較，不轉時區。

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 是不是真的存在的日期（2026-02-31 不是）。 */
export function isDateString(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export type DateRangeState =
  | { state: 'ready'; from: string; to: string }
  /** 只填一個日期、或格式不對：條件不生效，顯示「條件未完成」。 */
  | { state: 'incomplete'; from: string; to: string }
  /** 迄日早於起日：條件不生效，輸入欄位旁寫原因，保留輸入值。 */
  | { state: 'reversed'; from: string; to: string };

/** 條件值 [起日, 迄日] 的狀態。from 與 to 是使用者輸入的原值（缺的給空字串），讓畫面保留它。 */
export function dateRangeOf(value: unknown): DateRangeState {
  const pair = Array.isArray(value) ? value : [];
  const from = typeof pair[0] === 'string' ? pair[0] : '';
  const to = typeof pair[1] === 'string' ? pair[1] : '';
  if (!isDateString(from) || !isDateString(to)) return { state: 'incomplete', from, to };
  if (to < from) return { state: 'reversed', from, to };
  return { state: 'ready', from, to };
}

/** 期間與區間 [from, to] 有重疊（含邊界日）。沒有起日的沒有期間；沒有迄日的持續到無限遠。 */
export function periodOverlaps(period: { start: string | null; end: string | null }, from: string, to: string): boolean {
  if (!period.start) return false;
  return period.start <= to && (period.end === null || period.end >= from);
}

/** 條件標籤上的值：完整時是「起日 至 迄日」，其餘是「條件未完成」。 */
export function dateRangeText(value: unknown): string {
  const range = dateRangeOf(value);
  return range.state === 'ready' ? `${range.from} 至 ${range.to}` : '條件未完成';
}
