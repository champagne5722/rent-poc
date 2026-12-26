import type { CaseKind, CaseState } from '../cases';
import type { ContractType } from '../labels';

// 前一手讀得到的案件紀錄（#1593，ADR-0122 決議 4）。內容停在迄日那一刻，之後的變動一律不在裡面。
// 欄位是明寫的允許清單。不放：流水號、列的版本、最後修改時間（推得出之後還有資料）、檔案位置、任何人的 Email、電話與通訊地址。
// 備註、原因、標題與檔名這類文字裡寫到的 Email 與電話，回傳前拿掉（contacts.ts）：這件案件已知的一律拿掉，其他人的照號碼的樣子猜。檔案的內容不改。
// 編號欄位取名 id 或以 Id、Ids 結尾，才會原樣回傳；其他名稱的字串都當成文字處理。

/** 經手過、今天不再經手的一件案件。標題、種類與狀態是迄日那一刻的。 */
export interface HandedOverCaseSummary {
  caseId: string;
  title: string;
  caseKind: CaseKind;
  state: CaseState;
  /** 這個組織第一次開始經手與最後一次結束經手的時間，ISO 8601。 */
  startedAt: string;
  endedAt: string;
}

/** 紀錄裡能下載的檔案種類。 */
export type HandedOverFileKind =
  | 'signed_file'
  | 'document'
  | 'inspection_photo'
  | 'inspection_scan'
  | 'repair_photo'
  | 'receipt_evidence'
  | 'settlement_evidence'
  | 'layout_diagram';

export interface HandedOverFile {
  kind: HandedOverFileKind;
  /** 檔案所在那一列的編號，下載時用。 */
  id: string;
  /** 檔案屬於哪一筆紀錄：簽署標的、文件、點交、修繕、收款、結清或合約（位置格局示意圖）。 */
  recordId: string;
  fileName: string;
  contentType: string;
}

export interface HandedOverCase extends HandedOverCaseSummary {
  businessType: 'self_managed' | 'managed' | null;
  termStart: string | null;
  termEnd: string | null;
  monthlyRent: number | null;
  socialHousing: boolean;
  targets: Array<{ assetType: string; assetId: string; rentalUnitId: string | null }>;
  /** note 是別的組織經手時寫的時候是 null。 */
  events: Array<{ id: string; type: string; fromState: CaseState | null; toState: CaseState | null; note: string | null; occurredAt: string }>;
  contracts: Array<{
    id: string;
    contractType: ContractType;
    status: string;
    parties: { partyA: string | null; partyB: string | null };
    propertyName: string | null;
    propertyAddress: string | null;
    rent: number | null;
    deposit: number | null;
    startDate: string | null;
    endDate: string | null;
    createdAt: string;
    events: Array<{ id: string; type: string; note: string | null; createdAt: string }>;
    mandateItems: Array<{ propertyId: string; propertyName: string; propertyAddress: string; rentalUnitId: string | null }>;
  }>;
  documents: Array<{ id: string; documentType: string; status: string; completedAt: string | null; createdAt: string }>;
  signTasks: Array<{ id: string; subjectType: string; subjectId: string; status: string; createdAt: string }>;
  periods: Array<{ id: string; periodKey: string; periodStart: string; periodEnd: string; dueDate: string; amount: number; kind: string; state: string; allocated: number }>;
  receipts: Array<{ id: string; purpose: string; amount: number; valueDate: string; source: string; recordedAt: string }>;
  /** 押金：約定金額，與由迄日以前的分錄重算的餘額。 */
  deposit: { expectedAmount: number | null; balance: number };
  journals: Array<{ id: string; businessEventType: string; reason: string | null; effectiveDate: string; postedAt: string; entries: Array<{ account: string; debit: number; credit: number }> }>;
  settlement: { id: string; method: string; settledOn: string; note: string | null; recordedAt: string } | null;
  inspections: Array<{
    id: string;
    kind: string;
    state: string;
    inspectedOn: string | null;
    electricityReading: number | null;
    gasReading: number | null;
    waterReading: number | null;
    note: string;
    equipmentRows: unknown;
    submittedAt: string | null;
    confirmedAt: string | null;
    createdAt: string;
    supplements: Array<{ id: string; authorSide: string; stance: string; body: string; createdAt: string }>;
    confirmations: Array<{ id: string; relation: string; method: string; confirmedAt: string }>;
    demandNotices: Array<{ id: string; noticedOn: string; deadlineOn: string; method: string; content: string }>;
    certificates: Array<{ id: string; kind: string; state: string; createdAt: string; completedAt: string | null }>;
    externalCompletion: { id: string; completedOn: string; note: string; createdAt: string } | null;
  }>;
  repairs: Array<{
    id: string;
    recordKind: string;
    state: string;
    reportedOn: string;
    location: string;
    description: string;
    liabilityBasis: string | null;
    startedAt: string | null;
    completedOn: string | null;
    completedAt: string | null;
    cost: number | null;
    payer: string | null;
    cancelReason: string | null;
    cancelledAt: string | null;
    createdAt: string;
    /** 只有自己組織經手期間寫的。 */
    internalNotes: Array<{ id: string; body: string; createdAt: string }>;
  }>;
  files: HandedOverFile[];
}

/** 檔案的位置與雜湊。只在伺服器端用，不回給瀏覽器。 */
export interface HandedOverFileRef extends HandedOverFile {
  objectKey: string;
  sha256: string;
}
