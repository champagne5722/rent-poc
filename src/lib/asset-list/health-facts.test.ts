import { describe, expect, it } from 'vitest';
import { liveHealthInputOf, rentableUnitsOf } from './health-facts';
import type { HealthCase } from './live-health';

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

describe('liveHealthInputOf：兩頁組健康度輸入的同一個函式', () => {
  const draft: HealthCase = { kind: 'lease', state: 'draft', termStart: null, termEnd: null };
  it('每個租賃單位帶自己的案件、刊登起算日與未完成的修繕；沒有的給空值', () => {
    const input = liveHealthInputOf({
      today: '2026-12-18',
      ownershipChanged: true,
      unitIds: ['U1', 'U2'],
      casesOf: (id) => (id === 'U1' ? [draft] : []),
      listedSince: new Map([['U1', '2026-11-05']]),
      openRepairs: new Map([['U2', ['2026-11-01']]]),
      unconfirmedOf: () => 0,
    });
    expect(input).toEqual({
      today: '2026-12-18',
      ownershipChanged: true,
      unconfirmedMovables: 0,
      units: [
        { cases: [draft], listedSince: '2026-11-05', openRepairs: [] },
        { cases: [], listedSince: null, openRepairs: ['2026-11-01'] },
      ],
    });
  });
  it('動產待確認件數是各租賃單位的加總；不在租賃單位清單的動產不算', () => {
    const counts: Record<string, number> = { U1: 2, U2: 1, WHOLE: 5 };
    const input = liveHealthInputOf({ today: '2026-12-18', ownershipChanged: false, unitIds: ['U1', 'U2'], casesOf: () => [], unconfirmedOf: (id) => counts[id] ?? 0 });
    expect(input.unconfirmedMovables).toBe(3);
  });
});
