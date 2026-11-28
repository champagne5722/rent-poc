import type { HandoverRecordState } from '../tenancy-records';
import type { RepairResponsibility } from '../types';

// 入住與退租點交紀錄的型別（MIL-135，ADR-0051 決議 3）。命名用 inspection：handover 是移交包，兩者不得混用。

export const INSPECTION_KINDS = ['move_in', 'move_out'] as const;
export type InspectionKind = (typeof INSPECTION_KINDS)[number];

/**
 * 設備列。建立時從合約凍結的 equipmentAnnex 快照整列，之後不再讀合約（事實檔 F2）。
 * rowNo 是 contractEquipmentAnnex() 回傳陣列的 0 起算索引。入住與退租用同一個函式快照同一份合約，所以 rowNo 對得上。
 * 出租方只能改 condition 與 note。
 */
export interface InspectionRow {
  rowNo: number;
  name: string;
  quantity: number;
  repair: RepairResponsibility;
  /** 這一列此刻的狀態，例如「正常」「損壞」。自由文字。草稿時可以是空字串，送出時每列必須有值。 */
  condition: string;
  note: string;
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

export interface InspectionConfirmation {
  partyId: string;
  partyName: string;
  relation: 'lessee' | 'co_lessee';
  confirmedAt: string;
}

export interface InspectionProgress {
  /** 必須確認的人數：案件目前有效的 lessee 與 co_lessee。 */
  requiredCount: number;
  confirmedCount: number;
}

export interface InspectionView {
  record: InspectionRecord;
  photos: InspectionPhoto[];
  supplements: InspectionSupplement[];
  confirmations: InspectionConfirmation[];
  progress: InspectionProgress;
}

/** 讀取的對象。承租人看不到草稿。 */
export type InspectionAudience = 'lessor' | 'lessee';
