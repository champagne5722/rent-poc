import type { PartyCode, TenantCode } from './codes';

// 所有權人與關係人（規格 1.1、2.1）。自然人只存遮罩姓名，法人存完整名稱。
// 統編用檢查碼不成立的 8 碼。規格沒有給信託受託人與外部所有權人的統編，補 00000012、00000013。

export interface PartyRec {
  code: PartyCode;
  name: string;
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
  { code: 'PT-LIN', name: '林○萱', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-CHEN-MING', name: '陳○明', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-CHEN-HUA', name: '陳○華', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-CHEN-MEI', name: '陳○美', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-CHEN-AN', name: '陳○安', kind: 'natural', minor: true, guardian: 'PT-CHEN-MING', hasAccount: false, note: '示範資料' },
  { code: 'PT-SU', name: '蘇○德', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-WANG', name: '王○宏', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-HUANG-TING', name: '黃○婷', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-HUANG-LING', name: '黃○玲', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-CHANG', name: '張○德', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-TRUST', name: '示範信託商業銀行股份有限公司', kind: 'legal', taxId: '00000012', hasAccount: false, note: '示範資料' },
  { code: 'PT-LEE', name: '李○妹', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-ZENG', name: '曾○傑', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-LUO-TING', name: '羅○婷', kind: 'natural', hasAccount: true, note: '示範資料' },
  { code: 'PT-LUO-XIONG', name: '羅○雄', kind: 'natural', hasAccount: false, note: '示範資料' },
  { code: 'PT-HAOJU', name: '好居投資股份有限公司', kind: 'legal', taxId: '00000011', representative: 'PT-SU', hasAccount: false, note: '示範資料' },
  { code: 'PT-APPLIANCE-CO', name: '示範家電租賃有限公司', kind: 'legal', taxId: '00000013', hasAccount: false, note: '示範資料' },
] as const satisfies readonly PartyRec[];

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
