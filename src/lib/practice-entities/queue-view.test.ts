import { describe, expect, it } from 'vitest';
import { queueItemStatus, queueWaiting } from './queue-view';

// 審核台佇列一列的狀態與等待時間（ADR-0017 決議 12，ADR-0028 決議 3）。純函式，沒有 I/O。

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const item = (extra: Partial<Parameters<typeof queueWaiting>[0] & Parameters<typeof queueItemStatus>[0]> = {}) => ({
  type: 'license',
  status: 'open' as const,
  resolution: null,
  waitingMs: 0,
  waitingBusinessMs: 0,
  overdue: false,
  summary: {},
  ...extra,
});

describe('等待時間', () => {
  it('出租權源項目只算工作日：週末不計，顯示工作日的毫秒數', () => {
    expect(queueWaiting(item({ type: 'leasing_authority', waitingMs: 4 * DAY, waitingBusinessMs: 2 * DAY }))).toEqual({ text: '2 天', warn: false });
  });

  it('出租權源項目超過 1 個工作日時標警示，不加「超過 3 日」', () => {
    expect(queueWaiting(item({ type: 'leasing_authority', waitingMs: 6 * DAY, waitingBusinessMs: 4 * DAY, overdue: true }))).toEqual({ text: '4 天', warn: true });
  });

  it('其餘項目算日曆日，不看工作日', () => {
    expect(queueWaiting(item({ waitingMs: 2 * DAY, waitingBusinessMs: 5 * HOUR }))).toEqual({ text: '2 天', warn: false });
  });

  it('其餘項目剛好 3 日不標警示，超過 3 日加註並標警示', () => {
    expect(queueWaiting(item({ waitingMs: 3 * DAY }))).toEqual({ text: '3 天', warn: false });
    expect(queueWaiting(item({ waitingMs: 3 * DAY + 1 }))).toEqual({ text: '3 天（超過 3 日）', warn: true });
  });

  it('其餘項目不看 overdue', () => {
    expect(queueWaiting(item({ waitingMs: 2 * DAY, overdue: true })).warn).toBe(false);
  });
});

describe('狀態', () => {
  const label = (extra: Parameters<typeof item>[0]) => queueItemStatus(item(extra)).label;

  it('出租權源項目有自己的狀態：待核對、超過 1 個工作日、待處理', () => {
    const leasing = { type: 'leasing_authority' };
    expect(label({ ...leasing, overdue: true })).toBe('超過 1 個工作日');
    expect(label({ ...leasing, overdue: true, summary: { held: true } })).toBe('待處理');
    expect(label({ ...leasing, status: 'resolved', resolution: 'match' })).not.toBe(label({ ...leasing, status: 'resolved', resolution: 'mismatch' }));
  });

  it('其餘項目只有待核對與已結案，不因逾時或結果而變', () => {
    expect(label({ overdue: true })).toBe('待核對');
    expect(label({ type: 'anchor_rekey', overdue: true })).toBe('待核對');
    expect(label({ status: 'resolved', resolution: 'mismatch' })).toBe('已結案');
  });
});
