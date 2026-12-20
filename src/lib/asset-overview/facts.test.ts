import { describe, expect, it } from 'vitest';
import { activeLeasesOf, countsOf, endingLeasesOf, isEntrusted, openRepairsOf, signingsOf, todosOf, type AssetOverviewFacts, type OverviewMovable, type OverviewProperty } from './facts';
import { EVERY_CASE_FACTS, ONLY_REGISTRATIONS_FACTS } from './facts.fixture';

// 資產總覽第三版的事實（#828）：三類資產的件數、要處理的排序、修繕歸到哪一件資產、90 天內到期的租約、簽署中的契約。

const property = (id: string, over: Partial<OverviewProperty>): OverviewProperty => ({ id, address: id, href: null, registration: null, registrationDays: null, entrusted: false, units: [], repairs: [], leases: [], signings: [], ...over });
const movable = (id: string, over: Partial<OverviewMovable>): OverviewMovable => ({ id, title: id, category: '家電', kind: '冷氣', nature: 'physical', inUnit: false, place: null, repairs: [], ...over });
const facts = (...properties: OverviewProperty[]): AssetOverviewFacts => ({ properties, movables: [], activeContracts: 0 });

describe('件數', () => {
  it('不動產數的是物件與登錄申請；出租中與空置數的是租賃單位；動產與服務數的是筆數', () => {
    expect(countsOf(EVERY_CASE_FACTS)).toEqual({
      properties: 7,
      movables: 3,
      services: 3,
      openRepairs: 4,
      rented: 5,
      vacant: 4,
      entrusted: 1,
      registrations: 1,
      movablesInUnit: 2,
      movablesNotInUnit: 1,
      movableCategories: [{ name: '家具', count: 2 }, { name: '家電', count: 1 }],
      serviceKinds: [{ name: '網路', count: 2 }, { name: '第四台', count: 1 }],
    });
  });

  it('委託業者管理：有生效中的委託管理或包租案件；草稿、已結束的與委託租賃不算', () => {
    const c = (kind: 'management' | 'master_lease' | 'letting_mandate' | 'lease', state: 'active' | 'draft' | 'closed') => ({ kind, state, termStart: null, termEnd: null });
    expect(isEntrusted([c('management', 'active')])).toBe(true);
    expect(isEntrusted([c('master_lease', 'active')])).toBe(true);
    expect(isEntrusted([c('management', 'draft'), c('master_lease', 'closed'), c('letting_mandate', 'active'), c('lease', 'active')])).toBe(false);
  });
});

describe('修繕中', () => {
  it('物件與動產一起列，報修最久的在前；連到自己動產的修繕只列一次，列在動產', () => {
    expect(openRepairsOf(EVERY_CASE_FACTS).map((r) => [r.subject.category, r.subject.title, r.openDays])).toEqual([
      ['movable', '測試動產 M1，測試市測試區測試路 1 號 › A 房', 20],
      // 連到的動產不是自己的（看不到那一筆動產）：列在物件
      ['property', '測試市測試區測試路 1 號 › B 房', 16],
      ['property', '測試市測試區測試路 1 號 › A 房', 3],
      ['movable', '測試動產 M2，測試市測試區測試路 1 號 › A 房', 0],
    ]);
  });

  it('動產沒有詳情頁，所以沒有連結；物件連到資產詳情', () => {
    const rows = openRepairsOf(EVERY_CASE_FACTS);
    expect(rows.filter((r) => r.subject.category === 'movable').every((r) => r.subject.href === null)).toBe(true);
    expect(rows.find((r) => r.subject.category === 'property')?.subject.href).toBe('/properties/1');
  });
});

describe('要處理', () => {
  it('門檻與資產列表相同：空置滿 30 天、報修超過 14 天、租約 60 天內到期而且沒有接續的案件', () => {
    const f = facts(
      property('a', { units: [{ label: null, rented: false, vacantDays: 29 }, { label: '甲', rented: false, vacantDays: 30 }, { label: '乙', rented: false, vacantDays: null }, { label: '丙', rented: true, vacantDays: null }] }),
      property('b', { repairs: [{ unitLabel: null, openDays: 14, movableId: null }, { unitLabel: null, openDays: 15, movableId: null }] }),
      property('c', {
        leases: [
          { unitLabel: null, contract: 'lease', endsOn: '2027-01-01', daysLeft: 60, renewing: false },
          { unitLabel: null, contract: 'lease', endsOn: '2027-01-02', daysLeft: 61, renewing: false },
          { unitLabel: null, contract: 'lease', endsOn: '2026-12-25', daysLeft: 5, renewing: true },
        ],
      }),
    );
    expect(todosOf(f).map((t) => [t.subject.id, t.subject.title, t.fact])).toEqual([
      ['c', 'c', { kind: 'lease-ending', daysLeft: 60, urgent: false }],
      ['b', 'b', { kind: 'repair-open', days: 15, urgent: false }],
      ['a', 'a › 甲', { kind: 'vacant', days: 30, urgent: false }],
    ]);
  });

  it('動產的修繕用同一個門檻：報修超過 14 天', () => {
    const f: AssetOverviewFacts = { properties: [], activeContracts: 0, movables: [movable('m1', { repairs: [{ openDays: 14 }] }), movable('m2', { repairs: [{ openDays: 15 }], inUnit: true, place: '某路 1 號' })] };
    expect(todosOf(f).map((t) => [t.subject.category, t.subject.title, t.fact])).toEqual([['movable', 'm2，某路 1 號', { kind: 'repair-open', days: 15, urgent: false }]]);
  });

  it('登錄申請：待交謄本與未通過的帶申請到今天的天數；平台核對中的不用屋主處理；讀不到申請日的不列', () => {
    expect(todosOf(ONLY_REGISTRATIONS_FACTS).map((t) => [t.subject.id, t.fact])).toEqual([
      ['9', { kind: 'registration-failed', days: 9, urgent: true }],
      ['7', { kind: 'registration-awaiting-transcript', days: 6, urgent: false }],
    ]);
  });

  it('依嚴重程度排序：空置超過 60 天最前面；其餘是快到期的租約、拖得久的修繕、空置；同一種裡快到期與拖得久的在前', () => {
    expect(todosOf(EVERY_CASE_FACTS).map((t) => t.fact)).toEqual([
      { kind: 'vacant', days: 77, urgent: true },
      { kind: 'lease-ending', daysLeft: 0, urgent: false },
      { kind: 'lease-ending', daysLeft: 30, urgent: false },
      { kind: 'repair-open', days: 20, urgent: false },
      { kind: 'repair-open', days: 16, urgent: false },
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
    expect(leases).toEqual([{ contract: 'lease', endsOn: '2027-01-19', daysLeft: 30, renewing: true }]);
  });
});

describe('簽署中', () => {
  it('送簽最久的在前；讀不到送簽日的排最後', () => {
    expect(signingsOf(EVERY_CASE_FACTS).map((s) => s.signing.sentDaysAgo)).toEqual([5, 4, 2, 1, 0, null]);
  });
});
