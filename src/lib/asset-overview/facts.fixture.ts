import type { AssetOverviewFacts, OverviewMovable, OverviewProperty } from './facts';

// 把資產總覽每一種寫法都走到的資料，只給測試用（用詞登記表的檢查、畫面的測試）。
// 地址是假的；天數與件數挑在每個分支的兩側：今天與幾天前、一間與好幾間、三種登錄申請的步驟、五種契約、三種輪到誰簽、
// 物件與動產的修繕（含同一筆修繕連到自己動產的）、放在與沒有放在租賃單位裡的動產、服務。

const property = (id: string, over: Partial<OverviewProperty>): OverviewProperty => ({
  id,
  address: `測試市測試區測試路 ${id} 號`,
  href: `/properties/${id}`,
  registration: null,
  registrationDays: null,
  entrusted: false,
  units: [{ label: null, rented: true, vacantDays: null }],
  repairs: [],
  leases: [],
  signings: [],
  ...over,
});

const movable = (id: string, over: Partial<OverviewMovable>): OverviewMovable => ({
  id,
  title: `測試動產 ${id}`,
  category: '家電',
  kind: '冷氣',
  nature: 'physical',
  inUnit: true,
  place: '測試市測試區測試路 1 號 › A 房',
  repairs: [],
  ...over,
});

export const EVERY_CASE_FACTS: AssetOverviewFacts = {
  activeContracts: 4,
  movables: [
    // 20 天的那一筆修繕在物件 1 的 A 房，連到這件動產：只列一次，列在動產
    movable('M1', { repairs: [{ openDays: 20 }] }),
    movable('M2', { category: '家具', repairs: [{ openDays: 0 }] }),
    movable('M3', { category: '家具', inUnit: false, place: null }),
    movable('S1', { category: '服務', kind: '網路', nature: 'service', inUnit: false, place: null }),
    movable('S2', { category: '服務', kind: '網路', nature: 'service' }),
    movable('S3', { category: '服務', kind: '第四台', nature: 'service' }),
  ],
  properties: [
    property('1', {
      units: [
        { label: 'A 房', rented: true, vacantDays: null },
        { label: 'B 房', rented: false, vacantDays: 77 },
        { label: 'C 房', rented: false, vacantDays: 45 },
        { label: 'D 房', rented: false, vacantDays: null },
      ],
      repairs: [{ unitLabel: 'A 房', openDays: 20, movableId: 'M1' }, { unitLabel: 'A 房', openDays: 3, movableId: null }, { unitLabel: 'B 房', openDays: 16, movableId: 'NOT-MINE' }],
      leases: [{ unitLabel: 'A 房', contract: 'lease', endsOn: '2027-01-19', daysLeft: 30, renewing: false }],
      signings: [
        { unitLabel: 'B 房', contract: 'lease', turn: 'party_b', sentDaysAgo: 5 },
        { unitLabel: 'C 房', contract: 'lease', turn: 'practitioner', sentDaysAgo: 0 },
      ],
    }),
    property('2', {
      leases: [{ unitLabel: null, contract: 'sublease', endsOn: '2026-12-20', daysLeft: 0, renewing: false }],
      signings: [{ unitLabel: null, contract: 'management', turn: 'party_a', sentDaysAgo: null }],
    }),
    property('3', {
      entrusted: true,
      leases: [{ unitLabel: null, contract: 'master_lease', endsOn: '2027-03-01', daysLeft: 71, renewing: true }],
      signings: [{ unitLabel: null, contract: 'master_lease', turn: 'party_b', sentDaysAgo: 2 }],
    }),
    property('4', { units: [{ label: null, rented: false, vacantDays: 10 }], signings: [{ unitLabel: null, contract: 'letting_mandate', turn: 'party_b', sentDaysAgo: 1 }] }),
    property('5', { signings: [{ unitLabel: null, contract: 'sublease', turn: 'party_a', sentDaysAgo: 4 }] }),
    property('6', { leases: [{ unitLabel: null, contract: 'lease', endsOn: '2027-12-31', daysLeft: 376, renewing: false }] }),
    property('7', { href: null, registration: 'under_review', registrationDays: 2, units: [] }),
  ],
};

/** 只有登錄申請、還沒有成立的物件：三種步驟各一份。 */
export const ONLY_REGISTRATIONS_FACTS: AssetOverviewFacts = {
  activeContracts: 0,
  movables: [],
  properties: [
    property('7', { href: null, registration: 'awaiting_transcript', registrationDays: 6, units: [] }),
    property('8', { href: null, registration: 'under_review', registrationDays: 3, units: [] }),
    property('9', { href: null, registration: 'failed', registrationDays: 9, units: [] }),
    // 讀不到申請日的申請沒有天數，不列在要處理
    property('10', { href: null, registration: 'failed', units: [] }),
  ],
};
