import type { StatutoryCaseKind } from '../cases';
import type { InspectionKind, InspectionMeters, InspectionRow, SupplementSide, SupplementStance } from '../inspection-records';
import type { HandoverRecordState } from '../tenancy-records';

// 點交證明的型別（MIL-138 段二，ADR-0051 決議 1、2、4）。命名用 inspection：handover 是移交包（ADR-0024），
// 只有簽署標的種類沿用既有識別字 `handover_certificate`。

/** 簽署標的種類的識別字，與簽章分流的文件類型相同。 */
export const CERTIFICATE_SUBJECT_TYPE = 'handover_certificate' as const;

export const CERTIFICATE_STATES = ['generated', 'signing', 'completed', 'lapsed'] as const;
/** generated：已產出，尚未送簽。signing：簽署中。completed：全員完成。lapsed：失效，得重新產出。 */
export type CertificateState = (typeof CERTIFICATE_STATES)[number];

export const CERTIFICATE_LAPSE_REASONS = ['declined', 'voided', 'discarded'] as const;
/** declined：有人拒簽。voided：撤回或逾期（含簽署當下不可簽章的自動撤回）。discarded：送簽前由出租人作廢。 */
export type CertificateLapseReason = (typeof CERTIFICATE_LAPSE_REASONS)[number];

export const CERTIFICATE_CONTENT_VERSION = 1;

/** 內容快照裡的一張照片。只放雜湊清單需要的欄位，檔案本體不在這裡。 */
export interface CertificatePhotoEntry {
  id: string;
  /** null 是屬於點交紀錄本身的照片，有值是補充紀錄的照片。 */
  supplementId: string | null;
  rowNo: number | null;
  caption: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  sha256: string;
}

export interface CertificateSupplementEntry {
  id: string;
  authorSide: SupplementSide;
  stance: SupplementStance;
  body: string;
  createdAt: string;
}

/**
 * 點交證明的內容快照（決定 2）：產出當下的點交紀錄，之後不隨紀錄改變。
 * 不放人名與 email：簽署人在送簽時才由案件成員組出。補充紀錄只放作者站在哪一方，不放姓名。
 */
export interface CertificateContent {
  version: typeof CERTIFICATE_CONTENT_VERSION;
  /** 產出時間，ISO 8601。 */
  generatedAt: string;
  caseKind: StatutoryCaseKind;
  /** 案件標題，通常是物件名稱。可能沒有。 */
  caseTitle: string | null;
  inspection: {
    id: string;
    kind: InspectionKind;
    /** 產出當下點交紀錄的狀態。 */
    state: HandoverRecordState;
    inspectedOn: string | null;
    submittedAt: string | null;
    confirmedAt: string | null;
    /** 出租人依催告標記視為完成點交的時間（退租點交，條例第 12 條第 1 項）。平台只記錄，不判定法律效果。 */
    deemedCompletedAt: string | null;
    note: string;
  };
  meters: InspectionMeters;
  /** 設備逐列：rowNo、名稱、數量、修繕責任、此刻狀態與備註。 */
  rows: InspectionRow[];
  photos: CertificatePhotoEntry[];
  supplements: CertificateSupplementEntry[];
  /** 承租人確認：每位一列，只有關係與確認時間。 */
  confirmations: Array<{ relation: 'lessee' | 'co_lessee'; confirmedAt: string }>;
}

/** 資料庫的一列，已轉成程式用的形狀。 */
export interface InspectionCertificate {
  id: string;
  caseId: string;
  inspectionId: string;
  kind: InspectionKind;
  state: CertificateState;
  lapseReason: CertificateLapseReason | null;
  content: CertificateContent;
  contentSha256: string;
  /** 送簽時凍結的規則列與規則表版本。還沒送簽是 null。 */
  ruleId: string | null;
  ruleVersion: number | null;
  generatedByPartyId: string;
  createdAt: string;
  sentAt: string | null;
  completedAt: string | null;
  lapsedAt: string | null;
}

/** 給畫面與 API 的形狀。內容快照照原樣給，雜湊讓呼叫端核對。 */
export interface InspectionCertificateView extends InspectionCertificate {
  /** 內容快照重算的 SHA-256 與存的是否相同。不同代表資料被動過，畫面要警示。 */
  contentIntact: boolean;
  /** 讀的人能不能下載這一份的已簽 PDF：主辦組織可以；其他案件成員只有這一份的簽署人可以（#1783）。畫面依它決定給不給連結。 */
  canDownload: boolean;
}

/** 簽署人席位的稱呼，畫面與 PDF 用法定稱謂。 */
export interface CertificateSignerPreview {
  seatRuleId: string;
  role: 'party_a' | 'party_b' | 'practitioner';
  /** 法定稱謂，例如「出租人」「承租人」「執業人員（租賃住宅管理人員）」。 */
  title: string;
}
