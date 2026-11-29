import { describe, expect, it, vi } from 'vitest';
import { certificateBadge } from '../registry-rules';
import { loadSeatBadges, type SeatBadgeRow } from './badges';

// MIL-189：載入函式把席位的 party ID 對到證書標章。標章查詢用假函式代替，資料庫端的規則由 practitioners.test.ts 守住。

const SLOT = 'lease.master_lease.practitioner';

describe('loadSeatBadges：席位對標章', () => {
  it('有標章：回該席位的標章，文字固定、帶核對日', async () => {
    const query = vi.fn<(partyIds: string[]) => Promise<SeatBadgeRow[]>>().mockResolvedValue([
      { partyId: 'party-chen', badge: certificateBadge('2026-11-20') },
    ]);
    const result = await loadSeatBadges({ [SLOT]: 'party-chen' }, query);
    expect(query).toHaveBeenCalledWith(['party-chen']);
    expect(result[SLOT]).toEqual({ text: '證書資料已核對', checkedOn: '2026-11-20', display: '證書資料已核對 2026-11-20' });
  });

  it('沒有標章：席位不在結果裡，不回任何替代文字', async () => {
    const result = await loadSeatBadges({ [SLOT]: 'party-chen' }, async () => []);
    expect(result).toEqual({});
  });

  it('同一人多張證書：取核對日最晚的一筆', async () => {
    const result = await loadSeatBadges({ [SLOT]: 'party-chen' }, async () => [
      { partyId: 'party-chen', badge: certificateBadge('2026-10-01') },
      { partyId: 'party-chen', badge: certificateBadge('2026-11-20') },
    ]);
    expect(result[SLOT].checkedOn).toBe('2026-11-20');
  });

  it('沒有已指派的席位：不查', async () => {
    const query = vi.fn<(partyIds: string[]) => Promise<SeatBadgeRow[]>>().mockResolvedValue([]);
    expect(await loadSeatBadges({}, query)).toEqual({});
    expect(query).not.toHaveBeenCalled();
  });
});
