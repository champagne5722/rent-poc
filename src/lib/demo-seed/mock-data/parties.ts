import type { PartyCode, TenantCode } from './codes';

// 所有權人與關係人（規格 1.1、2.1）。自然人的 name 是遮罩姓名（謄本所有權部的寫法），法人存完整名稱。
// fullName 是自然人送件時主張的完整假姓名（#1286）：契約上屋主那一方印它，所以不得是遮罩姓名或 Email 前段（owner-names.test.ts 擋）。
// 統編用檢查碼不成立的 8 碼。規格沒有給信託受託人與外部所有權人的統編，補 00000012、00000013。

export interface PartyRec {
  code: PartyCode;
  name: string;
  /** 自然人送件時主張的完整假姓名。法人沒有這一欄，用 name。 */
  fullName?: string;
  kind: 'natural' | 'legal';
  taxId?: string;
  minor?: boolean;
  guardian?: PartyCode;
  representative?: PartyCode;
  /** 規格寫「沒有帳號」的所有權人。 */
  hasAccount: boolean;
  note: string;
}

export const PARTIES = [
  { code: 'PT-LIN', name: '林○萱', fullName: '林雅萱', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-CHEN-MING', name: '陳○明', fullName: '陳志明', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-CHEN-HUA', name: '陳○華', fullName: '陳建華', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-CHEN-MEI', name: '陳○美', fullName: '陳秀美', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-CHEN-AN', name: '陳○安', fullName: '陳子安', kind: 'natural', minor: true, guardian: 'PT-CHEN-MING', hasAccount: false, note: '示範資料' },
  { code: 'PT-SU', name: '蘇○德', fullName: '蘇明德', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-WANG', name: '王○宏', fullName: '王志宏', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-HUANG-TING', name: '黃○婷', fullName: '黃雅婷', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-HUANG-LING', name: '黃○玲', fullName: '黃美玲', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-CHANG', name: '張○德', fullName: '張文德', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-TRUST', name: '示範信託商業銀行股份有限公司', kind: 'legal', taxId: '00000012', hasAccount: false, note: '示範資料' },
  { code: 'PT-LEE', name: '李○妹', fullName: '李阿妹', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-ZENG', name: '曾○傑', fullName: '曾俊傑', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-LUO-TING', name: '羅○婷', fullName: '羅玉婷', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-LUO-XIONG', name: '羅○雄', fullName: '羅志雄', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-HAOJU', name: '好居投資股份有限公司', kind: 'legal', taxId: '00000011', representative: 'PT-SU', hasAccount: false, note: '示範資料' },
  { code: 'PT-APPLIANCE-CO', name: '示範家電租賃有限公司', kind: 'legal', taxId: '00000013', hasAccount: false, note: '示範資料' },
] as const satisfies readonly PartyRec[];

/** 送件時屋主主張的姓名：自然人是完整的假姓名，法人是名稱（#1286）。 */
export const claimedNameOf = (party: PartyRec): string => party.fullName ?? party.name;

// 承租人與次承租人（規格 1.4）：沒有帳號，只當合約當事人與簽署人。手機一律 0900-000-0xx。
export interface TenantRec {
  code: TenantCode;
  name: string;
  email: string;
  phone: string;
  /** 規格 1.4「在哪一件案件」的原文，給人讀。 */
  usedIn: string;
}

export const TENANTS = [
  { code: 'T01', name: '周家豪', email: 't.zhou@example.com', phone: '0900-000-001', usedIn: 'L-05a' },
  { code: 'T02', name: '江承恩', email: 't.jiang@example.com', phone: '0900-000-002', usedIn: 'L-06a' },
  { code: 'T03', name: '鄭雅文', email: 't.zheng@example.com', phone: '0900-000-003', usedIn: 'L-05b' },
  { code: 'T04', name: '許志偉', email: 't.xu@example.com', phone: '0900-000-004', usedIn: 'L-04' },
  { code: 'T05', name: '吳佩珊', email: 't.wu@example.com', phone: '0900-000-005', usedIn: 'L-03' },
  { code: 'T06', name: '何俊宏', email: 't.he@example.com', phone: '0900-000-006', usedIn: 'L-05c' },
  { code: 'T07', name: '楊淑芬', email: 't.yang@example.com', phone: '0900-000-007', usedIn: 'L-05d' },
  { code: 'T08', name: '謝明哲', email: 't.xie@example.com', phone: '0900-000-008', usedIn: 'L-05e' },
  { code: 'T09', name: '蔡宜庭', email: 't.cai@example.com', phone: '0900-000-009', usedIn: 'L-01' },
  { code: 'T10', name: '劉建宏', email: 't.liu@example.com', phone: '0900-000-010', usedIn: 'L-06d' },
  { code: 'T11', name: '高婉婷', email: 't.gao@example.com', phone: '0900-000-011', usedIn: 'L-06e' },
  { code: 'T12', name: '林冠宇', email: 't.lin2@example.com', phone: '0900-000-012', usedIn: 'L-06c' },
  { code: 'T13', name: '吳小涵', email: 't.wu2@example.com', phone: '0900-000-013', usedIn: 'S-05、S-06a' },
  { code: 'T14', name: '陳柏翰', email: 't.chen2@example.com', phone: '0900-000-014', usedIn: 'S-04' },
  { code: 'T15', name: '李宗翰', email: 't.li2@example.com', phone: '0900-000-015', usedIn: 'S-06b' },
  { code: 'T16', name: '方思妤', email: 't.fang@example.com', phone: '0900-000-016', usedIn: 'S-03' },
  { code: 'T17', name: '邱子晴', email: 't.qiu@example.com', phone: '0900-000-017', usedIn: 'S-02' },
] as const satisfies readonly TenantRec[];
