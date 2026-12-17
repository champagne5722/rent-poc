// 示範資料規格（E 線）的代號清單。全部資料檔用這裡的字面型別互相引用，
// 打錯代號時編譯失敗。每個清單另有測試保證和資料一一對應。

export const ORG_CODES = [
  'OW-LIN', 'OW-CHEN', 'OW-HAOJU', 'OW-WANG', 'OW-HUANG', 'OW-CHANG', 'OW-LEE',
  'A', 'B', 'C', 'D', 'E',
  'OPS',
] as const;
export type OrgCode = (typeof ORG_CODES)[number];

// 所有權人、關係人與外部所有權人。承租人另有 TENANT_CODES。
export const PARTY_CODES = [
  'PT-LIN', 'PT-CHEN-MING', 'PT-CHEN-HUA', 'PT-CHEN-MEI', 'PT-CHEN-AN', 'PT-SU',
  'PT-WANG', 'PT-HUANG-TING', 'PT-HUANG-LING', 'PT-CHANG', 'PT-TRUST', 'PT-LEE',
  'PT-ZENG', 'PT-LUO-TING', 'PT-LUO-XIONG', 'PT-HAOJU', 'PT-APPLIANCE-CO',
] as const;
export type PartyCode = (typeof PARTY_CODES)[number];

export const TENANT_CODES = [
  'T01', 'T02', 'T03', 'T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10', 'T11', 'T12', 'T13', 'T14', 'T15', 'T16', 'T17',
] as const;
export type TenantCode = (typeof TENANT_CODES)[number];

export const ACCOUNT_EMAILS = [
  'lin@example.com',
  'chen.ming@example.com', 'chen.hua@example.com',
  'haoju.admin@example.com', 'haoju.staff@example.com',
  'wang@example.com', 'huang@example.com', 'chang@example.com',
  'lee.proxy@example.com',
  'accountant@example.com',
  'a.admin@example.com', 'a.pm1@example.com', 'a.pm2@example.com', 'a.pm3@example.com',
  'b.admin@example.com', 'b.pm@example.com',
  'c.admin@example.com', 'c.broker@example.com', 'c.agent@example.com',
  'd.admin@example.com', 'd.pm@example.com', 'd.broker@example.com',
  'e.partner1@example.com', 'e.partner2@example.com',
  'ops.reviewer@example.com', 'ops.lead@example.com', 'ops.support@example.com', 'ops.admin@example.com',
] as const;
export type AccountEmail = (typeof ACCOUNT_EMAILS)[number];

export const PROPERTY_CODES = [
  'RE-01', 'RE-02', 'RE-03', 'RE-04', 'RE-05', 'RE-06', 'RE-07', 'RE-08', 'RE-09',
  'RE-10', 'RE-11', 'RE-12', 'RE-13', 'RE-14', 'RE-15', 'RE-16', 'RE-17', 'RE-18',
  'RA-19', 'RA-20',
] as const;
export type PropertyCode = (typeof PROPERTY_CODES)[number];

export const UNIT_CODES = [
  'RE-01/0000', 'RE-02/0000',
  'RE-03/0001', 'RE-03/0002', 'RE-03/0003', 'RE-03/0004',
  'RE-04/0000', 'RE-05/0000', 'RE-06/0000', 'RE-07/0000', 'RE-08/0000', 'RE-09/0000',
  'RE-10/0001', 'RE-10/0002', 'RE-10/0003', 'RE-10/0004', 'RE-10/0005',
  'RE-11/0000', 'RE-12/0000', 'RE-13/0000', 'RE-14/0000', 'RE-15/0000', 'RE-16/0000', 'RE-17/0000', 'RE-18/0000',
] as const;
export type UnitCode = (typeof UNIT_CODES)[number];

export const MOVABLE_CODES = [
  'MV-01', 'MV-02', 'MV-03', 'MV-04', 'MV-05', 'MV-06', 'MV-07', 'MV-08', 'MV-09', 'MV-10', 'MV-11',
  'MV-20', 'MV-21', 'MV-22', 'MV-23', 'MV-24', 'MV-25', 'MV-26', 'MV-27', 'MV-28', 'MV-29', 'MV-30',
  'MV-40', 'MV-41',
  'MV-50', 'MV-51', 'MV-52', 'MV-53', 'MV-54', 'MV-55', 'MV-56', 'MV-57', 'MV-58', 'MV-59',
  'MV-60', 'MV-61',
  'MV-70', 'MV-71', 'MV-72',
  'MV-80',
] as const;
export type MovableCode = (typeof MOVABLE_CODES)[number];

export const CASE_CODES = [
  'L-01', 'L-02', 'L-03', 'L-04', 'L-05a', 'L-05b', 'L-05c', 'L-05d', 'L-05e', 'L-06a', 'L-06c', 'L-06d', 'L-06e', 'L-90',
  'M-01', 'M-02', 'M-03', 'M-04', 'M-05a', 'M-05b', 'M-05c', 'M-06a', 'M-06b',
  'P-01', 'P-02', 'P-03', 'P-04', 'P-05', 'P-06',
  'S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06a', 'S-06b',
  'R-01', 'R-02', 'R-03', 'R-04', 'R-05a', 'R-05b', 'R-05c', 'R-06b', 'R-06',
] as const;
export type CaseCode = (typeof CASE_CODES)[number];

export const REQUEST_CODES = ['RQ-01', 'RQ-02', 'RQ-03', 'RQ-04', 'RQ-05', 'RQ-06', 'RQ-07',
  'RQ-08', 'RQ-09', 'RQ-10', 'RQ-11', 'RQ-12', 'RQ-13', 'RQ-14', 'RQ-15', 'RQ-16', 'RQ-17', 'RQ-18', 'RQ-19', 'RQ-20', 'RQ-21', 'RQ-22', 'RQ-23', 'RQ-24', 'RQ-25', 'RQ-26',
] as const;
export type RequestCode = (typeof REQUEST_CODES)[number];

// 刊登代號依規格 3.4 表格的列序。
export const LISTING_CODES = ['LS-01', 'LS-02', 'LS-03', 'LS-04', 'LS-05', 'LS-06', 'LS-07', 'LS-08'] as const;
export type ListingCode = (typeof LISTING_CODES)[number];

export const INQUIRY_CODES = [
  'IQ-01', 'IQ-02', 'IQ-03', 'IQ-04', 'IQ-05', 'IQ-06', 'IQ-07', 'IQ-08', 'IQ-09', 'IQ-10', 'IQ-11',
] as const;
export type InquiryCode = (typeof INQUIRY_CODES)[number];

export const REPAIR_CODES = ['RP-01', 'RP-02', 'RP-03', 'RP-04', 'RP-05'] as const;
export type RepairCode = (typeof REPAIR_CODES)[number];

export const REVIEW_ITEM_CODES = ['RV-01', 'RV-02', 'RV-03', 'RV-04', 'RV-05'] as const;
export type ReviewItemCode = (typeof REVIEW_ITEM_CODES)[number];
