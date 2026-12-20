import { describe, expect, it } from 'vitest';
import { activeLeasesOf, countsOf, endingLeasesOf, signingsOf, todosOf, type AssetOverviewFacts, type OverviewProperty } from './facts';
import { EVERY_CASE_FACTS } from './facts.fixture';

// 資產總覽第二版的事實（#828）：四個數字、要處理的排序、90 天內到期的租約、簽署中的契約。

const property = (id: string, over: Partial<OverviewProperty>): OverviewProperty => ({ id, address: id, href: null, registration: null, units: [], repairs: [], leases: [], signings: [], ...over });
const facts = (...properties: OverviewProperty[]): AssetOverviewFacts => ({ properties, movables: 0 });

describe('四個數字', () => {
  it('出租中與空置數的是租賃單位；登錄申請不算', () => {
    expect(countsOf(EVERY_CASE_FACTS)).toEqual({ rented: 5, vacant: 4, endingLeases: 3, openRepairs: 2 });
  });
});

describe('要處理', () => {
  it('門檻與資產列表相同：空置滿 30 天、報修超過 14 天、租約 60 天內到期而且沒有接續的案件', () => {
    const f = facts(
      property('a', { units: [{ label: null, rented: false, vacantDays: 29 }, { label: '甲', rented: false, vacantDays: 30 }, { label: '乙', rented: false, vacantDays: null }, { label: '丙', rented: true, vacantDays: null }] }),
      property('b', { repairs: [{ unitLabel: null, openDays: 14 }, { unitLabel: null, openDays: 15 }] }),
      property('c', {
        leases: [
          { unitLabel: null, endsOn: '2027-01-01', daysLeft: 60, renewing: false },
          { unitLabel: null, endsOn: '2027-01-02', daysLeft: 61, renewing: false },
          { unitLabel: null, endsOn: '2026-12-25', daysLeft: 5, renewing: true },
        ],
      }),
    );
    expect(todosOf(f).map((t) => [t.property.id, t.unitLabel, t.fact])).toEqual([
      ['c', null, { kind: 'lease-ending', daysLeft: 60, urgent: false }],
      ['b', null, { kind: 'repair-open', days: 15, urgent: false }],
      ['a', '甲', { kind: 'vacant', days: 30, urgent: false }],
    ]);
  });

  it('依嚴重程度排序：空置超過 60 天最前面；其餘是快到期的租約、拖得久的修繕、空置；同一種裡快到期與拖得久的在前', () => {
    expect(todosOf(EVERY_CASE_FACTS).map((t) => t.fact)).toEqual([
      { kind: 'vacant', days: 77, urgent: true },
      { kind: 'lease-ending', daysLeft: 0, urgent: false },
      { kind: 'lease-ending', daysLeft: 30, urgent: false },
      { kind: 'repair-open', days: 20, urgent: false },
      { kind: 'vacant', days: 45, urgent: false },
    ]);
  });

  it('每一件都帶數字', () => {
    for (const { fact } of todosOf(EVERY_CASE_FACTS)) expect(typeof (fact.kind === 'lease-ending' ? fact.daysLeft : fact.days)).toBe('number');
  });
});

describe('90 天內到期的租約', () => {
  it('由近到遠，超過 90 天的不列；已有接續案件的照列', () => {
    expect(endingLeasesOf(EVERY_CASE_FACTS).map((e) => [e.lease.daysLeft, e.lease.renewing])).toEqual([[0, false], [30, false], [71, true]]);
  });

  it('只算生效中、今天以後到期的租約；委託管理不是租約', () => {
    const today = '2026-12-20';
    const leases = activeLeasesOf(
      [
        { kind: 'lease', state: 'active', termStart: '2026-01-01', termEnd: '2027-01-19' },
        { kind: 'lease', state: 'active', termStart: '2025-01-01', termEnd: '2026-12-19' },
        { kind: 'lease', state: 'closed', termStart: '2024-01-01', termEnd: '2027-02-01' },
        { kind: 'management', state: 'active', termStart: '2026-01-01', termEnd: '2027-01-01' },
        { kind: 'lease', state: 'draft', termStart: '2027-01-20', termEnd: '2028-01-19' },
      ],
      today,
    );
    expect(leases).toEqual([{ endsOn: '2027-01-19', daysLeft: 30, renewing: true }]);
  });
});

describe('簽署中', () => {
  it('送簽最久的在前；讀不到送簽日的排最後', () => {
    expect(signingsOf(EVERY_CASE_FACTS).map((s) => s.signing.sentDaysAgo)).toEqual([5, 4, 2, 1, 0, null]);
  });
});
