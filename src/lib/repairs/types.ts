import type { RepairPayer, RepairState } from '../tenancy-records';
import type { EquipmentProvider, RepairResponsibility } from '../types';

// 修繕紀錄的型別（MIL-133，ADR-0051 決議 10，migration 0110_inspections_and_repairs）。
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

/** 建立時從合約凍結的設備附件快照的那一列，含動產編號與提供者。rowNo 是 contractEquipmentAnnex() 回傳陣列的 0 起算索引。 */
export interface RepairAnnexRow {
  rowNo: number;
  movableId: string;
  provider: EquipmentProvider;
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

/**
 * 讀取的對象。
 * lessor：主辦組織的成員，讀得到全部，含內部備註。
 * lessor_external：別的組織的屋主（出租人關係的案件成員），讀得到費用，讀不到內部備註（內部備註只給主辦組織自己）。
 * lessee：承租人與共同承租人，讀不到內部備註。費用、付款方、墊付人、償還方式與日期也被濾掉，除非付款方或墊付人是承租人（見 withholdCostForLessee）。
 */
export type RepairAudience = 'lessor' | 'lessor_external' | 'lessee';

/**
 * GET 列表的 meta：目前呼叫者能不能寫、能不能轉知、能不能以屋主身分處理。畫面靠它決定顯示哪些控制項，不自己判斷角色與委託範圍。
 * canOwnerHandle：代管案件中業者不能代為處理修繕時（範圍不含修繕、委託無效、業者不符代操作條件），案件的出租人（屋主）能處理修繕（#1080）。
 */
export interface RepairListMeta {
  canManage: boolean;
  canForward: boolean;
  canOwnerHandle: boolean;
}

/** 合約凍結的設備附件列（登錄修繕時選「對應設備」用）。 */
export type RepairAnnexOption = RepairAnnexRow;

export type { RepairPayer, RepairState };
