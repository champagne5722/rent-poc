import type { CaseState } from '../case-model';

// 資產詳情「案件」分頁的時間軸（#888，ADR-0113 決議 5）。
// 一件資產的所有案件依進行中、即將開始、已結束排成一條，不依案件種類分開。分組與排序是純函式，不讀時鐘：今天由呼叫端傳入。

export type TimelineGroup = 'in_progress' | 'upcoming' | 'ended';
export const TIMELINE_GROUP_ORDER: readonly TimelineGroup[] = ['in_progress', 'upcoming', 'ended'];
export const TIMELINE_GROUP_LABEL: Record<TimelineGroup, string> = { in_progress: '進行中', upcoming: '即將開始', ended: '已結束' };

export interface TimelineInput {
  id: string;
  state: CaseState;
  /** 期間的起訖日（YYYY-MM-DD）；草稿可能還沒有。 */
  termStart: string | null;
  termEnd: string | null;
}

const ENDED: ReadonlySet<CaseState> = new Set(['closed', 'terminated', 'expired', 'aborted']);

/**
 * 已結束：結案、終止、到期、放棄。
 * 即將開始：草稿與簽署中（還沒生效），或已生效但期間還沒開始。
 * 進行中：其餘，即生效中、退租中、結算中。
 */
export function timelineGroupOf(c: Pick<TimelineInput, 'state' | 'termStart'>, today: string): TimelineGroup {
  if (ENDED.has(c.state)) return 'ended';
  if (c.state === 'draft' || c.state === 'signing') return 'upcoming';
  if (c.state === 'active' && c.termStart !== null && c.termStart > today) return 'upcoming';
  return 'in_progress';
}

const byStartAsc = (a: TimelineInput, b: TimelineInput) =>
  a.termStart === b.termStart ? a.id.localeCompare(b.id) : a.termStart === null ? 1 : b.termStart === null ? -1 : a.termStart.localeCompare(b.termStart);
const byEndDesc = (a: TimelineInput, b: TimelineInput) =>
  a.termEnd === b.termEnd ? a.id.localeCompare(b.id) : a.termEnd === null ? 1 : b.termEnd === null ? -1 : b.termEnd.localeCompare(a.termEnd);

export function groupTimeline<T extends TimelineInput>(items: readonly T[], today: string): { group: TimelineGroup; label: string; entries: T[] }[] {
  return TIMELINE_GROUP_ORDER.flatMap((group) => {
    const entries = items.filter((c) => timelineGroupOf(c, today) === group).sort(group === 'ended' ? byEndDesc : byStartAsc);
    return entries.length > 0 ? [{ group, label: TIMELINE_GROUP_LABEL[group], entries }] : [];
  });
}
