import type { AssetOverviewFacts, OverviewProperty } from './facts';

// 把資產總覽每一種寫法都走到的資料，只給測試用（用詞登記表的檢查、畫面的測試）。
// 地址是假的；天數與件數挑在每個分支的兩側：今天與幾天前、一間與好幾間、三種登錄申請的步驟、五種契約、三種輪到誰簽。

const property = (id: string, over: Partial<OverviewProperty>): OverviewProperty => ({
  id,
  address: `測試市測試區測試路 ${id} 號`,
  href: `/properties/${id}`,
  registration: null,
  units: [{ label: null, rented: true, vacantDays: null }],
  repairs: [],
  leases: [],
  signings: [],
  ...over,
});

export const EVERY_CASE_FACTS: AssetOverviewFacts = {
  movables: 3,
  properties: [
    property('1', {
      units: [
        { label: 'A 房', rented: true, vacantDays: null },
        { label: 'B 房', rented: false, vacantDays: 77 },
        { label: 'C 房', rented: false, vacantDays: 45 },
        { label: 'D 房', rented: false, vacantDays: null },
      ],
      repairs: [{ unitLabel: 'A 房', openDays: 20 }, { unitLabel: 'A 房', openDays: 3 }],
      leases: [{ unitLabel: 'A 房', endsOn: '2027-01-19', daysLeft: 30, renewing: false }],
      signings: [
        { unitLabel: 'B 房', contract: 'lease', turn: 'party_b', sentDaysAgo: 5 },
        { unitLabel: 'C 房', contract: 'lease', turn: 'practitioner', sentDaysAgo: 0 },
      ],
    }),
    property('2', {
      leases: [{ unitLabel: null, endsOn: '2026-12-20', daysLeft: 0, renewing: false }],
      signings: [{ unitLabel: null, contract: 'management', turn: 'party_a', sentDaysAgo: null }],
    }),
    property('3', {
      leases: [{ unitLabel: null, endsOn: '2027-03-01', daysLeft: 71, renewing: true }],
      signings: [{ unitLabel: null, contract: 'master_lease', turn: 'party_b', sentDaysAgo: 2 }],
    }),
    property('4', { units: [{ label: null, rented: false, vacantDays: 10 }], signings: [{ unitLabel: null, contract: 'letting_mandate', turn: 'party_b', sentDaysAgo: 1 }] }),
    property('5', { signings: [{ unitLabel: null, contract: 'sublease', turn: 'party_a', sentDaysAgo: 4 }] }),
    property('6', { leases: [{ unitLabel: null, endsOn: '2027-12-31', daysLeft: 376, renewing: false }] }),
    property('7', { href: null, registration: 'under_review', units: [] }),
  ],
};

/** 只有登錄申請、還沒有成立的物件：三種步驟各一份。 */
export const ONLY_REGISTRATIONS_FACTS: AssetOverviewFacts = {
  movables: 0,
  properties: [
    property('7', { href: null, registration: 'awaiting_transcript', units: [] }),
    property('8', { href: null, registration: 'under_review', units: [] }),
    property('9', { href: null, registration: 'failed', units: [] }),
  ],
};
