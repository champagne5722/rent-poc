import type { CertificateLapseReason, CertificateState, InspectionCertificateView } from '../inspection-certificates/types';
import type { InspectionKind } from '../labels/inspection-labels';
import type { CertificateExternalCompletionSummary, InspectionDemandNotice, InspectionPhoto, InspectionDisplayRow, InspectionSupplement, InspectionView, MoveOutComparison } from '../inspection-records/types';
import { withholdCostForLessee } from '../repairs/repository';
import type { RepairAnnexRow, RepairPhoto, RepairView } from '../repairs/types';

// 承租人端的回應形狀（MIL-141，安全相關）。
// 承租人端的 route 不直接回 repository 的 view，一律經這個檔的 mapper。mapper 用白名單：每個物件逐欄位複製，
// 之後 repository 的 view 加了新欄位，承租人端不會自動多出新欄位，要看過再加。
//
// 去掉的欄位：
// - 所有別人的 party ID（建立人、處理人、報修人、確認的人）。承租人只拿到「是不是我」的布林值。
// - 內部備註（internalNotes）。承租人看不到，也不查。
// - 租賃單位 ID（rentalUnitId）、催告的記錄人姓名、出租方才用的 canDeemCompleted。
// - 費用、付款方、墊付人、償還方式與日期：只在付款方或墊付人是承租人自己時回傳（withholdCostForLessee，民法第 430 條）。
// 保留的名字：共同承租人的顯示名（確認進度與報修人要顯示）、處理人的顯示名、補充紀錄的作者名。這些是名字，不是識別碼。

// --- 修繕 ----------------------------------------------------------------------------------------------------

/** 設備附件的一列，不帶動產編號與提供者：承租人看合約上的內容，編號是主辦組織與屋主之間的連結。 */
export type TenantAnnexRow = Omit<RepairAnnexRow, 'movableId' | 'provider'>;

export const toTenantAnnexRow = (r: RepairAnnexRow): TenantAnnexRow => ({ rowNo: r.rowNo, name: r.name, quantity: r.quantity, repair: r.repair, note: r.note });

export interface TenantRepairRecord {
  id: string;
  caseId: string;
  kind: RepairView['record']['kind'];
  relatedRecordId: string | null;
  state: RepairView['record']['state'];
  reporterName: string;
  reporterRelation: RepairView['record']['reporterRelation'];
  /** 這筆是不是目前登入的承租人報的。 */
  reportedByMe: boolean;
  reportChannel: RepairView['record']['reportChannel'];
  reportedOn: string;
  location: string;
  description: string;
  annexRow: TenantAnnexRow | null;
  liabilityBasis: RepairView['record']['liabilityBasis'];
  lessorNotifiedOn: string | null;
  lessorNotifiedVia: RepairView['record']['lessorNotifiedVia'];
  demandOn: string | null;
  demandVia: RepairView['record']['demandVia'];
  demandDeadline: string | null;
  lessorRespondedOn: string | null;
  lessorResponse: string;
  entryNoticeOn: string | null;
  impactScope: string;
  impactFrom: string | null;
  impactTo: string | null;
  lesseeTerminatedOn: string | null;
  handlerName: string | null;
  startedAt: string | null;
  completedOn: string | null;
  repairedBy: string;
  /** 以下五個欄位只在付款方或墊付人是承租人時有值，否則是 null。 */
  cost: number | null;
  payer: RepairView['record']['payer'];
  advancedBy: RepairView['record']['advancedBy'];
  settlementMethod: RepairView['record']['settlementMethod'];
  settlementOn: string | null;
  completedAt: string | null;
  cancelReason: string;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string | null;
}

export interface TenantRepairPhoto {
  id: string;
  recordId: string;
  caption: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

export interface TenantRepairView {
  record: TenantRepairRecord;
  photos: TenantRepairPhoto[];
}

function toTenantRepairPhoto(p: RepairPhoto): TenantRepairPhoto {
  return { id: p.id, recordId: p.recordId, caption: p.caption, fileName: p.fileName, contentType: p.contentType, byteSize: p.byteSize, createdAt: p.createdAt };
}

/** 修繕 view 的白名單 mapper。viewerPartyId 是目前登入的承租人，只用來算 reportedByMe，不會出現在回應。 */
export function toTenantRepairView(view: RepairView, viewerPartyId: string): TenantRepairView {
  // 費用過濾在 repository 已做過一次。這裡再做一次，mapper 單獨使用時也不會漏
  const r = withholdCostForLessee(view.record);
  return {
    record: {
      id: r.id,
      caseId: r.caseId,
      kind: r.kind,
      relatedRecordId: r.relatedRecordId,
      state: r.state,
      reporterName: r.reporterName,
      reporterRelation: r.reporterRelation,
      reportedByMe: r.reporterPartyId === viewerPartyId,
      reportChannel: r.reportChannel,
      reportedOn: r.reportedOn,
      location: r.location,
      description: r.description,
      annexRow: r.annexRow ? toTenantAnnexRow(r.annexRow) : null,
      liabilityBasis: r.liabilityBasis,
      lessorNotifiedOn: r.lessorNotifiedOn,
      lessorNotifiedVia: r.lessorNotifiedVia,
      demandOn: r.demandOn,
      demandVia: r.demandVia,
      demandDeadline: r.demandDeadline,
      lessorRespondedOn: r.lessorRespondedOn,
      lessorResponse: r.lessorResponse,
      entryNoticeOn: r.entryNoticeOn,
      impactScope: r.impactScope,
      impactFrom: r.impactFrom,
      impactTo: r.impactTo,
      lesseeTerminatedOn: r.lesseeTerminatedOn,
      handlerName: r.handlerName,
      startedAt: r.startedAt,
      completedOn: r.completedOn,
      repairedBy: r.repairedBy,
      cost: r.cost,
      payer: r.payer,
      advancedBy: r.advancedBy,
      settlementMethod: r.settlementMethod,
      settlementOn: r.settlementOn,
      completedAt: r.completedAt,
      cancelReason: r.cancelReason,
      cancelledAt: r.cancelledAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    },
    photos: view.photos.map(toTenantRepairPhoto),
  };
}

// --- 點交 ----------------------------------------------------------------------------------------------------

export interface TenantInspectionRecord {
  id: string;
  caseId: string;
  kind: InspectionView['record']['kind'];
  state: InspectionView['record']['state'];
  inspectedOn: string | null;
  meters: { electricity: number | null; gas: number | null; water: number | null };
  rows: InspectionDisplayRow[];
  note: string;
  createdAt: string;
  submittedAt: string | null;
  confirmedAt: string | null;
  deemedCompletedAt: string | null;
  deemedNoticeId: string | null;
}

export interface TenantInspectionPhoto {
  id: string;
  recordId: string;
  supplementId: string | null;
  rowNo: number | null;
  caption: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

export interface TenantInspectionSupplement {
  id: string;
  recordId: string;
  authorSide: InspectionSupplement['authorSide'];
  authorName: string;
  stance: InspectionSupplement['stance'];
  body: string;
  createdAt: string;
}

/** 確認進度的一列。沒有 party ID，isMe 表示這一列是不是目前登入的承租人。 */
export interface TenantInspectionConfirmation {
  partyName: string;
  relation: 'lessee' | 'co_lessee';
  confirmedAt: string;
  isMe: boolean;
}

export interface TenantDemandNotice {
  id: string;
  recordId: string;
  noticedOn: string;
  deadlineOn: string;
  method: InspectionDemandNotice['method'];
  content: string;
  createdAt: string;
}

export interface TenantInspectionView {
  record: TenantInspectionRecord;
  photos: TenantInspectionPhoto[];
  supplements: TenantInspectionSupplement[];
  confirmations: TenantInspectionConfirmation[];
  progress: { requiredCount: number; confirmedCount: number };
  /** 催告與期限。沒有 canDeemCompleted：那是出租方的操作。 */
  demand: { notices: TenantDemandNotice[]; latestDeadlineOn: string | null; deadlinePassed: boolean };
  comparison: MoveOutComparison | null;
  /** 業者記錄「點交證明在系統外完成」（MIL-254）。只有完成日期與記錄時間，沒有備註與掃描檔。沒有記錄是 null。 */
  certificateExternalCompletion: CertificateExternalCompletionSummary | null;
}

export function toTenantInspectionPhoto(p: InspectionPhoto): TenantInspectionPhoto {
  return {
    id: p.id,
    recordId: p.recordId,
    supplementId: p.supplementId,
    rowNo: p.rowNo,
    caption: p.caption,
    fileName: p.fileName,
    contentType: p.contentType,
    byteSize: p.byteSize,
    createdAt: p.createdAt,
  };
}

export function toTenantInspectionSupplement(s: InspectionSupplement): TenantInspectionSupplement {
  return { id: s.id, recordId: s.recordId, authorSide: s.authorSide, authorName: s.authorName, stance: s.stance, body: s.body, createdAt: s.createdAt };
}

/** 點交 view 的白名單 mapper。viewerPartyId 只用來算 isMe，不會出現在回應。 */
export function toTenantInspectionView(view: InspectionView, viewerPartyId: string): TenantInspectionView {
  const r = view.record;
  return {
    record: {
      id: r.id,
      caseId: r.caseId,
      kind: r.kind,
      state: r.state,
      inspectedOn: r.inspectedOn,
      meters: { electricity: r.meters.electricity, gas: r.meters.gas, water: r.meters.water },
      rows: r.rows.map((row) => ({ rowNo: row.rowNo, name: row.name, quantity: row.quantity, repair: row.repair, condition: row.condition, note: row.note,
        // 退租清點時現在的那一件：承租人要看得到自己在確認什麼，不帶動產編號與提供者
        ...(row.notInUnit === undefined ? {} : { notInUnit: row.notInUnit, current: row.current ? { name: row.current.name, model: row.current.model, quantity: row.current.quantity } : null }),
      })),
      note: r.note,
      createdAt: r.createdAt,
      submittedAt: r.submittedAt,
      confirmedAt: r.confirmedAt,
      deemedCompletedAt: r.deemedCompletedAt,
      deemedNoticeId: r.deemedNoticeId,
    },
    photos: view.photos.map(toTenantInspectionPhoto),
    supplements: view.supplements.map(toTenantInspectionSupplement),
    confirmations: view.confirmations.map((c) => ({ partyName: c.partyName, relation: c.relation, confirmedAt: c.confirmedAt, isMe: c.partyId === viewerPartyId })),
    progress: { requiredCount: view.progress.requiredCount, confirmedCount: view.progress.confirmedCount },
    demand: {
      notices: view.demand.notices.map((n) => ({
        id: n.id,
        recordId: n.recordId,
        noticedOn: n.noticedOn,
        deadlineOn: n.deadlineOn,
        method: n.method,
        content: n.content,
        createdAt: n.createdAt,
      })),
      latestDeadlineOn: view.demand.latestDeadlineOn,
      deadlinePassed: view.demand.deadlinePassed,
    },
    comparison: view.comparison,
    certificateExternalCompletion: view.certificateExternalCompletion
      ? { completedOn: view.certificateExternalCompletion.completedOn, recordedAt: view.certificateExternalCompletion.recordedAt }
      : null,
  };
}

// --- 點交證明 ------------------------------------------------------------------------------------------------

/**
 * 承租人在案件頁看的點交證明狀態（MIL-141 畫面段 B）。只有狀態、時間與能不能下載。
 * 不含內容快照（content）、產出人、雜湊與規則版本：承租人頁不顯示它們。
 * 承租人讀得到的證明已經送簽（承租人端的查詢條件與資料庫政策都擋還沒送簽的）。
 */
export interface TenantCertificateStatus {
  id: string;
  inspectionId: string;
  kind: InspectionKind;
  state: CertificateState;
  lapseReason: CertificateLapseReason | null;
  /** 內容快照重算的雜湊與存的相同。不同時畫面不給下載。 */
  contentIntact: boolean;
  /** 讀的人是這一份的簽署人。不是時畫面不給下載（#1783）。 */
  canDownload: boolean;
  sentAt: string | null;
  completedAt: string | null;
  lapsedAt: string | null;
}

export function toTenantCertificateStatus(c: InspectionCertificateView): TenantCertificateStatus {
  return {
    id: c.id,
    inspectionId: c.inspectionId,
    kind: c.kind,
    state: c.state,
    lapseReason: c.lapseReason,
    contentIntact: c.contentIntact,
    canDownload: c.canDownload,
    sentAt: c.sentAt,
    completedAt: c.completedAt,
    lapsedAt: c.lapsedAt,
  };
}
