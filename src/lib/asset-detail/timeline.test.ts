import { describe, expect, it } from 'vitest';
import { groupTimeline, timelineGroupOf, TIMELINE_GROUP_LABEL, TIMELINE_GROUP_ORDER, type TimelineInput } from './timeline';

// 資產詳情「案件」分頁的時間軸（#888）：進行中、即將開始、已結束，不依案件種類分開。

const TODAY = '2026-12-17';
const c = (id: string, state: TimelineInput['state'], termStart: string | null, termEnd: string | null = null): TimelineInput => ({ id, state, termStart, termEnd });

describe('timelineGroupOf', () => {
  it('草稿與簽署中還沒生效，是即將開始', () => {
    expect(timelineGroupOf(c('a', 'draft', null), TODAY)).toBe('upcoming');
    expect(timelineGroupOf(c('a', 'signing', '2026-11-01'), TODAY)).toBe('upcoming');
  });

  it('生效中、退租中、結算中是進行中；期間還沒開始的生效案件是即將開始', () => {
    for (const s of ['active', 'move_out', 'settling'] as const) expect(timelineGroupOf(c('a', s, '2026-01-01'), TODAY)).toBe('in_progress');
    expect(timelineGroupOf(c('a', 'active', '2027-01-01'), TODAY)).toBe('upcoming');
    expect(timelineGroupOf(c('a', 'active', TODAY), TODAY)).toBe('in_progress');
    expect(timelineGroupOf(c('a', 'active', null), TODAY)).toBe('in_progress');
  });

  it('已結案、終止、到期、放棄是已結束', () => {
    for (const s of ['closed', 'terminated', 'expired', 'aborted'] as const) expect(timelineGroupOf(c('a', s, '2026-01-01', '2026-06-30'), TODAY)).toBe('ended');
  });
});

describe('groupTimeline', () => {
  const items = [
    c('old', 'closed', '2025-01-01', '2025-12-31'),
    c('older', 'expired', '2024-01-01', '2024-12-31'),
    c('now-b', 'active', '2026-06-01'),
    c('soon', 'signing', '2027-02-01'),
    c('now-a', 'move_out', '2026-03-01'),
    c('draft', 'draft', null),
  ];

  it('順序是進行中、即將開始、已結束，標題照業務用語', () => {
    expect(TIMELINE_GROUP_ORDER).toEqual(['in_progress', 'upcoming', 'ended']);
    expect(TIMELINE_GROUP_LABEL).toEqual({ in_progress: '進行中', upcoming: '即將開始', ended: '已結束' });
    expect(groupTimeline(items, TODAY).map((g) => g.group)).toEqual(['in_progress', 'upcoming', 'ended']);
  });

  it('組內：進行中與即將開始依期間起日由早到晚，沒有起日的排最後；已結束依迄日由近到遠', () => {
    const g = Object.fromEntries(groupTimeline(items, TODAY).map((x) => [x.group, x.entries.map((e) => e.id)]));
    expect(g.in_progress).toEqual(['now-a', 'now-b']);
    expect(g.upcoming).toEqual(['soon', 'draft']);
    expect(g.ended).toEqual(['old', 'older']);
  });

  it('沒有案件的組不回傳', () => {
    expect(groupTimeline([c('x', 'closed', '2025-01-01', '2025-02-01')], TODAY).map((g) => g.group)).toEqual(['ended']);
    expect(groupTimeline([], TODAY)).toEqual([]);
  });
});
