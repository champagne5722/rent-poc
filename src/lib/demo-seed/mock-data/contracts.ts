import type { DocumentStatus, DocumentType as ModelDocumentType } from '../../case-model';
import type { AccountEmail, CaseCode, ListingCode, MovableCode, PartyCode, TenantCode, UnitCode } from './codes';
import type { SpecDate } from './dates';
import type { ManagementScopeItem } from './cases';

// 合約詳情（規格 4.6 的七份合約）。標題一律是法定文件名（#586 定案），由測試對照 contractNameOf。
// 文件項目的 requirement_key 與狀態值照 #587 提案第 5.2 節；簽署序列、簽章紀錄與歷程只列規格 4.6 要看得到的。

export type RequirementKey =
  | 'lease.contract' | 'lease.property_disclosure' | 'lease.co_owner_consent'
  | 'management.contract' | 'management.co_owner_consent' | 'letting_mandate.co_owner_consent' | 'master_lease.contract' | 'master_lease.sublease_consent'
  | 'sublease.contract' | 'sublease.lessor_notice' | 'letting_mandate.contract';
export type DocumentType = ModelDocumentType | 'handover_certificate' | 'deposit_settlement' | 'deposit_refund_certificate';
export type ItemStatus = DocumentStatus;

export interface ChecklistItem {
  requirementKey: RequirementKey;
  documentType: DocumentType;
  step: 'parties' | 'documents' | 'ongoing';
  required: boolean;
  completion: 'online' | 'paper' | 'auto';
  status: ItemStatus;
}

export type SignerRef =
  | { kind: 'party'; party: PartyCode; /** 法人的當事人簽署人。 */ onBehalfOf?: PartyCode }
  | { kind: 'tenant'; tenant: TenantCode }
  | { kind: 'practitioner'; account: AccountEmail; as: 'manager' | 'broker' };

export interface SignStep {
  order: number;
  role: '出租人' | '承租人' | '委託人' | '受託人' | '包租業者' | '次承租人' | '執業人員' | '經紀人';
  signer: SignerRef;
  status: 'signed' | 'current' | 'waiting';
  signedOn?: SpecDate;
}

export type HistoryEvent = 'created' | 'sent_for_signing' | 'rejected' | 'copied_as_new_draft' | 'delivered' | 'completed' | 'move_in_confirmed';

export interface EquipmentRow {
  movable: MovableCode;
  /** 產權擁有方，或主辦組織；PDF 不印提供者。 */
  provider: 'owner' | 'host';
}

export interface ContractRec {
  case: CaseCode;
  documentName: string;
  checklist: readonly ChecklistItem[];
  signing: readonly SignStep[];
  history: readonly { on: SpecDate; event: HistoryEvent }[];
  equipment?: readonly EquipmentRow[];
  /** 衍生自已拒簽的前一份合約。 */
  derivedFrom?: { rejectedBy: TenantCode; rejectedOn: SpecDate; reason: string };
  signingRecordDownloadable: boolean;
  /** 委託標的清單（委託管理）：每個租賃單位的委託範圍。 */
  targets?: readonly { unit: UnitCode; scope: readonly ManagementScopeItem[] }[];
  /** 現況確認書（轉租）。 */
  conditionReportFilled?: boolean;
  linkedListing?: ListingCode;
  /** 連到的非合約簽署文件（點交證明、押金結算單、退還證明）。 */
  linkedDocuments?: readonly { type: DocumentType; status: 'done' }[];
}

const ALL: readonly ManagementScopeItem[] = ['rent_collection', 'deposit_management', 'repair', 'handover'];

export const CONTRACTS = [
  {
    case: 'L-05b', documentName: '住宅租賃契約書', signingRecordDownloadable: true,
    checklist: [
      { requirementKey: 'lease.co_owner_consent', documentType: 'co_owner_consent', step: 'parties', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'lease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'lease.property_disclosure', documentType: 'property_disclosure', step: 'documents', required: true, completion: 'online', status: 'done' },
    ],
    signing: [
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MING' }, status: 'signed', signedOn: '2026-01-20' },
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-HUA' }, status: 'signed', signedOn: '2026-01-20' },
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MEI' }, status: 'signed', signedOn: '2026-01-21' },
      { order: 2, role: '承租人', signer: { kind: 'tenant', tenant: 'T03' }, status: 'signed', signedOn: '2026-01-22' },
      { order: 3, role: '執業人員', signer: { kind: 'practitioner', account: 'd.pm@example.com', as: 'manager' }, status: 'signed', signedOn: '2026-01-23' },
      { order: 3, role: '經紀人', signer: { kind: 'practitioner', account: 'd.broker@example.com', as: 'broker' }, status: 'signed', signedOn: '2026-01-23' },
    ],
    history: [
      { on: '2026-01-10', event: 'created' }, { on: '2026-01-19', event: 'sent_for_signing' },
      { on: '2026-01-23', event: 'completed' }, { on: '2026-02-01', event: 'move_in_confirmed' },
    ],
    // 規格 3.2 列 MV-20、MV-27、MV-40，規格 4.6 要四列：補 MV-24（公共陽台的熱水器，分租房客共用）。
    equipment: [
      { movable: 'MV-20', provider: 'owner' }, { movable: 'MV-24', provider: 'owner' },
      { movable: 'MV-27', provider: 'owner' }, { movable: 'MV-40', provider: 'host' },
    ],
  },
  {
    case: 'L-04', documentName: '住宅租賃契約書', signingRecordDownloadable: false,
    checklist: [
      { requirementKey: 'lease.co_owner_consent', documentType: 'co_owner_consent', step: 'parties', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'lease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'signing' },
    ],
    signing: [
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MING' }, status: 'signed', signedOn: '2026-12-14' },
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-HUA' }, status: 'signed', signedOn: '2026-12-14' },
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-CHEN-MEI' }, status: 'signed', signedOn: '2026-12-15' },
      { order: 2, role: '承租人', signer: { kind: 'tenant', tenant: 'T04' }, status: 'current' },
      { order: 3, role: '執業人員', signer: { kind: 'practitioner', account: 'd.pm@example.com', as: 'manager' }, status: 'waiting' },
    ],
    history: [
      { on: '2026-11-20', event: 'created' }, { on: '2026-11-25', event: 'sent_for_signing' }, { on: '2026-12-08', event: 'rejected' },
      { on: '2026-12-10', event: 'copied_as_new_draft' }, { on: '2026-12-10', event: 'delivered' }, { on: '2026-12-14', event: 'sent_for_signing' },
    ],
    derivedFrom: { rejectedBy: 'T04', rejectedOn: '2026-12-08', reason: '租金打錯成 15,000' },
    equipment: [{ movable: 'MV-21', provider: 'owner' }, { movable: 'MV-41', provider: 'host' }],
  },
  {
    case: 'P-04', documentName: '住宅包租契約書', signingRecordDownloadable: false,
    checklist: [
      { requirementKey: 'master_lease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'signing' },
      { requirementKey: 'master_lease.sublease_consent', documentType: 'sublease_consent', step: 'documents', required: true, completion: 'online', status: 'todo' },
    ],
    signing: [
      { order: 1, role: '包租業者', signer: { kind: 'practitioner', account: 'b.pm@example.com', as: 'manager' }, status: 'signed', signedOn: '2026-12-15' },
      { order: 2, role: '出租人', signer: { kind: 'party', party: 'PT-SU', onBehalfOf: 'PT-HAOJU' }, status: 'current' },
    ],
    history: [{ on: '2026-12-10', event: 'created' }, { on: '2026-12-15', event: 'sent_for_signing' }],
  },
  {
    case: 'M-05b', documentName: '租賃住宅委託管理契約書', signingRecordDownloadable: true,
    checklist: [
      { requirementKey: 'management.co_owner_consent', documentType: 'co_owner_consent', step: 'parties', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'management.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'done' },
    ],
    signing: [
      { order: 1, role: '委託人', signer: { kind: 'party', party: 'PT-CHEN-MING' }, status: 'signed', signedOn: '2025-11-26' },
      { order: 1, role: '委託人', signer: { kind: 'party', party: 'PT-CHEN-HUA' }, status: 'signed', signedOn: '2025-11-26' },
      { order: 1, role: '委託人', signer: { kind: 'party', party: 'PT-CHEN-MEI' }, status: 'signed', signedOn: '2025-11-27' },
      { order: 2, role: '執業人員', signer: { kind: 'practitioner', account: 'd.pm@example.com', as: 'manager' }, status: 'signed', signedOn: '2025-11-28' },
    ],
    history: [{ on: '2025-11-15', event: 'created' }, { on: '2025-11-25', event: 'sent_for_signing' }, { on: '2025-11-28', event: 'completed' }],
    targets: [
      { unit: 'RE-03/0001', scope: ALL }, { unit: 'RE-03/0002', scope: ALL },
      { unit: 'RE-03/0003', scope: ALL }, { unit: 'RE-03/0004', scope: ALL },
    ],
  },
  {
    case: 'R-05b', documentName: '房屋委託租賃契約書', signingRecordDownloadable: true,
    checklist: [
      { requirementKey: 'letting_mandate.co_owner_consent', documentType: 'co_owner_consent', step: 'parties', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'letting_mandate.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'done' },
    ],
    signing: [
      { order: 1, role: '委託人', signer: { kind: 'party', party: 'PT-CHEN-MING' }, status: 'signed', signedOn: '2026-11-27' },
      { order: 1, role: '委託人', signer: { kind: 'party', party: 'PT-CHEN-HUA' }, status: 'signed', signedOn: '2026-11-27' },
      { order: 1, role: '委託人', signer: { kind: 'party', party: 'PT-CHEN-MEI' }, status: 'signed', signedOn: '2026-11-28' },
      { order: 2, role: '經紀人', signer: { kind: 'practitioner', account: 'd.broker@example.com', as: 'broker' }, status: 'signed', signedOn: '2026-11-30' },
    ],
    history: [{ on: '2026-11-25', event: 'created' }, { on: '2026-11-26', event: 'sent_for_signing' }, { on: '2026-11-30', event: 'completed' }],
    linkedListing: 'LS-02',
  },
  {
    case: 'S-03', documentName: '住宅轉租契約書', signingRecordDownloadable: false,
    checklist: [
      { requirementKey: 'sublease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'ready' },
      { requirementKey: 'sublease.lessor_notice', documentType: 'lessor_notice', step: 'ongoing', required: false, completion: 'auto', status: 'blocked' },
    ],
    signing: [],
    history: [{ on: '2026-12-12', event: 'created' }],
    conditionReportFilled: true,
    // 轉租案件第一版只帶主辦組織（B）的動產，不帶屋主的冷氣 MV-60。
    equipment: [{ movable: 'MV-52', provider: 'host' }, { movable: 'MV-57', provider: 'host' }],
  },
  {
    case: 'L-06a', documentName: '住宅租賃契約書', signingRecordDownloadable: true,
    checklist: [{ requirementKey: 'lease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'done' }],
    signing: [
      { order: 1, role: '出租人', signer: { kind: 'party', party: 'PT-LIN' }, status: 'signed', signedOn: '2024-08-26' },
      { order: 2, role: '承租人', signer: { kind: 'tenant', tenant: 'T02' }, status: 'signed', signedOn: '2024-08-27' },
      { order: 3, role: '執業人員', signer: { kind: 'practitioner', account: 'a.pm2@example.com', as: 'manager' }, status: 'signed', signedOn: '2024-08-28' },
    ],
    history: [{ on: '2024-08-20', event: 'created' }, { on: '2024-08-25', event: 'sent_for_signing' }, { on: '2024-08-28', event: 'completed' }, { on: '2024-09-01', event: 'move_in_confirmed' }],
    linkedDocuments: [
      { type: 'handover_certificate', status: 'done' },
      { type: 'deposit_settlement', status: 'done' },
      { type: 'deposit_refund_certificate', status: 'done' },
    ],
  },
  {
    // 續約：到期前先簽好（ADR-0104 決議 4）。包租契約沒有審閱期。
    case: 'P-05', documentName: '住宅包租契約書', signingRecordDownloadable: true,
    checklist: [
      { requirementKey: 'master_lease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'master_lease.sublease_consent', documentType: 'sublease_consent', step: 'documents', required: true, completion: 'online', status: 'done' },
    ],
    signing: [
      { order: 1, role: '包租業者', signer: { kind: 'practitioner', account: 'b.pm@example.com', as: 'manager' }, status: 'signed', signedOn: '2026-11-20' },
      { order: 2, role: '出租人', signer: { kind: 'party', party: 'PT-SU', onBehalfOf: 'PT-HAOJU' }, status: 'signed', signedOn: '2026-11-24' },
    ],
    history: [{ on: '2026-11-10', event: 'created' }, { on: '2026-11-18', event: 'sent_for_signing' }, { on: '2026-11-24', event: 'completed' }],
  },
  {
    // 包租案件期滿結案：有退租點交與點交證明（專任管理人員簽章）；沒有押金結算單與退還證明（押金在平台外處理，ADR-0051）。
    case: 'P-06', documentName: '住宅包租契約書', signingRecordDownloadable: true,
    checklist: [
      { requirementKey: 'master_lease.contract', documentType: 'contract', step: 'documents', required: true, completion: 'online', status: 'done' },
      { requirementKey: 'master_lease.sublease_consent', documentType: 'sublease_consent', step: 'documents', required: true, completion: 'online', status: 'done' },
    ],
    signing: [
      { order: 1, role: '包租業者', signer: { kind: 'practitioner', account: 'b.pm@example.com', as: 'manager' }, status: 'signed', signedOn: '2023-11-22' },
      { order: 2, role: '出租人', signer: { kind: 'party', party: 'PT-SU', onBehalfOf: 'PT-HAOJU' }, status: 'signed', signedOn: '2023-11-24' },
    ],
    history: [{ on: '2023-11-15', event: 'created' }, { on: '2023-11-21', event: 'sent_for_signing' }, { on: '2023-11-24', event: 'completed' }],
    linkedDocuments: [{ type: 'handover_certificate', status: 'done' }],
  },
] as const satisfies readonly ContractRec[];
