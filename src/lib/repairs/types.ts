import type { RepairPayer, RepairState } from '../tenancy-records';
import type { RepairResponsibility } from '../types';

// 修繕紀錄的型別（MIL-133，ADR-0051 決議 10，migration 0109）。
// 平台只記錄。這裡的欄位都是當事人或處理者的自述，系統不判斷期限是否相當，也不判斷費用該由誰負擔。

/** repair 是修繕紀錄。forwarded_to_owner 是代管業者記的「已轉知屋主」，不能改狀態。 */
export const REPAIR_RECORD_KINDS = ['repair', 'forwarded_to_owner'] as const;
export type RepairRecordKind = (typeof REPAIR_RECORD_KINDS)[number];

/** 報修人與通知、催告的管道。 */
export const REPAIR_CHANNELS = ['platform', 'phone', 'message', 'email', 'in_person', 'registered_letter', 'other'] as const;
export type RepairChannel = (typeof REPAIR_CHANNELS)[number];

/** lessee、co_lessee：報修人是案件的承租人。host：主辦組織代為登錄。 */
export const REPORTER_RELATIONS = ['lessee', 'co_lessee', 'host'] as const;
export type ReporterRelation = (typeof REPORTER_RELATIONS)[number];

/** 責任依據：處理者自述，系統不判斷。 */
export const LIABILITY_BASES = ['contract_term', 'annex_item', 'custom', 'tenant_attributable', 'other'] as const;
export type LiabilityBasis = (typeof LIABILITY_BASES)[number];

/** 償還或扣租金的方式：雙方自述，系統不計算也不執行。 */
export const SETTLEMENT_METHODS = ['reimbursement', 'rent_deduction', 'other'] as const;
export type SettlementMethod = (typeof SETTLEMENT_METHODS)[number];

/** 建立時從合約凍結的設備附件快照的那一列。rowNo 是 contractEquipmentAnnex() 回傳陣列的 0 起算索引。 */
export interface RepairAnnexRow {
  rowNo: number;
  name: string;
  quantity: number;
  /** 這一列的修繕責任（出租人或承租人）。 */
  repair: RepairResponsibility;
  note: string;
}

export interface RepairRecord {
  id: string;
  caseId: string;
  kind: RepairRecordKind;
  /** 轉知紀錄指向的修繕紀錄。選填。 */
  relatedRecordId: string | null;
  /** 建立時從案件複製的租賃單位。 */
  rentalUnitId: string | null;
  state: RepairState;

  reporterPartyId: string;
  reporterName: string;
  reporterRelation: ReporterRelation;
  reportChannel: RepairChannel;
  /** 報修日，YYYY-MM-DD。 */
  reportedOn: string;
  location: string;
  description: string;
  annexRow: RepairAnnexRow | null;

  liabilityBasis: LiabilityBasis | null;
  lessorNotifiedOn: string | null;
  lessorNotifiedVia: RepairChannel | null;
  demandOn: string | null;
  demandVia: RepairChannel | null;
  /** 催告所定的期限（到期日）。平台不判斷是否相當。 */
  demandDeadline: string | null;
  lessorRespondedOn: string | null;
  lessorResponse: string;
  entryNoticeOn: string | null;
  impactScope: string;
  impactFrom: string | null;
  impactTo: string | null;
  lesseeTerminatedOn: string | null;
  handlerPartyId: string | null;
  handlerName: string | null;
  startedAt: string | null;

  completedOn: string | null;
  repairedBy: string;
  /** 整數新台幣元，得為 0。只有已完成的紀錄有。 */
  cost: number | null;
  payer: RepairPayer | null;
  advancedBy: RepairPayer | null;
  settlementMethod: SettlementMethod | null;
  settlementOn: string | null;
  completedAt: string | null;

  cancelReason: string;
  cancelledAt: string | null;

  createdByPartyId: string;
  createdAt: string;
  updatedAt: string | null;
}

/** 照片的對外形狀：沒有 object_key 與 SHA-256，下載一律走 route。 */
export interface RepairPhoto {
  id: string;
  recordId: string;
  caption: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

export interface RepairInternalNote {
  id: string;
  recordId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

export interface RepairView {
  record: RepairRecord;
  photos: RepairPhoto[];
  /** 內部備註。承租人與共同承租人讀不到，這個欄位是 null。 */
  internalNotes: RepairInternalNote[] | null;
}

/** 讀取的對象。承租人讀不到內部備註。 */
export type RepairAudience = 'lessor' | 'lessee';

export type { RepairPayer, RepairState };
