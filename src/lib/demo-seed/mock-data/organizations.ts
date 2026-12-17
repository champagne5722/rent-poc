import type { AccountEmail, OrgCode, PartyCode } from './codes';

// 組織與帳號（規格第 1 節）。所有 email 用 example.com（保留網域，收不到信，登入驗證碼看 /demo/otp）。

export type OrgSide = 'owner' | 'operator' | 'platform';
export type OrgForm = 'individual' | 'family' | 'corporate' | 'platform';
/** 管理方能力：租賃住宅代管業、租賃住宅包租業、不動產經紀業。 */
export type Capability = 'rental_management' | 'master_lease_business' | 'brokerage';

export interface OrgRec {
  code: OrgCode;
  name: string;
  side: OrgSide;
  form: OrgForm;
  taxId?: string;
  /** 個人型態另記商號（合夥）。 */
  firm?: { name: string; taxId: string; basis: 'partnership' };
  /** 這個組織名下的所有權人。 */
  ownerParties: readonly PartyCode[];
  /** 管理方才有：業別核對通過的能力。 */
  capabilities: readonly Capability[];
  /** 代辦帳號：由哪一家組織替屋主建立，沒有人能登入。 */
  proxyCreatedBy?: OrgCode;
  purpose: string;
}

export const ORGANIZATIONS = [
  { code: 'OW-LIN', name: '林小姐', side: 'owner', form: 'individual', ownerParties: ['PT-LIN'], capabilities: [], purpose: '多物件的個人屋主：自管、自己刊登、只委託招租各一間；動產最多' },
  { code: 'OW-CHEN', name: '陳家', side: 'owner', form: 'family', ownerParties: ['PT-CHEN-MING', 'PT-CHEN-HUA', 'PT-CHEN-MEI', 'PT-CHEN-AN'], capabilities: [], purpose: '共有、繼承未分割、法定代理、代租代管兩種做法' },
  { code: 'OW-HAOJU', name: '好居投資股份有限公司', side: 'owner', form: 'corporate', taxId: '00000011', ownerParties: ['PT-HAOJU'], capabilities: [], purpose: '法人屋主，整批交包租（一張申請、每個物件一件包租案件）' },
  { code: 'OW-WANG', name: '王先生', side: 'owner', form: 'individual', ownerParties: ['PT-WANG'], capabilities: [], purpose: '純代管；舊的委託租賃已到期；新物件同時交代租與代管' },
  { code: 'OW-HUANG', name: '黃小姐', side: 'owner', form: 'individual', ownerParties: ['PT-HUANG-TING', 'PT-HUANG-LING'], capabilities: [], purpose: '純代租；共有人同意的電子簽署卡住；一筆審核中的登錄申請' },
  { code: 'OW-CHANG', name: '張先生', side: 'owner', form: 'individual', ownerParties: ['PT-CHANG', 'PT-TRUST'], capabilities: [], purpose: '信託持有；委託管理在簽署中' },
  { code: 'OW-LEE', name: '李○妹（代辦帳號）', side: 'owner', form: 'individual', ownerParties: ['PT-LEE'], capabilities: [], proxyCreatedBy: 'E', purpose: '代辦申請（E 替不上線的屋主建立）' },
  { code: 'A', name: '安家租賃管理股份有限公司', side: 'operator', form: 'corporate', taxId: '00000001', ownerParties: [], capabilities: ['rental_management'], purpose: '只做代管：純代管、代租代管分屬兩家時的代管業者' },
  { code: 'B', name: '好室包租股份有限公司', side: 'operator', form: 'corporate', taxId: '00000002', ownerParties: [], capabilities: ['master_lease_business'], purpose: '包租包管；自己添購家具（動產）' },
  { code: 'C', name: '大城不動產經紀股份有限公司', side: 'operator', form: 'corporate', taxId: '00000003', ownerParties: [], capabilities: ['brokerage'], purpose: '只做代租：純代租、代租代管分屬兩家時的代租方' },
  { code: 'D', name: '全方位租賃股份有限公司', side: 'operator', form: 'corporate', taxId: '00000004', ownerParties: [], capabilities: ['rental_management', 'brokerage'], purpose: '同一家兼辦代租代管（仍是兩件案件）；在代管的租賃單位提供自己的動產' },
  { code: 'E', name: '小日子租賃工作室', side: 'operator', form: 'individual', taxId: '00000005', firm: { name: '小日子租賃工作室', taxId: '00000005', basis: 'partnership' }, ownerParties: ['PT-ZENG', 'PT-LUO-TING'], capabilities: ['rental_management'], purpose: '代辦申請；合夥商號的動產歸屬待確認；一件已終止的委託管理' },
  { code: 'OPS', name: '平台營運端', side: 'platform', form: 'platform', ownerParties: [], capabilities: [], purpose: '營運端帳號，與使用者分開' },
] as const satisfies readonly OrgRec[];

export type OrgRole = 'admin' | 'staff' | 'readonly';
export type PractitionerKind = 'rental_manager' | 'broker' | 'sales_agent';
export type OperatorDept = '審核部' | '客服部' | '資訊部';
export type OperatorRole = 'reviewer' | 'review_lead' | 'support' | 'sysadmin';

export interface AccountRec {
  email: AccountEmail;
  displayName?: string;
  memberships: readonly { org: OrgCode; role: OrgRole }[];
  /** 執業人員資格。employment 是任職核對的結果。 */
  practitioner?: { kind: PractitionerKind; fullTime: boolean; employment: 'verified' | 'pending' };
  operator?: { dept: OperatorDept; role: OperatorRole };
  /** 沒有人能登入的帳號（代辦帳號）。 */
  canLogin: boolean;
}

const m = (org: OrgCode, role: OrgRole) => ({ org, role }) as const;

export const ACCOUNTS = [
  { email: 'lin@example.com', memberships: [m('OW-LIN', 'admin')], canLogin: true },
  { email: 'chen.ming@example.com', memberships: [m('OW-CHEN', 'admin')], canLogin: true },
  { email: 'chen.hua@example.com', memberships: [m('OW-CHEN', 'staff')], canLogin: true },
  { email: 'haoju.admin@example.com', memberships: [m('OW-HAOJU', 'admin')], canLogin: true },
  { email: 'haoju.staff@example.com', memberships: [m('OW-HAOJU', 'staff')], canLogin: true },
  { email: 'wang@example.com', memberships: [m('OW-WANG', 'admin')], canLogin: true },
  { email: 'huang@example.com', memberships: [m('OW-HUANG', 'admin')], canLogin: true },
  { email: 'chang@example.com', memberships: [m('OW-CHANG', 'admin')], canLogin: true },
  { email: 'lee.proxy@example.com', memberships: [m('OW-LEE', 'admin')], canLogin: false },
  { email: 'accountant@example.com', displayName: '鄭小姐（會計師）', memberships: [m('OW-CHEN', 'readonly'), m('OW-HAOJU', 'readonly')], canLogin: true },
  { email: 'a.admin@example.com', memberships: [m('A', 'admin')], canLogin: true },
  { email: 'a.pm1@example.com', memberships: [m('A', 'staff')], practitioner: { kind: 'rental_manager', fullTime: true, employment: 'verified' }, canLogin: true },
  { email: 'a.pm2@example.com', memberships: [m('A', 'staff')], practitioner: { kind: 'rental_manager', fullTime: false, employment: 'verified' }, canLogin: true },
  { email: 'a.pm3@example.com', memberships: [m('A', 'staff')], practitioner: { kind: 'rental_manager', fullTime: false, employment: 'pending' }, canLogin: true },
  { email: 'b.admin@example.com', memberships: [m('B', 'admin')], canLogin: true },
  { email: 'b.pm@example.com', memberships: [m('B', 'staff')], practitioner: { kind: 'rental_manager', fullTime: true, employment: 'verified' }, canLogin: true },
  { email: 'c.admin@example.com', memberships: [m('C', 'admin')], canLogin: true },
  { email: 'c.broker@example.com', memberships: [m('C', 'staff')], practitioner: { kind: 'broker', fullTime: false, employment: 'verified' }, canLogin: true },
  { email: 'c.agent@example.com', memberships: [m('C', 'staff')], practitioner: { kind: 'sales_agent', fullTime: false, employment: 'verified' }, canLogin: true },
  { email: 'd.admin@example.com', memberships: [m('D', 'admin')], canLogin: true },
  { email: 'd.pm@example.com', memberships: [m('D', 'staff')], practitioner: { kind: 'rental_manager', fullTime: true, employment: 'verified' }, canLogin: true },
  { email: 'd.broker@example.com', memberships: [m('D', 'staff')], practitioner: { kind: 'broker', fullTime: false, employment: 'verified' }, canLogin: true },
  { email: 'e.partner1@example.com', memberships: [m('E', 'admin')], practitioner: { kind: 'rental_manager', fullTime: true, employment: 'verified' }, canLogin: true },
  { email: 'e.partner2@example.com', memberships: [m('E', 'staff')], canLogin: true },
  { email: 'ops.reviewer@example.com', memberships: [], operator: { dept: '審核部', role: 'reviewer' }, canLogin: true },
  { email: 'ops.lead@example.com', memberships: [], operator: { dept: '審核部', role: 'review_lead' }, canLogin: true },
  { email: 'ops.support@example.com', memberships: [], operator: { dept: '客服部', role: 'support' }, canLogin: true },
  { email: 'ops.admin@example.com', memberships: [], operator: { dept: '資訊部', role: 'sysadmin' }, canLogin: true },
] as const satisfies readonly AccountRec[];
