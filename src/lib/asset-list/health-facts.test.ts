import { describe, expect, it } from 'vitest';
import { rentableUnitsOf } from './health-facts';

// 兩頁共用的租賃單位規則（#963）。
const u = (id: string, type: string | null, archived: string | null = null) => ({ id, archived_at: archived, unit: type === null ? null : { unit_type: type } });

describe('rentableUnitsOf', () => {
  it('沒有分租單位時，整戶是租賃單位', () => {
    expect(rentableUnitsOf([u('W', 'whole')]).map((x) => x.id)).toEqual(['W']);
  });
  it('切成分租單位後，整戶不再單獨出租', () => {
    expect(rentableUnitsOf([u('W', 'whole'), u('S1', 'sublet'), u('S2', 'sublet')]).map((x) => x.id)).toEqual(['S1', 'S2']);
  });
  it('已封存的單位不算', () => {
    expect(rentableUnitsOf([u('W', 'whole', '2026-01-01T00:00:00Z'), u('S1', 'sublet')]).map((x) => x.id)).toEqual(['S1']);
  });
});
