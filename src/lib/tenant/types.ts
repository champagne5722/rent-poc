import type { BusinessType, CaseState, StatutoryCaseKind, TenantRelation } from '../cases';
import type { CaseDocumentType } from '../case-documents/repository';
import type { ContractStatus } from '../types';

// 承租人端的資料形狀（MIL-121）。只放承租人該看到的欄位：不含 email、其他成員、完整建號、登記名義人。

/** 我的案件清單的一列。 */
export interface TenantCaseSummary {
  id: string;
  /** 主辦組織的名稱（出租人或代管業者所屬的組織）。 */
  orgName: string;
  state: CaseState;
  businessType: BusinessType | null;
  /** 案件種類（ADR-0030）。承租人端看得到的是租賃案件或轉租案件。 */
  caseKind: StatutoryCaseKind;
  /** 物件名稱與地址的快照。 */
  title: string;
  leaseStart: string | null;
  leaseEnd: string | null;
  monthlyRent: number | null;
  /** 目前合約的狀態。沒有合約（後繼案件）是 null。 */
  contractStatus: ContractStatus | null;
  /** 我在這個案件的關係。 */
  relation: TenantRelation;
  createdAt: string;
}

/** 案件詳情「合約」區塊。 */
export interface TenantContractView {
  status: ContractStatus;
  /** 合約已完成簽署，且已簽 PDF 已保存，可以下載。 */
  hasSignedPdf: boolean;
}

/** 案件詳情。E 線在這裡加押金、點交、報修的資料（見 README「給 E 線」）。 */
export interface TenantCaseDetail {
  id: string;
  orgName: string;
  state: CaseState;
  businessType: BusinessType | null;
  caseKind: StatutoryCaseKind;
  title: string;
  leaseStart: string | null;
  leaseEnd: string | null;
  monthlyRent: number | null;
  relation: TenantRelation;
  /** 出租人的名稱（案件的 lessor 成員）。轉租案件是包租業者。 */
  /** 出租人的姓名。沒有權限看的合成一個「沒有權限看姓名」放在最後；案件沒有出租人成員時是空清單。 */
  lessorNames: string[];
  /** 沒有合約（後繼案件）是 null。 */
  contract: TenantContractView | null;
  /** 要附給承租人的已簽文件（#929）。轉租案件是出租人簽的轉租同意確認書，其他案件是空陣列。 */
  enclosedCopies: TenantEnclosedCopy[];
  createdAt: string;
}

/** 附給承租人的已簽文件。只給編號、種類與能不能下載，不給內容與檔案位置。 */
export interface TenantEnclosedCopy {
  id: string;
  documentType: CaseDocumentType;
  /** 已簽檔案已保存，可以下載。紙本簽署或取檔失敗時是 false。 */
  downloadable: boolean;
}

export type SignedPdfResult =
  | { ok: true; bytes: Uint8Array; fileName: string; contentType: string }
  /** 目前合約還沒完成簽署。 */
  | { ok: false; reason: 'not_completed' }
  /** 沒有保存成功的檔案，或檔案不在 FileStore、內容與紀錄的 SHA-256 不符。 */
  | { ok: false; reason: 'not_available' };

export type EnclosedCopyResult =
  | { ok: true; bytes: Uint8Array; fileName: string; contentType: string }
  /** 這件案件沒有附這份文件（別的案件的文件、還沒簽完、不存在）。 */
  | { ok: false; reason: 'not_found' }
  /** 有附這份文件，但沒有保存成功的已簽檔案，或檔案不在 FileStore、內容與紀錄的 SHA-256 不符。 */
  | { ok: false; reason: 'not_available' };
