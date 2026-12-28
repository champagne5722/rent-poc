import { BUSINESS_DEFINITIONS, type CaseKind, type CaseLinkKind, type CaseState } from '../../case-model';
import type { AccountEmail, CaseCode, InquiryCode, ListingCode, MovableCode, OrgCode, PartyCode, RequestCode, TenantCode, UnitCode } from './codes';
import type { SpecDate } from './dates';

// 案件（規格 3.1、3.2）。名稱照 #587 定案（提案第 5 節）：
//   kind：lease、management、master_lease、sublease、letting_mandate
//   state：共用 draft、signing、active、aborted；lease、master_lease、sublease 另有 move_out、settling、closed；
//          management、letting_mandate 另有 terminated、expired
//          （包租案件沒有 terminated、expired：2026-12-18 定案，包租和租賃、轉租一樣退租、結算、結案，見 docs/data-model.md 4.1）
//   前提關係（case_links）：managed_under（代管租賃建在委託管理之下）、sublet_under（轉租建在包租之下）、
//          brokered_under（租賃由委託租賃的經紀業者居間成交）
// 骨幹步驟不存在資料庫，這裡的 step 是規格 3.1 的對應，測試檢查它能由 state 推出。
// 步驟 1（建立）是還沒有標的，這組資料的案件都已選好標的，所以草稿從步驟 2 起；已放棄的案件一律是步驟 6。
// 合約名稱不存資料，由 contractNameOf(kind) 取法定文件名（#586 定案）。

// 案件種類、狀態與前提關係的型別用 case-model 的匯出（#855），不在這裡重複定義。
export type { CaseKind, CaseState };
export type Step = 1 | 2 | 3 | 4 | 5 | 6;
export type LinkKind = CaseLinkKind;
export type ManagementScopeItem = 'rent_collection' | 'deposit_management' | 'repair' | 'handover';

/** 法定文件名取自 case-model 的業務定義（#586 定案的名稱）。labels 的正本併入後改讀 labels。 */
export const CONTRACT_NAMES: Record<CaseKind, string> = Object.fromEntries(
  (Object.keys(BUSINESS_DEFINITIONS) as CaseKind[]).map((kind) => [kind, BUSINESS_DEFINITIONS[kind].documents.find((d) => d.documentType === 'contract')!.title]),
) as Record<CaseKind, string>;

export function contractNameOf(kind: CaseKind): string {
  return CONTRACT_NAMES[kind];
}

export type ActionKey =
  | 'confirm_parties' | 'complete_party_info' | 'prepare_contract' | 'fill_delivery_date' | 'send_for_signing'
  | 'sign' | 'consent' | 'ops_review' | 'provide_authorization' | 'finish_settlement' | 'sign_settlement' | 'record_move_out';

/** 這件案件現在等誰。host 是主辦組織的承辦人。 */
export type Awaiting =
  | { kind: 'host'; action: ActionKey; dueOn?: SpecDate }
  | { kind: 'org'; org: OrgCode; action: ActionKey }
  | { kind: 'party'; party: PartyCode | TenantCode | 'ops'; action: ActionKey };

export interface CaseLink {
  kind: LinkKind;
  prerequisite: CaseCode;
}

export interface ConsentRec {
  party: PartyCode;
  method: 'e_sign' | 'paper' | 'guardian';
  status: 'signed' | 'awaiting_signature' | 'pending_review';
  /** 要求已送出的次數（簡訊與 email 各算一次）。 */
  requestsSent?: number;
  resent?: number;
}

export interface HandoverRec {
  method: 'confirm_link' | 'on_site';
  status: 'confirmed' | 'scheduled';
  on: SpecDate;
  note?: string;
  /** 點交當下有狀況的設備，用動產代號對到合約設備附件的那一列。沒列的都是使用正常。 */
  faults?: readonly { movable: MovableCode; condition: string }[];
}

export interface DisclosureSignature {
  role: '經紀人' | '出租人' | '承租人';
  signer: { kind: 'practitioner'; account: AccountEmail } | { kind: 'party'; party: PartyCode } | { kind: 'tenant'; tenant: TenantCode };
  signedOn: SpecDate;
}

interface CaseBase {
  code: CaseCode;
  host: OrgCode;
  state: CaseState;
  step: Step;
  assignee: AccountEmail;
  createdOn: SpecDate;
  units: readonly UnitCode[];
  links: readonly CaseLink[];
  fromRequest?: RequestCode;
  termStart?: SpecDate;
  termEnd?: SpecDate;
  /** 提前終止前原訂的結束日。 */
  originalTermEnd?: SpecDate;
  awaiting?: Awaiting;
  delivery?: { deliveredOn?: SpecDate; signableOn?: SpecDate };
  consents?: readonly ConsentRec[];
  note: string;
  summary: string;
}

export interface LeaseCase extends CaseBase {
  kind: 'lease';
  operatingMode: 'self_managed' | 'managed';
  lessee: TenantCode | null;
  rent: number | null;
  deposit: number | null;
  /** 居間的經紀業者與簽章的經紀人（ADR-0106 決議 8）。 */
  brokerage?: { org: OrgCode; broker: AccountEmail };
  fromInquiry?: InquiryCode;
  /** 仲介成交的不動產說明書：依序經紀人、出租人、承租人簽章（已完成）。 */
  propertyDisclosure?: readonly DisclosureSignature[];
  moveIn?: HandoverRec;
  moveOut?: HandoverRec;
  /** 委託管理結束之後接手的屋主組織（#1594）：退租、點交、結算與結案由他做。 */
  handledBy?: OrgCode;
}
export interface ManagementCase extends CaseBase {
  kind: 'management';
  owners: readonly PartyCode[];
  scope: readonly ManagementScopeItem[];
  feePercent: number;
}
export interface MasterLeaseCase extends CaseBase {
  kind: 'master_lease';
  lessor: PartyCode;
  lessorSigner?: PartyCode;
  masterRent: number;
  /** 約定押金：只當合約條件記。屋主與包租業者之間的押金在平台外處理（ADR-0051），沒有結算單與退還證明。 */
  agreedDeposit?: number;
  moveOut?: HandoverRec;
  endedReason?: 'term_expired';
}
export interface SubleaseCase extends CaseBase {
  kind: 'sublease';
  /** 通知出租人（條例第 29 條第 3 項）：生效日、書面通知的日期、出租人是否同意電子通知。 */
  lessorNotice?: { effectiveOn: SpecDate; notifiedOn?: SpecDate; lessorAcceptsElectronic?: boolean };
  sublessee: TenantCode | null;
  rent: number;
  deposit: number;
  moveIn?: HandoverRec;
  moveOut?: HandoverRec;
}
export interface LettingMandateCase extends CaseBase {
  kind: 'letting_mandate';
  owners: readonly PartyCode[];
  rent: number;
  serviceFee: number;
  designatedBroker?: AccountEmail;
  listing?: ListingCode;
}

export type CaseRec = LeaseCase | ManagementCase | MasterLeaseCase | SubleaseCase | LettingMandateCase;

const ALL_SCOPE = ['rent_collection', 'deposit_management', 'repair', 'handover'] as const;
const NOTE = '示範資料';

const signed = (party: PartyCode): ConsentRec => ({ party, method: 'e_sign', status: 'signed' });
/** RE-03 分別共有人與 RE-05 分別共有人的同意書，已完成。 */
const CONSENT_RE03: readonly ConsentRec[] = [signed('PT-CHEN-MING'), signed('PT-CHEN-HUA'), signed('PT-CHEN-MEI')];
const CONSENT_RE05: readonly ConsentRec[] = [signed('PT-CHEN-MING'), signed('PT-CHEN-HUA')];

export const CASES = [
  // 租賃案件
  { code: 'L-01', kind: 'lease', host: 'OW-LIN', state: 'draft', step: 3, assignee: 'lin@example.com', createdOn: '2026-11-26', units: ['RE-02/0000'], links: [], operatingMode: 'self_managed', lessee: 'T09', rent: 18000, deposit: 36000, termStart: '2027-01-01', termEnd: '2027-12-31', fromInquiry: 'IQ-03', awaiting: { kind: 'host', action: 'prepare_contract' }, note: NOTE, summary: '從詢問擬約建立，詢問改成已擬約' },
  { code: 'L-02', kind: 'lease', host: 'OW-CHEN', state: 'draft', step: 2, assignee: 'chen.ming@example.com', createdOn: '2026-12-05', units: ['RE-04/0000'], links: [], operatingMode: 'self_managed', lessee: null, rent: 18000, deposit: 36000, awaiting: { kind: 'party', party: 'ops', action: 'ops_review' }, consents: [{ party: 'PT-CHEN-MING', method: 'e_sign', status: 'signed' }, { party: 'PT-CHEN-HUA', method: 'e_sign', status: 'signed' }, { party: 'PT-CHEN-MEI', method: 'paper', status: 'pending_review' }, { party: 'PT-CHEN-AN', method: 'guardian', status: 'pending_review' }], note: NOTE, summary: '公同共有要全體同意；紙本同意書與法定代理證明待營運端核對' },
  { code: 'L-03', kind: 'lease', host: 'D', state: 'draft', step: 3, assignee: 'd.pm@example.com', createdOn: '2026-12-10', units: ['RE-03/0003'], links: [{ kind: 'managed_under', prerequisite: 'M-05b' }], operatingMode: 'managed', lessee: 'T05', rent: 9500, deposit: 19000, termStart: '2027-01-01', termEnd: '2027-12-31', awaiting: { kind: 'host', action: 'fill_delivery_date' }, consents: CONSENT_RE03, note: NOTE, summary: '合約草稿；不居間（見規格 3.2 註）；交付日未填' },
  { code: 'L-04', kind: 'lease', host: 'D', state: 'signing', step: 4, assignee: 'd.pm@example.com', createdOn: '2026-11-20', units: ['RE-03/0002'], links: [{ kind: 'managed_under', prerequisite: 'M-05b' }], operatingMode: 'managed', lessee: 'T04', rent: 11500, deposit: 23000, termStart: '2026-12-20', termEnd: '2027-12-19', delivery: { deliveredOn: '2026-12-10', signableOn: '2026-12-14' }, awaiting: { kind: 'party', party: 'T04', action: 'sign' }, consents: CONSENT_RE03, note: NOTE, summary: '第一份合約承租人拒簽（租金打錯），複製成新草稿後重送；現在輪到承租人簽' },
  { code: 'L-05a', kind: 'lease', host: 'OW-LIN', state: 'active', step: 5, assignee: 'lin@example.com', createdOn: '2026-09-01', units: ['RE-01/0000'], links: [], operatingMode: 'self_managed', lessee: 'T01', rent: 22000, deposit: 44000, termStart: '2026-09-15', termEnd: '2027-09-14', moveIn: { method: 'confirm_link', status: 'confirmed', on: '2026-09-15' }, note: NOTE, summary: '入住點交已由承租人用點交確認連結確認' },
  { code: 'L-05b', kind: 'lease', host: 'D', state: 'active', step: 5, assignee: 'd.pm@example.com', createdOn: '2026-01-10', units: ['RE-03/0001'], links: [{ kind: 'managed_under', prerequisite: 'M-05b' }, { kind: 'brokered_under', prerequisite: 'R-06b' }], operatingMode: 'managed', lessee: 'T03', rent: 12000, deposit: 24000, termStart: '2026-02-01', termEnd: '2027-01-31', brokerage: { org: 'D', broker: 'd.broker@example.com' }, moveIn: { method: 'confirm_link', status: 'confirmed', on: '2026-02-01' }, consents: CONSENT_RE03, propertyDisclosure: [{ role: '經紀人', signer: { kind: 'practitioner', account: 'd.broker@example.com' }, signedOn: '2026-01-18' }, { role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MING' }, signedOn: '2026-01-18' }, { role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-HUA' }, signedOn: '2026-01-18' }, { role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MEI' }, signedOn: '2026-01-19' }, { role: '承租人', signer: { kind: 'tenant', tenant: 'T03' }, signedOn: '2026-01-19' }], note: NOTE, summary: '居間：D 的委託租賃 R-06b（當時有效）；租約將到期' },
  { code: 'L-05c', kind: 'lease', host: 'A', state: 'active', step: 5, assignee: 'a.pm2@example.com', createdOn: '2026-10-10', units: ['RE-05/0000'], links: [{ kind: 'managed_under', prerequisite: 'M-05c' }, { kind: 'brokered_under', prerequisite: 'R-05c' }], operatingMode: 'managed', lessee: 'T06', rent: 20000, deposit: 40000, termStart: '2026-11-01', termEnd: '2027-10-31', brokerage: { org: 'C', broker: 'c.broker@example.com' }, fromInquiry: 'IQ-11', moveIn: { method: 'confirm_link', status: 'confirmed', on: '2026-11-01' }, consents: CONSENT_RE05, propertyDisclosure: [{ role: '經紀人', signer: { kind: 'practitioner', account: 'c.broker@example.com' }, signedOn: '2026-10-20' }, { role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MING' }, signedOn: '2026-10-20' }, { role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-HUA' }, signedOn: '2026-10-21' }, { role: '承租人', signer: { kind: 'tenant', tenant: 'T06' }, signedOn: '2026-10-21' }], note: NOTE, summary: '代租代管分屬兩家：C 居間，A 主辦；A 的委託範圍不含修繕' },
  { code: 'L-05d', kind: 'lease', host: 'OW-HUANG', state: 'active', step: 5, assignee: 'huang@example.com', createdOn: '2026-09-10', units: ['RE-06/0000'], links: [{ kind: 'brokered_under', prerequisite: 'R-05a' }], operatingMode: 'self_managed', lessee: 'T07', rent: 13500, deposit: 27000, termStart: '2026-10-01', termEnd: '2027-09-30', brokerage: { org: 'C', broker: 'c.broker@example.com' }, fromInquiry: 'IQ-08', moveIn: { method: 'confirm_link', status: 'confirmed', on: '2026-10-01' }, propertyDisclosure: [{ role: '經紀人', signer: { kind: 'practitioner', account: 'c.broker@example.com' }, signedOn: '2026-09-18' }, { role: '出租人', signer: { kind: 'party', party: 'PT-HUANG-TING' }, signedOn: '2026-09-18' }, { role: '承租人', signer: { kind: 'tenant', tenant: 'T07' }, signedOn: '2026-09-19' }], note: NOTE, summary: '純代租：C 居間，刊登在送簽時自動下架' },
  { code: 'L-05e', kind: 'lease', host: 'A', state: 'active', step: 5, assignee: 'a.pm1@example.com', createdOn: '2026-03-20', units: ['RE-07/0000'], links: [{ kind: 'managed_under', prerequisite: 'M-05a' }], operatingMode: 'managed', lessee: 'T08', rent: 28000, deposit: 56000, termStart: '2026-04-01', termEnd: '2027-03-31', moveIn: { method: 'confirm_link', status: 'confirmed', on: '2026-04-01' }, note: NOTE, summary: '純代管；12 月租金逾期' },
  { code: 'L-06a', kind: 'lease', host: 'A', state: 'closed', step: 6, assignee: 'a.pm2@example.com', createdOn: '2024-08-20', units: ['RE-01/0000'], links: [{ kind: 'managed_under', prerequisite: 'M-06a' }], operatingMode: 'managed', lessee: 'T02', rent: 21000, deposit: 42000, termStart: '2024-09-01', termEnd: '2026-08-31', moveIn: { method: 'confirm_link', status: 'confirmed', on: '2024-09-01' }, moveOut: { method: 'on_site', status: 'confirmed', on: '2026-08-31', note: '一台冷氣故障，之後汰換', faults: [{ movable: 'MV-01', condition: '一台故障，不會製冷；其餘使用正常' }] }, note: NOTE, summary: '退租點交、押金結算單、退還證明都已完成' },
  { code: 'L-06c', kind: 'lease', host: 'E', state: 'closed', step: 6, assignee: 'e.partner1@example.com', createdOn: '2025-03-20', units: ['RE-06/0000'], links: [{ kind: 'managed_under', prerequisite: 'M-06b' }], operatingMode: 'managed', lessee: 'T12', rent: 13000, deposit: 26000, termStart: '2025-04-01', termEnd: '2026-03-31', handledBy: 'OW-HUANG', note: NOTE, summary: '委託管理終止後由黃小姐接手，退租、結算與結案由她辦理' },
  { code: 'L-06d', kind: 'lease', host: 'D', state: 'settling', step: 6, assignee: 'd.pm@example.com', createdOn: '2025-11-20', units: ['RE-03/0004'], links: [{ kind: 'managed_under', prerequisite: 'M-05b' }], operatingMode: 'managed', lessee: 'T10', rent: 9000, deposit: 18000, termStart: '2025-12-01', termEnd: '2026-11-30', moveOut: { method: 'confirm_link', status: 'confirmed', on: '2026-11-30' }, awaiting: { kind: 'host', action: 'finish_settlement', dueOn: '2026-12-30' }, consents: CONSENT_RE03, note: NOTE, summary: '退租點交已確認；押金結算單草稿' },
  { code: 'L-06e', kind: 'lease', host: 'OW-WANG', state: 'move_out', step: 6, assignee: 'wang@example.com', createdOn: '2024-12-10', units: ['RE-08/0000'], links: [], operatingMode: 'self_managed', lessee: 'T11', rent: 16000, deposit: 32000, termStart: '2025-01-01', termEnd: '2026-12-31', moveOut: { method: 'on_site', status: 'scheduled', on: '2026-12-31' }, awaiting: { kind: 'host', action: 'record_move_out', dueOn: '2026-12-31' }, note: NOTE, summary: '退租點交排在期末，尚未記錄' },
  { code: 'L-90', kind: 'lease', host: 'OW-LIN', state: 'aborted', step: 6, assignee: 'lin@example.com', createdOn: '2026-11-10', units: ['RE-02/0000'], links: [], operatingMode: 'self_managed', lessee: null, rent: null, deposit: null, note: NOTE, summary: '建立後放棄（承租人改變主意），唯讀' },

  // 委託管理案件
  { code: 'M-01', kind: 'management', host: 'E', state: 'draft', step: 2, assignee: 'e.partner1@example.com', createdOn: '2026-12-16', units: ['RE-14/0000'], links: [], fromRequest: 'RQ-03', owners: ['PT-LEE'], scope: ALL_SCOPE, feePercent: 10, awaiting: { kind: 'host', action: 'confirm_parties' }, note: NOTE, summary: '代辦申請完成後案件成立；範圍為收租、押金管理、修繕、點交' },
  { code: 'M-02', kind: 'management', host: 'A', state: 'draft', step: 2, assignee: 'a.pm1@example.com', createdOn: '2026-12-14', units: ['RE-15/0000'], links: [], fromRequest: 'RQ-04', owners: ['PT-HUANG-TING', 'PT-HUANG-LING'], scope: ['rent_collection', 'repair', 'handover'], feePercent: 8, awaiting: { kind: 'party', party: 'PT-HUANG-LING', action: 'consent' }, consents: [{ party: 'PT-HUANG-LING', method: 'e_sign', status: 'awaiting_signature', requestsSent: 2, resent: 1 }], note: NOTE, summary: '黃○玲的同意簽署要求已送出（簡訊與 email 各一次），未簽；已補寄一次' },
  { code: 'M-03', kind: 'management', host: 'A', state: 'draft', step: 3, assignee: 'a.pm1@example.com', createdOn: '2026-12-10', fromRequest: 'RQ-08', units: ['RE-08/0000'], links: [], owners: ['PT-WANG'], scope: ALL_SCOPE, feePercent: 8, termStart: '2027-01-15', termEnd: '2029-01-14', delivery: { deliveredOn: '2026-12-16', signableOn: '2026-12-20' }, awaiting: { kind: 'host', action: 'send_for_signing', dueOn: '2026-12-20' }, note: NOTE, summary: '委託標的清單已填；審閱期中' },
  { code: 'M-04', kind: 'management', host: 'A', state: 'signing', step: 4, assignee: 'a.pm1@example.com', createdOn: '2026-12-12', fromRequest: 'RQ-09', units: ['RE-16/0000'], links: [], owners: ['PT-CHANG'], scope: ['rent_collection', 'deposit_management', 'handover'], feePercent: 8, termStart: '2027-01-01', termEnd: '2027-12-31', awaiting: { kind: 'org', org: 'OW-CHANG', action: 'sign' }, note: NOTE, summary: '輪到委託人簽（a.pm1 已簽章）' },
  { code: 'M-05a', kind: 'management', host: 'A', state: 'active', step: 5, assignee: 'a.pm1@example.com', createdOn: '2026-03-01', fromRequest: 'RQ-10', units: ['RE-07/0000'], links: [], owners: ['PT-WANG'], scope: ALL_SCOPE, feePercent: 8, termStart: '2026-03-15', termEnd: '2028-03-14', note: NOTE, summary: '純代管；底下 L-05e' },
  { code: 'M-05b', kind: 'management', host: 'D', state: 'active', step: 5, assignee: 'd.pm@example.com', createdOn: '2025-11-15', fromRequest: 'RQ-11', units: ['RE-03/0001', 'RE-03/0002', 'RE-03/0003', 'RE-03/0004'], links: [], owners: ['PT-CHEN-MING', 'PT-CHEN-HUA', 'PT-CHEN-MEI'], scope: ALL_SCOPE, feePercent: 9, termStart: '2025-12-01', termEnd: '2027-11-30', consents: CONSENT_RE03, note: NOTE, summary: '一件案件涵蓋四個房間；底下 L-03、L-04、L-05b、L-06d' },
  { code: 'M-05c', kind: 'management', host: 'A', state: 'active', step: 5, assignee: 'a.pm2@example.com', createdOn: '2026-10-01', fromRequest: 'RQ-12', units: ['RE-05/0000'], links: [], owners: ['PT-CHEN-MING', 'PT-CHEN-HUA'], scope: ALL_SCOPE, feePercent: 8, termStart: '2026-10-15', termEnd: '2027-10-14', consents: CONSENT_RE05, note: NOTE, summary: '代租代管分屬兩家的代管業者；底下 L-05c' },
  { code: 'M-06a', kind: 'management', host: 'A', state: 'expired', step: 6, assignee: 'a.pm2@example.com', createdOn: '2024-08-10', fromRequest: 'RQ-13', units: ['RE-01/0000'], links: [], owners: ['PT-LIN'], scope: ALL_SCOPE, feePercent: 8, termStart: '2024-08-15', termEnd: '2026-08-31', note: NOTE, summary: '底下 L-06a 已結案' },
  { code: 'M-06b', kind: 'management', host: 'E', state: 'terminated', step: 6, assignee: 'e.partner1@example.com', createdOn: '2025-03-01', fromRequest: 'RQ-14', units: ['RE-06/0000'], links: [], owners: ['PT-HUANG-TING'], scope: ALL_SCOPE, feePercent: 10, termStart: '2025-03-15', termEnd: '2026-02-28', originalTermEnd: '2027-03-14', note: NOTE, summary: '黃小姐提前終止；底下 L-06c 由屋主接手' },

  // 包租案件
  { code: 'P-01', kind: 'master_lease', host: 'B', state: 'draft', step: 2, assignee: 'b.pm@example.com', createdOn: '2026-12-12', units: ['RE-13/0000'], links: [], fromRequest: 'RQ-05', lessor: 'PT-HAOJU', masterRent: 14500, awaiting: { kind: 'host', action: 'confirm_parties' }, note: NOTE, summary: '一張住宅包租申請涵蓋三個物件，每個物件各成立一件' },
  { code: 'P-02', kind: 'master_lease', host: 'B', state: 'draft', step: 2, assignee: 'b.pm@example.com', createdOn: '2026-12-15', fromRequest: 'RQ-15', units: ['RE-09/0000'], links: [], lessor: 'PT-TRUST', masterRent: 28000, awaiting: { kind: 'org', org: 'OW-CHANG', action: 'provide_authorization' }, note: NOTE, summary: '申請由張先生送出，但所有權人是信託受託人；等待授權文件' },
  { code: 'P-03', kind: 'master_lease', host: 'B', state: 'draft', step: 3, assignee: 'b.pm@example.com', createdOn: '2026-12-10', units: ['RE-12/0000'], links: [], fromRequest: 'RQ-05', lessor: 'PT-HAOJU', masterRent: 16000, termStart: '2027-01-01', termEnd: '2029-12-31', awaiting: { kind: 'host', action: 'prepare_contract' }, note: NOTE, summary: '合約草稿' },
  { code: 'P-04', kind: 'master_lease', host: 'B', state: 'signing', step: 4, assignee: 'b.pm@example.com', createdOn: '2026-12-10', units: ['RE-11/0000'], links: [], fromRequest: 'RQ-05', lessor: 'PT-HAOJU', lessorSigner: 'PT-SU', masterRent: 16000, termStart: '2027-01-01', termEnd: '2029-12-31', awaiting: { kind: 'org', org: 'OW-HAOJU', action: 'sign' }, note: NOTE, summary: '輪到出租人的當事人簽署人（代表人）簽' },
  { code: 'P-05', kind: 'master_lease', host: 'B', state: 'active', step: 5, assignee: 'b.pm@example.com', createdOn: '2026-11-10', fromRequest: 'RQ-16', units: ['RE-10/0001', 'RE-10/0002', 'RE-10/0003', 'RE-10/0004', 'RE-10/0005'], links: [], lessor: 'PT-HAOJU', lessorSigner: 'PT-SU', masterRent: 33000, agreedDeposit: 66000, termStart: '2026-12-01', termEnd: '2029-11-30', note: NOTE, summary: '續約：到期前先簽好，起始日接在 P-06 的結束日之後；底下 S-01 到 S-05' },
  { code: 'P-06', kind: 'master_lease', host: 'B', state: 'closed', step: 6, assignee: 'b.pm@example.com', createdOn: '2023-11-15', fromRequest: 'RQ-17', units: ['RE-10/0001', 'RE-10/0002', 'RE-10/0003', 'RE-10/0004', 'RE-10/0005'], links: [], lessor: 'PT-HAOJU', lessorSigner: 'PT-SU', masterRent: 30000, agreedDeposit: 60000, endedReason: 'term_expired', termStart: '2023-12-01', termEnd: '2026-11-30', note: NOTE, summary: '舊包租，期滿且底下的轉租都已結案後，屋主按「結束此案件」結案，沒有退租點交；底下 S-06a、S-06b 的轉租最晚同日屆滿。結束此案件的資料函式（src/lib/case-store/master-lease-release.ts）把結算中的轉租也算進行中，所以 S-06b 要先已結案（#1022 定案）' },

  // 轉租案件
  { code: 'S-01', kind: 'sublease', host: 'B', state: 'draft', step: 2, assignee: 'b.pm@example.com', createdOn: '2026-12-16', units: ['RE-10/0004'], links: [{ kind: 'sublet_under', prerequisite: 'P-05' }], sublessee: null, rent: 8500, deposit: 17000, awaiting: { kind: 'host', action: 'confirm_parties' }, note: NOTE, summary: '從 B 收到的詢問擬約前先建立' },
  { code: 'S-02', kind: 'sublease', host: 'B', state: 'draft', step: 2, assignee: 'b.pm@example.com', createdOn: '2026-12-15', units: ['RE-10/0005'], links: [{ kind: 'sublet_under', prerequisite: 'P-05' }], sublessee: 'T17', rent: 9000, deposit: 18000, awaiting: { kind: 'host', action: 'complete_party_info' }, note: NOTE, summary: '次承租人身分資料待補' },
  { code: 'S-03', kind: 'sublease', host: 'B', state: 'draft', step: 3, assignee: 'b.pm@example.com', createdOn: '2026-12-12', units: ['RE-10/0003'], links: [{ kind: 'sublet_under', prerequisite: 'P-05' }], sublessee: 'T16', rent: 8000, deposit: 16000, termStart: '2027-01-01', termEnd: '2027-12-31', awaiting: { kind: 'host', action: 'send_for_signing' }, delivery: { deliveredOn: '2026-12-13', signableOn: '2026-12-17' }, note: NOTE, summary: '現況確認書與設備附件（MV-52、MV-57）已填' },
  { code: 'S-04', kind: 'sublease', host: 'B', state: 'signing', step: 4, assignee: 'b.pm@example.com', createdOn: '2026-12-05', units: ['RE-10/0002'], links: [{ kind: 'sublet_under', prerequisite: 'P-05' }], sublessee: 'T14', rent: 8500, deposit: 17000, termStart: '2026-12-20', termEnd: '2027-11-30', awaiting: { kind: 'party', party: 'T14', action: 'sign' }, note: NOTE, summary: '輪到次承租人簽' },
  { code: 'S-05', kind: 'sublease', host: 'B', state: 'active', step: 5, assignee: 'b.pm@example.com', createdOn: '2026-11-20', units: ['RE-10/0001'], links: [{ kind: 'sublet_under', prerequisite: 'P-05' }], sublessee: 'T13', rent: 7800, deposit: 15600, termStart: '2026-12-01', termEnd: '2027-11-30', moveIn: { method: 'on_site', status: 'confirmed', on: '2026-12-01', note: '續租，沿用現場確認' }, lessorNotice: { effectiveOn: '2026-12-01' }, note: NOTE, summary: '續租，入住點交沿用現場確認' },
  { code: 'S-06a', kind: 'sublease', host: 'B', state: 'closed', step: 6, assignee: 'b.pm@example.com', createdOn: '2024-11-20', units: ['RE-10/0001'], links: [{ kind: 'sublet_under', prerequisite: 'P-06' }], sublessee: 'T13', rent: 7500, deposit: 15000, termStart: '2024-12-01', termEnd: '2026-11-30', note: NOTE, summary: '押金轉入新約的處理在系統外，系統外結算紀錄已記' },
  { code: 'S-06b', kind: 'sublease', host: 'B', state: 'closed', step: 6, assignee: 'b.pm@example.com', createdOn: '2025-05-20', units: ['RE-10/0002'], links: [{ kind: 'sublet_under', prerequisite: 'P-06' }], sublessee: 'T15', rent: 8000, deposit: 16000, termStart: '2025-06-01', termEnd: '2026-11-30', moveOut: { method: 'confirm_link', status: 'confirmed', on: '2026-11-30' }, note: NOTE, summary: '退租點交已確認，系統外結算紀錄已記（#1022：為了讓 P-06 結案，由結算中改為已結案）' },

  // 委託租賃案件
  { code: 'R-01', kind: 'letting_mandate', host: 'C', state: 'draft', step: 2, assignee: 'c.broker@example.com', createdOn: '2026-12-16', fromRequest: 'RQ-18', units: ['RE-08/0000'], links: [], owners: ['PT-WANG'], rent: 16000, serviceFee: 8000, awaiting: { kind: 'host', action: 'confirm_parties' }, note: NOTE, summary: '王先生同時把代管交 A（M-03）' },
  { code: 'R-02', kind: 'letting_mandate', host: 'C', state: 'draft', step: 2, assignee: 'c.broker@example.com', createdOn: '2026-12-14', fromRequest: 'RQ-19', units: ['RE-15/0000'], links: [], owners: ['PT-HUANG-TING', 'PT-HUANG-LING'], rent: 19000, serviceFee: 9500, awaiting: { kind: 'party', party: 'PT-HUANG-LING', action: 'consent' }, consents: [{ party: 'PT-HUANG-LING', method: 'e_sign', status: 'awaiting_signature', requestsSent: 2 }], note: NOTE, summary: '與 M-02 同樣等黃○玲同意' },
  { code: 'R-03', kind: 'letting_mandate', host: 'C', state: 'draft', step: 3, assignee: 'c.broker@example.com', createdOn: '2026-12-12', fromRequest: 'RQ-20', units: ['RE-16/0000'], links: [], owners: ['PT-CHANG'], rent: 23000, serviceFee: 11500, termStart: '2027-01-01', termEnd: '2027-03-31', awaiting: { kind: 'host', action: 'prepare_contract' }, note: NOTE, summary: '合約草稿' },
  { code: 'R-04', kind: 'letting_mandate', host: 'D', state: 'signing', step: 4, assignee: 'd.broker@example.com', createdOn: '2026-12-10', fromRequest: 'RQ-21', units: ['RE-17/0000'], links: [], owners: ['PT-LIN'], rent: 17000, serviceFee: 8500, termStart: '2026-12-20', termEnd: '2027-03-19', designatedBroker: 'd.broker@example.com', awaiting: { kind: 'org', org: 'OW-LIN', action: 'sign' }, note: NOTE, summary: '輪到委託人簽；D 只受託招租，不代管' },
  { code: 'R-05a', kind: 'letting_mandate', host: 'C', state: 'active', step: 5, assignee: 'c.broker@example.com', createdOn: '2026-08-10', fromRequest: 'RQ-22', units: ['RE-06/0000'], links: [], owners: ['PT-HUANG-TING'], rent: 13500, serviceFee: 6750, termStart: '2026-08-15', termEnd: '2026-12-31', designatedBroker: 'c.broker@example.com', listing: 'LS-06', note: NOTE, summary: '純代租；已成交（L-05d），刊登已自動下架' },
  { code: 'R-05b', kind: 'letting_mandate', host: 'D', state: 'active', step: 5, assignee: 'd.broker@example.com', createdOn: '2026-11-25', fromRequest: 'RQ-23', units: ['RE-03/0004'], links: [], owners: ['PT-CHEN-MING', 'PT-CHEN-HUA', 'PT-CHEN-MEI'], rent: 9000, serviceFee: 4500, termStart: '2026-12-01', termEnd: '2027-02-28', designatedBroker: 'd.broker@example.com', listing: 'LS-02', consents: CONSENT_RE03, note: NOTE, summary: 'D 的刊登公開中（指定經紀人 d.broker），收件有兩則詢問' },
  { code: 'R-05c', kind: 'letting_mandate', host: 'C', state: 'active', step: 5, assignee: 'c.broker@example.com', createdOn: '2026-08-25', fromRequest: 'RQ-24', units: ['RE-05/0000'], links: [], owners: ['PT-CHEN-MING', 'PT-CHEN-HUA'], rent: 20000, serviceFee: 10000, termStart: '2026-09-01', termEnd: '2026-12-31', designatedBroker: 'c.broker@example.com', listing: 'LS-07', consents: CONSENT_RE05, note: NOTE, summary: '代租代管分屬兩家的代租方；已成交，刊登已自動下架' },
  { code: 'R-06b', kind: 'letting_mandate', host: 'D', state: 'expired', step: 6, assignee: 'd.broker@example.com', createdOn: '2025-11-20', fromRequest: 'RQ-25', units: ['RE-03/0001'], links: [], owners: ['PT-CHEN-MING', 'PT-CHEN-HUA', 'PT-CHEN-MEI'], rent: 12000, serviceFee: 6000, termStart: '2025-12-01', termEnd: '2026-02-28', designatedBroker: 'd.broker@example.com', consents: CONSENT_RE03, note: NOTE, summary: '成交（L-05b 由 D 經紀人居間簽章），到期結束' },
  { code: 'R-06', kind: 'letting_mandate', host: 'C', state: 'expired', step: 6, assignee: 'c.broker@example.com', createdOn: '2025-11-25', fromRequest: 'RQ-26', units: ['RE-07/0000'], links: [], owners: ['PT-WANG'], rent: 28000, serviceFee: 14000, termStart: '2025-12-01', termEnd: '2026-02-28', designatedBroker: 'c.broker@example.com', listing: 'LS-08', note: NOTE, summary: '沒成交，到期時刊登自動下架' },
] as const satisfies readonly CaseRec[];

export type CaseData = (typeof CASES)[number];
