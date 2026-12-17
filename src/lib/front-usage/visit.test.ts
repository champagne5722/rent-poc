import { describe, expect, it } from 'vitest';
import { parseUsage } from './events';
import { countOnce, currentVisit, VISIT_IDLE_MS } from './visit';

const T0 = 1_800_000_000_000;
const stored = (over = {}) => JSON.stringify({ id: 'old', last: T0, opened: ['A'], inquired: ['B'], ...over });
const at = (value: string | null, now: number) => currentVisit(value, now, () => 'new');

describe('一次造訪', () => {
  it('30 分鐘內有動作就是同一次，並延長時間', () => {
    expect(at(stored(), T0 + VISIT_IDLE_MS)).toEqual({ id: 'old', last: T0 + VISIT_IDLE_MS, opened: ['A'], inquired: ['B'] });
  });
  it('超過 30 分鐘換新的編號，點進過的租屋重新算，送過的詢問仍然不重算', () => {
    expect(at(stored(), T0 + VISIT_IDLE_MS + 1)).toEqual({ id: 'new', last: T0 + VISIT_IDLE_MS + 1, opened: [], inquired: ['B'] });
  });
  it('沒有紀錄或格式壞掉時是新的造訪', () => {
    for (const value of [null, '{', '1', '{"id":1}']) expect(at(value, T0).id).toBe('new');
  });
  it('同一間租屋只有第一次算', () => {
    const first = countOnce(at(null, T0), 'opened', 'A');
    expect(first.first).toBe(true);
    expect(countOnce(first.visit, 'opened', 'A').first).toBe(false);
    expect(countOnce(first.visit, 'opened', 'C').first).toBe(true);
  });
});

describe('瀏覽器送來的事件', () => {
  const visit = '3f2b8c1e-5a77-4c0e-9d55-0a1b2c3d4e5f';
  it('四種事件收下，只留事件、來源與造訪編號', () => {
    expect(parseUsage({ event: 'search_view', visit, name: '小林' })).toEqual({ event: 'search_view', source: null, visit });
    expect(parseUsage({ event: 'listing_open', source: 'map', visit })).toEqual({ event: 'listing_open', source: 'map', visit });
  });
  it.each([
    ['不認得的事件', { event: 'scroll', visit }],
    ['發布的結果只能由伺服端記', { event: 'publish_result', visit }],
    ['點進租屋頁沒有來源', { event: 'listing_open', visit }],
    ['其他事件帶了來源', { event: 'map_use', source: 'map', visit }],
    ['造訪編號不是隨機編號', { event: 'map_use', visit: 'lin@example.com' }],
    ['不是物件', 'x'],
  ])('%s時不收', (_name, body) => {
    expect(parseUsage(body)).toBeNull();
  });
});
