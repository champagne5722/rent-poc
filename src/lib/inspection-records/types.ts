import type { HandoverComparison, HandoverRecordState } from '../tenancy-records';
import type { EquipmentProvider, RepairResponsibility } from '../types';

// 入住與退租點交紀錄的型別（MIL-135，ADR-0051 決議 3）。命名用 inspection：handover 是移交包，兩者不得混用。

export const INSPECTION_KINDS = ['move_in', 'move_out'] as const;
export type InspectionKind = (typeof INSPECTION_KINDS)[number];

/** 退租清點時現在的那一件動產。名稱、型號與數量是清點當下的快照，之後動產再變也不影響紀錄。 */
export interface CurrentMovable {
  movableId: string;
  /** 種類名稱。 */
  name: string;
  model: string | null;
  quantity: number;
}

/**
 * 設備列。建立時從合約凍結的 equipmentAnnex 快照整列，之後不再讀合約（事實檔 F2）。
 * 對照用動產編號（#519）。rowNo 是附件的 0 起算索引，只用來排序、顯示與連結照片。
 * 出租方只能改 condition 與 note，退租清點另能改 current 與 notInUnit。
 */
export interface InspectionRow {
  rowNo: number;
  movableId: string;
  provider: EquipmentProvider;
  name: string;
  quantity: number;
  repair: RepairResponsibility;
  /** 這一列此刻的狀態，例如「正常」「損壞」。自由文字。草稿時可以是空字串，送出時每列必須有值。 */
  condition: string;
  note: string;
  /** 退租點交才有：現在的那一件。null 代表不在這個租賃單位。 */
  current?: CurrentMovable | null;
  /** 退租點交才有：不在這個租賃單位。 */
  notInUnit?: boolean;
}

/** 顯示用的設備列：沒有動產編號與提供者。承租人端與唯讀畫面用。 */
export type InspectionDisplayRow = Omit<InspectionRow, 'movableId' | 'provider' | 'current'> & { current?: Omit<CurrentMovable, 'movableId'> | null };

/** 退租清點的草稿能選的現在的動產。只能選提供者和那一列相同的。 */
export interface CurrentMovableOption extends CurrentMovable {
  provider: EquipmentProvider;
}

export interface InspectionMeters {
  electricity: number | null;
  gas: number | null;
  /** 選填。 */
  water: number | null;
}

export interface InspectionRecord {
  id: string;
  caseId: string;
  kind: InspectionKind;
  state: HandoverRecordState;
  /** 點交日期，YYYY-MM-DD。 */
  inspectedOn: string | null;
  meters: InspectionMeters;
  rows: InspectionRow[];
  note: string;
  createdByPartyId: string;
  createdAt: string;
  submittedAt: string | null;
  confirmedAt: string | null;
  /** 退租點交視為完成的時間（MIL-136）。狀態是 deemed_completed 時才有值，與承租人確認的 confirmedAt 分開。 */
  deemedCompletedAt: string | null;
  /** 視為完成依據的催告。 */
  deemedNoticeId: string | null;
}

/** 照片的對外形狀：沒有 object_key 與 SHA-256，下載一律走 route。 */
export interface InspectionPhoto {
  id: string;
  recordId: string;
  /** null 是屬於紀錄本身的照片，有值是補充紀錄的照片。 */
  supplementId: string | null;
  rowNo: number | null;
  caption: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

export const SUPPLEMENT_SIDES = ['lessor_side', 'lessee_side'] as const;
export type SupplementSide = (typeof SUPPLEMENT_SIDES)[number];
export const SUPPLEMENT_STANCES = ['note', 'disagree'] as const;
export type SupplementStance = (typeof SUPPLEMENT_STANCES)[number];

export interface InspectionSupplement {
  id: string;
  recordId: string;
  authorSide: SupplementSide;
  authorName: string;
  stance: SupplementStance;
  body: string;
  createdAt: string;
}

/** 確認的方式（R6，ADR-0100 決議 5）：link 是承租人自己從點交確認連結確認，on_site 是出租方或主辦組織記錄的現場確認。 */
export const CONFIRMATION_METHODS = ['link', 'on_site'] as const;
export type ConfirmationMethod = (typeof CONFIRMATION_METHODS)[number];

export interface InspectionConfirmation {
  partyId: string;
  partyName: string;
  relation: 'lessee' | 'co_lessee';
  confirmedAt: string;
  /** 確認的方式。repository 組的視圖一律有值，欄位標選填是讓既有的畫面測試資料不必同時改。 */
  method?: ConfirmationMethod;
  /** 現場確認時記錄的人。link 時是 null。 */
  recordedByName?: string | null;
}

export interface InspectionProgress {
  /** 必須確認的人數：案件目前有效的 lessee 與 co_lessee。 */
  requiredCount: number;
  confirmedCount: number;
}

/** 催告的送達方式：存證信函、email、簡訊、其他。 */
export const DEMAND_METHODS = ['registered_letter', 'email', 'sms', 'other'] as const;
export type DemandMethod = (typeof DEMAND_METHODS)[number];

/** 退租點交的催告（MIL-136）。條例第 12 條第 1 項。所定期限由出租方填，平台不判斷是否相當。 */
export interface InspectionDemandNotice {
  id: string;
  recordId: string;
  /** 催告日，YYYY-MM-DD。 */
  noticedOn: string;
  /** 所定期限，YYYY-MM-DD，最後一天（含）。到了隔天才算屆至。 */
  deadlineOn: string;
  method: DemandMethod;
  content: string;
  recordedByName: string;
  /** 平台記錄這筆催告的時間。 */
  createdAt: string;
}

export interface InspectionDemandState {
  /** 由早到晚。入住點交與沒有催告時是空陣列。 */
  notices: InspectionDemandNotice[];
  /** 所定期限最晚的那一筆的所定期限。沒有催告是 null。 */
  latestDeadlineOn: string | null;
  /** 所定期限最晚的那一筆已經屆至（資料庫的台北日期晚於它）。 */
  deadlinePassed: boolean;
  /** 出租方現在能標記視為完成：退租點交、待承租人確認、有催告、所定期限已屆至。 */
  canDeemCompleted: boolean;
}

/** 退租點交對照的基準：入住點交的紀錄，沒有（或還是草稿）時用合約凍結的設備附件。 */
export interface MoveOutComparison {
  baseline: 'move_in_record' | 'contract_annex';
  moveInRecordId: string | null;
  /** baseline 是 contract_annex 時，每一列的 from 是空字串，度數都是 not_comparable。 */
  comparison: HandoverComparison;
}

/**
 * 點交證明在系統外完成（MIL-254）的公開部分：承租人與出租人在點交資料看得到的欄位。
 * 沒有備註與掃描檔，那兩項只有主辦組織的 route 回傳。平台只記錄業者說的事實，不判斷證明的效力。
 */
export interface CertificateExternalCompletionSummary {
  /** 業者說的完成日期，台北日期 YYYY-MM-DD。 */
  completedOn: string;
  /** 平台記錄的時間，ISO 8601。 */
  recordedAt: string;
}

export interface InspectionView {
  record: InspectionRecord;
  photos: InspectionPhoto[];
  supplements: InspectionSupplement[];
  confirmations: InspectionConfirmation[];
  progress: InspectionProgress;
  /** 退租點交的催告與視為完成的前提。入住點交沒有催告，notices 是空陣列，canDeemCompleted 是 false。 */
  demand: InspectionDemandState;
  /** 退租點交與入住的逐列對照。入住點交是 null。 */
  comparison: MoveOutComparison | null;
  /** 業者記錄點交證明在系統外完成（MIL-254）。沒有記錄，或是入住點交，是 null。 */
  certificateExternalCompletion: CertificateExternalCompletionSummary | null;
  /** 退租點交草稿能選的現在的動產，只給主辦組織。其他情況不帶。 */
  currentOptions?: CurrentMovableOption[];
}

/** 讀取的對象。承租人看不到草稿。 */
export type InspectionAudience = 'lessor' | 'lessee';

/** GET /api/cases/[id]/inspections 的 meta。canWrite 是呼叫者現在能不能寫入點交，畫面靠它決定要不要顯示寫入的控制項。 */
export interface InspectionListMeta {
  canWrite: boolean;
}
