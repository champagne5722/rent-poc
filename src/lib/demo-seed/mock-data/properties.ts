import type { AccountEmail, OrgCode, PartyCode, PropertyCode, ReviewItemCode, UnitCode } from './codes';
import type { SpecDate } from './dates';

// 不動產：物件與租賃單位（規格 2.1）。坪數是室內坪數。
// 門牌用真實的縣市、行政區與路段，號碼加註「（示範）」。建號從 99001 起，段碼 9999 不在段碼參照表內。

export type Fraction = readonly [numerator: number, denominator: number];

export interface HolderShare {
  party: PartyCode;
  share: Fraction;
}

export type HoldingForm = 'sole' | 'tenants_in_common' | 'joint_ownership' | 'trust';

export interface Holding {
  form: HoldingForm;
  holders: readonly HolderShare[];
  /** 公同共有的依據。 */
  basis?: 'inheritance' | 'partnership';
  /** 潛在應有部分（公同共有未分割時的均分推定）。 */
  potentialShares?: boolean;
  /** 未成年人與法定代理人；證明待營運端核對。 */
  guardianship?: { minor: PartyCode; guardian: PartyCode; proof: 'pending_review' | 'verified' };
  /** 信託：所有權人是信託受託人，關係人另記。 */
  trust?: { related: PartyCode; relatedRole: '委託人兼受益人' };
}

export type UnitKind = 'whole' | 'suite' | 'room';

export interface UnitRec {
  code: UnitCode;
  label: string;
  kind: UnitKind;
  defaultRent: number;
  /** 空置起日，只在沒有任何過去租約可推算時才填（規格 2.1 的 RE-02、RE-17）。 */
  vacantSince?: SpecDate;
}

export type PropertyStatus = 'established' | 'under_review' | 'returned_for_supplement';

export interface PropertyRec {
  code: PropertyCode;
  org: OrgCode;
  status: PropertyStatus;
  city: string;
  district: string;
  /** 路段加門牌號碼與樓層，號碼註明（示範）。 */
  address: string;
  areaPing: number | null;
  layout: string;
  anchor: { sectionCode: '9999'; buildingNo: string } | null;
  units: readonly UnitRec[];
  holding: Holding | null;
  note: string;
  purpose: string;
}

const sole = (party: PartyCode): Holding => ({ form: 'sole', holders: [{ party, share: [1, 1] }] });

export const PROPERTIES = [
  {
    code: 'RE-01', org: 'OW-LIN', status: 'established', city: '臺北市', district: '大安區', address: '和平東路二段（示範）18 號 5 樓',
    areaPing: 12, layout: '套房', anchor: { sectionCode: '9999', buildingNo: '99001' },
    units: [{ code: 'RE-01/0000', label: '整戶', kind: 'whole', defaultRent: 22000 }],
    holding: sole('PT-LIN'), note: '示範資料', purpose: '自管出租中；有一份已結案的代管舊約與完整的退租資料',
  },
  {
    code: 'RE-02', org: 'OW-LIN', status: 'established', city: '臺北市', district: '信義區', address: '松仁路（示範）36 號 7 樓',
    areaPing: 10, layout: '套房', anchor: { sectionCode: '9999', buildingNo: '99002' },
    units: [{ code: 'RE-02/0000', label: '整戶', kind: 'whole', defaultRent: 18000, vacantSince: '2026-11-01' }],
    holding: sole('PT-LIN'), note: '示範資料', purpose: '屋主自己刊登，空置中；收件有詢問',
  },
  {
    code: 'RE-03', org: 'OW-CHEN', status: 'established', city: '臺北市', district: '中山區', address: '民生東路三段（示範）52 號 4 樓',
    areaPing: 32, layout: '分租', anchor: { sectionCode: '9999', buildingNo: '99003' },
    units: [
      { code: 'RE-03/0001', label: '0001 套房', kind: 'suite', defaultRent: 12000 },
      { code: 'RE-03/0002', label: '0002 套房', kind: 'suite', defaultRent: 11500 },
      { code: 'RE-03/0003', label: '0003 雅房', kind: 'room', defaultRent: 9500 },
      { code: 'RE-03/0004', label: '0004 雅房', kind: 'room', defaultRent: 9000 },
    ],
    holding: {
      form: 'tenants_in_common',
      holders: [{ party: 'PT-CHEN-MING', share: [1, 2] }, { party: 'PT-CHEN-HUA', share: [1, 4] }, { party: 'PT-CHEN-MEI', share: [1, 4] }],
    },
    note: '示範資料', purpose: 'D 兼辦代租代管',
  },
  {
    code: 'RE-04', org: 'OW-CHEN', status: 'established', city: '新北市', district: '板橋區', address: '府中路（示範）9 號 3 樓',
    areaPing: 25, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99004' },
    units: [{ code: 'RE-04/0000', label: '整戶', kind: 'whole', defaultRent: 18000 }],
    holding: {
      form: 'joint_ownership', basis: 'inheritance', potentialShares: true,
      holders: [{ party: 'PT-CHEN-MING', share: [1, 4] }, { party: 'PT-CHEN-HUA', share: [1, 4] }, { party: 'PT-CHEN-MEI', share: [1, 4] }, { party: 'PT-CHEN-AN', share: [1, 4] }],
      guardianship: { minor: 'PT-CHEN-AN', guardian: 'PT-CHEN-MING', proof: 'pending_review' },
    },
    note: '示範資料', purpose: '自管的租賃案件卡在確認當事人',
  },
  {
    code: 'RE-05', org: 'OW-CHEN', status: 'established', city: '新北市', district: '新店區', address: '中正路（示範）120 號 5 樓',
    areaPing: 28, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99005' },
    units: [{ code: 'RE-05/0000', label: '整戶', kind: 'whole', defaultRent: 20000 }],
    holding: { form: 'tenants_in_common', holders: [{ party: 'PT-CHEN-MING', share: [1, 2] }, { party: 'PT-CHEN-HUA', share: [1, 2] }] },
    note: '示範資料', purpose: '代租交 C、代管交 A（兩家）',
  },
  {
    code: 'RE-06', org: 'OW-HUANG', status: 'established', city: '臺北市', district: '文山區', address: '木柵路一段（示範）77 號 3 樓',
    areaPing: 9, layout: '套房', anchor: { sectionCode: '9999', buildingNo: '99006' },
    units: [{ code: 'RE-06/0000', label: '整戶', kind: 'whole', defaultRent: 13500 }],
    holding: sole('PT-HUANG-TING'), note: '示範資料', purpose: '純代租（C）',
  },
  {
    code: 'RE-07', org: 'OW-WANG', status: 'established', city: '臺北市', district: '內湖區', address: '成功路四段（示範）15 號 6 樓',
    areaPing: 26, layout: '兩房', anchor: { sectionCode: '9999', buildingNo: '99007' },
    units: [{ code: 'RE-07/0000', label: '整戶', kind: 'whole', defaultRent: 28000 }],
    holding: sole('PT-WANG'), note: '示範資料', purpose: '純代管（A）；舊的委託租賃已到期',
  },
  {
    code: 'RE-08', org: 'OW-WANG', status: 'established', city: '臺北市', district: '南港區', address: '忠孝東路七段（示範）200 號 9 樓',
    areaPing: 11, layout: '套房', anchor: { sectionCode: '9999', buildingNo: '99008' },
    units: [{ code: 'RE-08/0000', label: '整戶', kind: 'whole', defaultRent: 16000 }],
    holding: sole('PT-WANG'), note: '示範資料', purpose: '自管舊約退租中；新的委託管理（A）與委託租賃（C）同時起步；屋主自己刊登',
  },
  {
    code: 'RE-09', org: 'OW-CHANG', status: 'established', city: '臺北市', district: '士林區', address: '天母東路（示範）8 號 4 樓',
    areaPing: 38, layout: '三房', anchor: { sectionCode: '9999', buildingNo: '99009' },
    units: [{ code: 'RE-09/0000', label: '整戶', kind: 'whole', defaultRent: 35000 }],
    holding: { form: 'trust', holders: [{ party: 'PT-TRUST', share: [1, 1] }], trust: { related: 'PT-CHANG', relatedRole: '委託人兼受益人' } },
    note: '示範資料', purpose: '包租案件卡在確認當事人',
  },
  {
    code: 'RE-10', org: 'OW-HAOJU', status: 'established', city: '新北市', district: '板橋區', address: '文化路一段（示範）66 號 4 樓',
    areaPing: 40, layout: '分租', anchor: { sectionCode: '9999', buildingNo: '99010' },
    units: [
      { code: 'RE-10/0001', label: '0001 套房', kind: 'suite', defaultRent: 7500 },
      { code: 'RE-10/0002', label: '0002 套房', kind: 'suite', defaultRent: 8500 },
      { code: 'RE-10/0003', label: '0003 套房', kind: 'suite', defaultRent: 8000 },
      { code: 'RE-10/0004', label: '0004 套房', kind: 'suite', defaultRent: 8500 },
      { code: 'RE-10/0005', label: '0005 套房', kind: 'suite', defaultRent: 9000 },
    ],
    holding: sole('PT-HAOJU'), note: '示範資料', purpose: '包租包管（B），包租已續約；五個房間的轉租各在不同步驟',
  },
  {
    code: 'RE-11', org: 'OW-HAOJU', status: 'established', city: '新北市', district: '板橋區', address: '文化路一段（示範）66 號 5 樓',
    areaPing: 25, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99011' },
    units: [{ code: 'RE-11/0000', label: '整戶', kind: 'whole', defaultRent: 20000 }],
    holding: sole('PT-HAOJU'), note: '示範資料', purpose: '包租案件簽署中',
  },
  {
    code: 'RE-12', org: 'OW-HAOJU', status: 'established', city: '新北市', district: '板橋區', address: '文化路一段（示範）66 號 6 樓',
    areaPing: 25, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99012' },
    units: [{ code: 'RE-12/0000', label: '整戶', kind: 'whole', defaultRent: 20000 }],
    holding: sole('PT-HAOJU'), note: '示範資料', purpose: '包租案件準備合約',
  },
  {
    code: 'RE-13', org: 'OW-HAOJU', status: 'established', city: '新北市', district: '三重區', address: '重新路三段（示範）41 號 3 樓',
    areaPing: 22, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99013' },
    units: [{ code: 'RE-13/0000', label: '整戶', kind: 'whole', defaultRent: 18000 }],
    holding: sole('PT-HAOJU'), note: '示範資料', purpose: '包租案件剛建立',
  },
  {
    code: 'RE-14', org: 'OW-LEE', status: 'established', city: '臺北市', district: '萬華區', address: '西園路一段（示範）150 號 4 樓',
    areaPing: 24, layout: '老公寓', anchor: { sectionCode: '9999', buildingNo: '99014' },
    units: [{ code: 'RE-14/0000', label: '整戶', kind: 'whole', defaultRent: 15000 }],
    holding: sole('PT-LEE'), note: '示範資料', purpose: 'E 的代辦申請已確認，委託管理案件剛建立',
  },
  {
    code: 'RE-15', org: 'OW-HUANG', status: 'established', city: '臺北市', district: '文山區', address: '興隆路二段（示範）88 號 2 樓',
    areaPing: 26, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99015' },
    units: [{ code: 'RE-15/0000', label: '整戶', kind: 'whole', defaultRent: 19000 }],
    holding: { form: 'tenants_in_common', holders: [{ party: 'PT-HUANG-TING', share: [1, 2] }, { party: 'PT-HUANG-LING', share: [1, 2] }] },
    note: '示範資料', purpose: '委託管理（A）與委託租賃（C）都卡在黃○玲的同意',
  },
  {
    code: 'RE-16', org: 'OW-CHANG', status: 'established', city: '臺北市', district: '北投區', address: '石牌路二段（示範）30 號 5 樓',
    areaPing: 24, layout: '兩房', anchor: { sectionCode: '9999', buildingNo: '99016' },
    units: [{ code: 'RE-16/0000', label: '整戶', kind: 'whole', defaultRent: 23000 }],
    holding: sole('PT-CHANG'), note: '示範資料', purpose: '委託管理（A）簽署中、委託租賃（C）準備合約',
  },
  {
    code: 'RE-17', org: 'OW-LIN', status: 'established', city: '臺北市', district: '中正區', address: '羅斯福路三段（示範）11 號 8 樓',
    areaPing: 10, layout: '套房', anchor: { sectionCode: '9999', buildingNo: '99017' },
    units: [{ code: 'RE-17/0000', label: '整戶', kind: 'whole', defaultRent: 17000, vacantSince: '2026-10-01' }],
    holding: sole('PT-LIN'), note: '示範資料', purpose: '只委託 D 招租，委託租賃簽署中',
  },
  {
    code: 'RE-18', org: 'OW-HAOJU', status: 'established', city: '新北市', district: '新莊區', address: '中正路（示範）500 號 7 樓',
    areaPing: 27, layout: '整戶', anchor: { sectionCode: '9999', buildingNo: '99018' },
    units: [{ code: 'RE-18/0000', label: '整戶', kind: 'whole', defaultRent: 19000 }],
    holding: sole('PT-HAOJU'), note: '示範資料', purpose: '住宅包租申請待 B 處理（在 B 的收件）',
  },
  {
    code: 'RA-19', org: 'OW-HUANG', status: 'under_review', city: '臺北市', district: '大安區', address: '辛亥路三段（示範）5 號 3 樓',
    areaPing: null, layout: '', anchor: null, units: [], holding: null,
    note: '示範資料', purpose: '登錄申請審核中，謄本已送，在營運端的產權審核',
  },
  {
    code: 'RA-20', org: 'OW-WANG', status: 'returned_for_supplement', city: '臺北市', district: '松山區', address: '八德路四段（示範）99 號 2 樓',
    areaPing: null, layout: '', anchor: null, units: [], holding: null,
    note: '示範資料', purpose: '登錄申請被退回補件（申請階段能修改）',
  },
] as const satisfies readonly PropertyRec[];

export type PropertyData = (typeof PROPERTIES)[number];

// 營運端審核中心要有的項目（規格 2.1 末段、第 6 節第 17 項）。
export type ReviewItemKind = 'paper_consent' | 'guardian_proof' | 'employment' | 'registration_review' | 'registration_returned';

export interface ReviewItemRec {
  code: ReviewItemCode;
  kind: ReviewItemKind;
  /** 對象的代號：物件、帳號或所有權人。 */
  property?: PropertyCode;
  party?: PartyCode;
  account?: AccountEmail;
  note: string;
}

export const REVIEW_ITEMS = [
  { code: 'RV-01', kind: 'paper_consent', property: 'RE-04', party: 'PT-CHEN-MEI', note: '陳○美的紙本同意書待核對' },
  { code: 'RV-02', kind: 'guardian_proof', property: 'RE-04', party: 'PT-CHEN-AN', note: '陳○安的法定代理關係證明待核對' },
  { code: 'RV-03', kind: 'employment', account: 'a.pm3@example.com', note: 'A 新進的管理人員，證書已登錄、任職待核對' },
  { code: 'RV-04', kind: 'registration_review', property: 'RA-19', note: '登錄申請審核中，謄本已送' },
  { code: 'RV-05', kind: 'registration_returned', property: 'RA-20', note: '登錄申請被退回補件' },
] as const satisfies readonly ReviewItemRec[];
