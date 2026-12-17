// 測試用的委託租賃契約欄位：全部填完，沒有檢核問題。

import { blankLettingMandate } from './index';
import type { LettingMandateFields } from './types';

export const REVIEW_DELIVERED_ON = '2026-12-18';

export const LETTING: LettingMandateFields = {
  ...blankLettingMandate(),
  mandatorName: '林屋主',
  mandatorEmail: 'owner@example.com',
  mandatorContact: { phone: '0900-000-000', mailingAddress: '臺北市大安區和平東路 2 號', registeredAddress: '臺北市大安區和平東路 2 號' },
  mandataryName: '安居不動產經紀有限公司',
  mandataryEmail: 'ops@example.com',
  mandatary: { phone: '02-0000-0000', mailingAddress: '臺北市中正區測試路 1 號', registeredAddress: '臺北市中正區測試路 1 號', representative: '王負責', taxId: '00000000' },
  broker: { name: '張經紀', phone: '02-0000-0000', mailingAddress: '臺北市中正區測試路 1 號', registeredAddress: '', certificateNo: '測試字第 1 號' },
  property: {
    owners: '林屋主', address: '臺北市信義區松仁路 1 號 5 樓', completedOn: '2005-03-01', mainArea: 66.5, annexArea: 8.2, sharedArea: 20,
    buildingNo: '信義段一小段 1 建號', rightsScope: '全部', sharedBuildingNo: '信義段一小段 2 建號', sharedRightsScope: '100 分之 1',
    encumbrance: '有，抵押權', occupancy: '有，現有承租人', note: '',
  },
  parking: { position: 'under', access: 'ramp', accessLevel: '1', kind: 'flat', level: '2', number: '15' },
  use: { wholeHouse: true, floor: '', rooms: '', roomNo: '', parking: 'whole', parkingTime: '', other: '' },
  condition: { kind: 'tenanted', tenantName: '陳小姐', tenancyEnd: '2027-01-31', note: '' },
  equipment: [{ name: '冷氣', quantity: 2 }, { name: '瓦斯爐', quantity: 1 }, { name: '空氣清淨機', quantity: 1 }],
  termStart: '2027-01-01',
  termEnd: '2027-06-30',
  rent: 30000,
  collectEvery: { unit: 'month', count: 1 },
  paymentMethod: 'cash',
  deposit: 60000,
  purpose: '住宅',
  subletting: 'not_allowed',
  leaseTerm: { unit: 'year', count: 1 },
  feeMonths: 1,
  feeOnSigningPercent: 50,
  feeOnDeliveryPercent: 50,
  mandatorSubleasing: 'none',
  handoverItems: '社區磁扣',
  depositCollection: 'agreed',
  forfeitedDepositPercent: 50,
  advertising: 'agreed',
  dispute: 'court',
};
