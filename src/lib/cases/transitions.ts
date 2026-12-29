// 案件狀態機（ADR-0016 決議 1、3、6、9、11，ADR-0023 決議 4，ADR-0024 決議 2 到 4）。
// 案件何時生效由案件模型（src/lib/case-model）判斷，這裡只處理輸入與事件（ADR-0112）。
// 純函式，沒有 I/O。不接受時回傳 null，寫法沿用 src/lib/transitions.ts 的 decideTransition。
// 寫入、樂觀鎖、input_rejected 事件與 outbox 由之後的 dispatch() 負責，見同目錄 README.md。

import { caseModel } from '../case-model';
import type { CaseEndSource } from '../case-end-source';
import type { CaseConditions, CaseFacts, DocumentSubjectFacts } from '../case-model';
import type { EntrustmentCaseKind, TenancyCaseKind } from './case-kind';
import { caseRuleVariantOf, isManagerOperated } from './rule-variant';

export const CASE_KINDS = ['lease', 'management'] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export const LEASE_CASE_STATES = ['draft', 'signing', 'active', 'move_out', 'settling', 'closed', 'aborted'] as const;
export type LeaseCaseState = (typeof LEASE_CASE_STATES)[number];

export const MANAGEMENT_CASE_STATES = ['draft', 'signing', 'active', 'terminated', 'expired', 'aborted'] as const;
export type ManagementCaseState = (typeof MANAGEMENT_CASE_STATES)[number];

export type CaseState = LeaseCaseState | ManagementCaseState;

/** 業務類型：自管、代管（ADR-0030 決議 3）。只有租賃案件有，其他案件種類沒有業務類型，資料上是 NULL。 */
export const BUSINESS_TYPES = ['self_managed', 'managed'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/** 案件成員關係（ADR-0016 決議 14）。 */
export const CASE_MEMBER_RELATIONS = [
  'lessor',
  'lessee',
  'co_lessee',
  'mandator',
  'mandatary',
  'owner',
  'practitioner',
  'broker',
] as const;
export type CaseMemberRelation = (typeof CASE_MEMBER_RELATIONS)[number];

/** 承租人端的關係：承租人與共同承租人（ADR-0022 決議 6）。承租人身分、承租人端查詢與 email 更新共用。 */
export const TENANT_RELATIONS = ['lessee', 'co_lessee'] as const satisfies readonly CaseMemberRelation[];
export type TenantRelation = (typeof TENANT_RELATIONS)[number];

export function isTenantRelation(relation: string): relation is TenantRelation {
  return (TENANT_RELATIONS as readonly string[]).includes(relation);
}

/** 案件的一個文件項目：它的簽署標的，以及標的目前的情況。沒有標的是 null。 */
export interface SnapshotDocument {
  requirementKey: string;
  subjectId: string | null;
  state: DocumentSubjectFacts['state'] | null;
}

interface CaseSnapshotBase {
  id: string;
  stateVersion: number;
  /** 仲介成交的租賃案件多一個必要項目（不動產說明書）。共有人同意在送簽前已經檢查，不在這裡再看一次。 */
  brokered?: boolean;
  /** 案件只認自己的文件項目的送簽、完成、拒簽、撤回（ADR-0016 決議 11，ADR-0112 決議 4）。 */
  documents: readonly SnapshotDocument[];
  /** 案件有任何一份合約或附件二在簽署中，包括文件項目目前沒有指向的那一份。只有放棄案件看它（#1664、#1667）。 */
  subjectInSigning: boolean;
  /** 案件有任何一份合約已由雙方簽完，包括文件項目目前沒有指向的那一份。只有放棄案件看它（#1276）。 */
  contractCompleted: boolean;
}

export interface LeaseCaseSnapshot extends CaseSnapshotBase {
  kind: 'lease';
  state: LeaseCaseState;
  /** 案件種類（MIL-198）。退租與移交的規則看它，租賃案件再加業務類型。這裡是租約案件，所以不含委託管理與委託租賃案件。 */
  caseKind: TenancyCaseKind;
  /** 只有租賃案件有。包租案件與轉租案件是 null，規則分類改看案件種類。 */
  businessType: BusinessType | null;
}

export interface ManagementCaseSnapshot extends CaseSnapshotBase {
  kind: 'management';
  caseKind: EntrustmentCaseKind;
  state: ManagementCaseState;
  /** 委託期間的最後一天（含），YYYY-MM-DD，台灣時間。未定時是 null。 */
  validUntil: string | null;
}

export type CaseSnapshot = LeaseCaseSnapshot | ManagementCaseSnapshot;

/** 退租結案時要檢查的未結事項（ADR-0016 決議 6）。 */
export interface UnsettledFacts {
  depositBalanceNonZero: boolean;
  settlementStatementIncomplete: boolean;
  /** 只有租賃代管與轉租案件有退還證明。租賃自管與包租案件傳 false。 */
  returnProofIncomplete: boolean;
}

export type CaseInput =
  // 合約訂閱（ADR-0016 決議 11）
  | { type: 'contract_sent'; contractId: string }
  | { type: 'contract_completed'; contractId: string }
  | { type: 'contract_declined'; contractId: string; reason: string | null }
  | { type: 'contract_voided'; contractId: string }
  // 合約以外的簽署文件：附件二與不動產說明書（ADR-0112 決議 5、6）
  | { type: 'document_sent'; documentId: string }
  | { type: 'document_completed'; documentId: string }
  | { type: 'document_declined'; documentId: string; reason: string | null }
  /** `reason` 只在已完成的附件二因為契約內容改變而作廢時帶。 */
  | { type: 'document_voided'; documentId: string; reason?: string }
  // 使用者操作
  /** 放棄。簽署中的案件得在另一份文件被拒簽或撤回之後放棄（見 abandonBlocker）。 */
  | { type: 'abandon'; reason?: string | null; contractEndedByAgreement?: boolean }
  /** `endPayload` 是結束原因（#1038，src/lib/inspection-records/end-reason.ts 的 endReasonPayload），原樣寫進 move_out_started 事件。 */
  | { type: 'start_move_out'; endPayload?: Readonly<Record<string, string | boolean | null>> }
  | { type: 'cancel_move_out' }
  | { type: 'complete_move_out_inspection' }
  /** 業者記錄點交證明在系統外完成（MIL-254）。與 complete_move_out_inspection 同一個轉移，事件多一個固定的 via，說明走哪一條路。 */
  | { type: 'complete_move_out_certificate_external' }
  | { type: 'advance_after_notice'; noticeNote: string }
  /** 屋主記錄包租案件已結束（MIL-257）。租期已過、沒有進行中的轉租等條件由資料函式判定，純函式只管狀態與案件種類。
   * `endSource` 是結束的來源（#1556，src/lib/case-end-source）。三個結案的輸入都記進結案事件；沒有時（沒有有效的發起退租，或沒填原因）不寫這個欄位。 */
  | { type: 'release_master_lease'; endSource?: CaseEndSource | null }
  | { type: 'close'; unsettled: UnsettledFacts; unsettledReason: string | null; endSource?: CaseEndSource | null }
  | { type: 'terminate_mandate'; reason: string }
  // 系統轉移
  /** 續約案件的新約起租日到了，上一件案件結束（#1557）。effectiveDate 是新約起租日。欠租、押金轉入與續約關係由 case-store/renewal-settlement.ts 判斷，純函式只管狀態與日期。 */
  | { type: 'renewal_effective'; effectiveDate: string }
  | { type: 'mandate_expired' }
  | { type: 'handover_effective'; handoverId: string; effectiveDate: string; endSource?: CaseEndSource | null };

export type CaseInputType = CaseInput['type'];

// 資料庫事件 type 的 CHECK 仍保留 'paper_contract_registered'（MIL-251 不改 migration）。程式不再產生它。
export const CASE_EVENT_TYPES = [
  'created',
  'succeeded',
  'migrated',
  'input_rejected',
  'contract_sent',
  'contract_completed',
  'contract_declined',
  'contract_voided',
  'aborted',
  'move_out_started',
  'move_out_cancelled',
  'move_out_inspection_completed',
  'advanced_after_notice',
  'closed',
  'terminated',
  'expired',
  'handed_over',
  // MIL-115：資料層加的兩個案件層動作。不是狀態轉移，decideCaseTransition 不產生它們。
  /** 加入案件成員（送簽時的承租人、手動加入的共同承租人）。 */
  'member_added',
  /** 案件的目前合約改指向另一份合約：建立案件時掛第一份草稿，或撤回、拒簽後複製的新草稿。 */
  'contract_attached',
  /** 承租人或共同承租人換 email：舊成員列關閉，新 party 加一列（MIL-121，P0-21 AC5）。payload 只放 ID。 */
  'member_replaced',
  /** 換承租人之後重新送簽，前一位承租人的成員列關閉（#1268）。payload 只放 ID。 */
  'member_ended',
  // #855：合約以外的簽署文件。狀態不變時也寫，案件頁才看得到每一份文件走到哪裡。
  'document_sent',
  'document_completed',
  'document_declined',
  'document_voided',
  /** 案件的文件項目改指向另一份文件：建立，或拒簽、撤回後的新草稿。 */
  'document_attached',
  /** 平台寄出或業者記錄了轉租的書面通知（ADR-0112 決議 7）。 */
  'lessor_notified',
  /** 把附件二交給一位承租人或共同承租人（#1053，條例第 29 條第 2 項）。payload 放 status（labels 的 SUBLEASE_CONSENT_DELIVERY_EVENT_LABELS）與交付編號，產生失敗時改放合約編號。 */
  'sublease_consent_delivery',
  /** 承辦人改派。payload 只放成員 ID。 */
  'assignee_changed',
  /** 來源案件：已建立續約案件（#1473）。payload 只放續約案件的編號。 */
  'renewal_started',
  /** 續約案件：續約自上一件案件（#1473）。payload 只放來源案件的編號。 */
  'renewed_from',
] as const;
export type CaseEventType = (typeof CASE_EVENT_TYPES)[number];

export interface CaseEvent {
  type: CaseEventType;
  /** ISO 8601，取自呼叫者傳入的 now。 */
  occurredAt: string;
  payload: Readonly<Record<string, string | boolean | null>>;
}

export type OutboxTask =
  /** 委託管理案件生效後，自動連結受託人組織內既有的代管租賃案件（ADR-0023 決議 4、P0-11 AC3）。 */
  | { type: 'link_managed_lease_cases'; mandateCaseId: string }
  /** 關閉受託人在連結案件的成員 valid_period（ADR-0016 決議 15、ADR-0024 決議 3）。 */
  | { type: 'close_mandatary_valid_period'; mandateCaseId: string }
  /** 通知屋主移交（P0-11 AC5）。 */
  | { type: 'notify_mandator_handover'; mandateCaseId: string }
  /** 有未結事項仍結案時寫稽核紀錄（ADR-0016 決議 6）。 */
  | { type: 'audit_unsettled_close'; caseId: string; reason: string };

export interface CaseTransitionDecision<S extends CaseState = CaseState> {
  state: S;
  event: CaseEvent;
  outbox: OutboxTask[];
}

/** 由案件快照與輸入決定下一狀態、案件事件與 outbox 任務。不接受時回傳 null。 */
export function decideCaseTransition(
  snapshot: LeaseCaseSnapshot,
  input: CaseInput,
  now: Date,
): CaseTransitionDecision<LeaseCaseState> | null;
export function decideCaseTransition(
  snapshot: ManagementCaseSnapshot,
  input: CaseInput,
  now: Date,
): CaseTransitionDecision<ManagementCaseState> | null;
export function decideCaseTransition(
  snapshot: CaseSnapshot,
  input: CaseInput,
  now: Date,
): CaseTransitionDecision | null;
export function decideCaseTransition(
  snapshot: CaseSnapshot,
  input: CaseInput,
  now: Date,
): CaseTransitionDecision | null {
  return snapshot.kind === 'lease' ? decideLease(snapshot, input, now) : decideManagement(snapshot, input, now);
}

type DocumentInput = Extract<CaseInput, { type: `contract_${string}` | `document_${string}` }>;

const SUBJECT_STATE = {
  contract_sent: 'signing',
  contract_completed: 'completed',
  contract_declined: 'declined',
  contract_voided: 'voided',
  document_sent: 'signing',
  document_completed: 'completed',
  document_declined: 'declined',
  document_voided: 'voided',
} as const satisfies Record<DocumentInput['type'], DocumentSubjectFacts['state']>;

/** 快照換成案件模型的事實。當事人與前提在送簽前已經檢查，這裡只問「文件走到哪裡」。 */
function factsOf(snapshot: CaseSnapshot, documents: readonly SnapshotDocument[], state: CaseState): CaseFacts {
  const conditions: CaseConditions = {
    businessType: snapshot.kind === 'lease' ? snapshot.businessType : null,
    brokered: snapshot.brokered === true,
    coOwned: false,
  };
  return {
    caseKind: snapshot.caseKind,
    state,
    conditions,
    targetCount: 1,
    filledSeats: [],
    authorityConfirmed: true,
    prerequisites: [],
    documents: documents.map((d) => ({
      requirementKey: d.requirementKey,
      completionMethod: 'online',
      subject: d.state === null ? null : { state: d.state, contentReady: true, deliveredOn: null },
    })),
  };
}

// 文件項目的送簽、完成、拒簽、撤回（ADR-0112 決議 4）。下一個狀態由案件模型推導：
// 第一個必要項目送簽時進入簽署中，必要項目全部完成才生效，沒有任何一項在簽或已完成時回草稿。
// 狀態不變時仍然回事件，案件頁才看得到每一份文件走到哪裡。
function decideDocumentInput(snapshot: CaseSnapshot, input: DocumentInput, now: Date): CaseTransitionDecision<'signing' | 'active' | 'draft'> | null {
  const subjectId = 'contractId' in input ? input.contractId : input.documentId;
  const target = snapshot.documents.find((d) => d.subjectId === subjectId);
  if (!target) return null;
  const withState = (state: SnapshotDocument['state']) => snapshot.documents.map((d) => (d === target ? { ...d, state } : d));

  const sent = input.type === 'contract_sent' || input.type === 'document_sent';
  if (sent) {
    // 這份文件送簽之前，案件應該在哪個狀態。對不上就是重複或過期的送簽
    if (caseModel.deriveContractingState(factsOf(snapshot, withState('draft'), 'draft')) !== snapshot.state) return null;
  } else if (snapshot.state !== 'signing') {
    return null;
  }

  const after = factsOf(snapshot, withState(SUBJECT_STATE[input.type]), 'signing');
  const next = caseModel.checkActivation(after).canActivate ? 'active' : caseModel.deriveContractingState(after);
  const payload = {
    ...('contractId' in input ? { contractId: input.contractId } : { documentId: input.documentId, requirementKey: target.requirementKey }),
    ...('reason' in input ? { reason: input.reason } : {}),
  };
  return decision(next as 'signing' | 'active' | 'draft', input.type, now, payload);
}

/** 不能放棄的原因。 */
export type AbandonBlocker =
  /** 案件已生效、已結束或已放棄。 */
  | 'wrong_state'
  /** 還有文件在簽署中，要先撤回。 */
  | 'document_in_signing'
  /** 契約已經雙方簽完。放棄前，業者必須確認雙方已同意終止這份契約，並填寫原因。 */
  | 'completed_contract_needs_agreement';

/**
 * 現在能不能放棄案件。案件的任何一份合約或附件二在簽署中時都不能，草稿的案件也一樣（#1664、#1667）：
 * 同一件案件能有兩份合約或兩份附件二，在簽署中的可能不是文件項目目前指向的那一份。
 * 簽署中的案件，沒有任何文件在簽，而且必要項目沒有全部完成時能放棄：例如包租契約書已完成，附件二被出租人拒簽。
 * 已完成的契約在雙方之間仍然有效（民法第 153 條第 1 項），平台不能讓它失效，所以要業者確認雙方已同意終止。
 * 草稿的案件也一樣：#1276 之前，送出的能不是目前的那一份，簽完後案件仍停在草稿。
 * 已完成的文件不刪除，也不改狀態（ADR-0006）。
 */
export function abandonBlocker(snapshot: Pick<CaseSnapshot, 'state' | 'documents' | 'subjectInSigning' | 'contractCompleted'>, input: { reason?: string | null; contractEndedByAgreement?: boolean }): AbandonBlocker | null {
  if (snapshot.state !== 'draft' && snapshot.state !== 'signing') return 'wrong_state';
  if (snapshot.subjectInSigning) return 'document_in_signing';
  if (snapshot.state === 'signing' && snapshot.documents.some((d) => d.state === 'signing')) return 'document_in_signing';
  if (snapshot.contractCompleted && (input.contractEndedByAgreement !== true || !input.reason?.trim())) return 'completed_contract_needs_agreement';
  return null;
}

function decideAbandon(snapshot: CaseSnapshot, input: Extract<CaseInput, { type: 'abandon' }>, now: Date): CaseTransitionDecision<'aborted'> | null {
  if (abandonBlocker(snapshot, input) !== null) return null;
  if (snapshot.state === 'draft' && !snapshot.contractCompleted) return decision('aborted', 'aborted', now);
  // 簽完的契約不一定是目前的那一份（#1276 之前的資料），所以契約看 contractCompleted
  const completed = snapshot.documents.filter((d) => d.state === 'completed' || (snapshot.contractCompleted && d.requirementKey.endsWith('.contract'))).map((d) => d.requirementKey);
  return decision('aborted', 'aborted', now, {
    completedDocuments: completed.join(','),
    contractEndedByAgreement: input.contractEndedByAgreement === true,
    reason: input.reason?.trim() || null,
  });
}

function decideLease(
  snapshot: LeaseCaseSnapshot,
  input: CaseInput,
  now: Date,
): CaseTransitionDecision<LeaseCaseState> | null {
  const { state } = snapshot;
  switch (input.type) {
    case 'contract_sent':
    case 'contract_completed':
    case 'contract_declined':
    case 'contract_voided':
    case 'document_sent':
    case 'document_completed':
    case 'document_declined':
    case 'document_voided':
      return decideDocumentInput(snapshot, input, now);
    case 'abandon':
      return decideAbandon(snapshot, input, now);
    case 'start_move_out':
      return state === 'active' ? decision('move_out', 'move_out_started', now, input.endPayload ?? {}) : null;
    case 'cancel_move_out':
      return state === 'move_out' ? decision('active', 'move_out_cancelled', now) : null;
    case 'complete_move_out_inspection':
      return state === 'move_out' ? decision('settling', 'move_out_inspection_completed', now) : null;
    case 'complete_move_out_certificate_external':
      // 事件類型沿用 move_out_inspection_completed（資料庫的事件類型 CHECK 不動）。payload 固定，不放使用者輸入
      return state === 'move_out'
        ? decision('settling', 'move_out_inspection_completed', now, { via: 'certificate_external' })
        : null;
    case 'advance_after_notice': {
      const note = input.noticeNote.trim();
      if (state !== 'move_out' || note === '') return null;
      return decision('settling', 'advanced_after_notice', now, { noticeNote: note });
    }
    case 'close':
      return state === 'settling' ? decideClose(snapshot, input.unsettled, input.unsettledReason, now, input.endSource ?? null) : null;
    case 'handover_effective': {
      // 移交只適用代管租賃案件（ADR-0024 決議 1），舊案件轉 closed（決議 3）
      if (variantOf(snapshot) !== 'lease_managed') return null;
      if (state !== 'active' && state !== 'move_out' && state !== 'settling') return null;
      if (!isOnOrAfter(now, input.effectiveDate)) return null;
      const payload = { handoverId: input.handoverId, effectiveDate: input.effectiveDate };
      return {
        state: 'closed',
        event: buildCaseEvent('handed_over', now, { ...payload, unsettledReason: input.handoverId, ...endSourcePayload(input.endSource) }),
        outbox: [{ type: 'audit_unsettled_close', caseId: snapshot.id, reason: input.handoverId }],
      };
    }
    case 'release_master_lease': {
      // 只適用包租案件（MIL-257）。事件沿用 closed（資料庫的事件類型 CHECK 不動），不沿用 handed_over：它的標籤是「移交生效」。
      // payload 只有固定的 via 與結束的來源，不放使用者輸入。沒有 outbox：包租案件的押金與結算不在平台內，無法判定有沒有未結事項
      if (snapshot.caseKind !== 'master_lease') return null;
      if (state !== 'active' && state !== 'move_out' && state !== 'settling') return null;
      return decision('closed', 'closed', now, { via: 'owner_release', ...endSourcePayload(input.endSource) });
    }
    case 'renewal_effective':
      // 生效中直接到已結案，不經退租、點交與結算（只限續約，修訂 ADR-0016 決議 3）。退租中的案件照退租流程走，不接受。
      // 事件沿用 closed。endedOn 是新約起租日：漏跑幾天才執行時，結束日期不是執行的那一天。沒有未結原因：押金在同一個交易轉走
      if (state !== 'active' || !isOnOrAfter(now, input.effectiveDate)) return null;
      return decision('closed', 'closed', now, { endSource: 'renewal', endedOn: input.effectiveDate });
    case 'terminate_mandate':
    case 'mandate_expired':
      return null;
  }
}

function variantOf(snapshot: LeaseCaseSnapshot) {
  return caseRuleVariantOf({ caseKind: snapshot.caseKind, businessType: snapshot.businessType });
}

/** 結案事件裡的結束來源。沒有來源時不寫這個欄位。 */
const endSourcePayload = (endSource: CaseEndSource | null | undefined): Record<string, string> => (endSource ? { endSource } : {});

function decideClose(
  snapshot: LeaseCaseSnapshot,
  unsettled: UnsettledFacts,
  unsettledReason: string | null,
  now: Date,
  endSource: CaseEndSource | null,
): CaseTransitionDecision<LeaseCaseState> | null {
  // 租賃自管與包租案件沒有退還證明，不列入（包租案件沿用自管的規則，待法務確認）
  const items = {
    depositBalanceNonZero: unsettled.depositBalanceNonZero,
    settlementStatementIncomplete: unsettled.settlementStatementIncomplete,
    returnProofIncomplete: isManagerOperated(variantOf(snapshot)) && unsettled.returnProofIncomplete,
  };
  const hasUnsettled = Object.values(items).some(Boolean);
  const source = endSourcePayload(endSource);
  if (!hasUnsettled) return decision('closed', 'closed', now, { ...items, unsettledReason: null, ...source });

  const reason = unsettledReason?.trim() ?? '';
  if (reason === '') return null;
  return {
    state: 'closed',
    event: buildCaseEvent('closed', now, { ...items, unsettledReason: reason, ...source }),
    outbox: [{ type: 'audit_unsettled_close', caseId: snapshot.id, reason }],
  };
}

function decideManagement(
  snapshot: ManagementCaseSnapshot,
  input: CaseInput,
  now: Date,
): CaseTransitionDecision<ManagementCaseState> | null {
  const { state, id } = snapshot;
  switch (input.type) {
    case 'contract_sent':
    case 'contract_declined':
    case 'contract_voided':
    case 'document_sent':
    case 'document_completed':
    case 'document_declined':
    case 'document_voided':
      return decideDocumentInput(snapshot, input, now);
    case 'contract_completed': {
      const next = decideDocumentInput(snapshot, input, now);
      // 續約時把既有的代管租賃案件連到新的委託管理案件。委託租賃案件底下沒有代管租賃案件
      if (next === null || next.state !== 'active' || snapshot.caseKind !== 'management') return next;
      return { ...next, outbox: [{ type: 'link_managed_lease_cases', mandateCaseId: id }] };
    }
    case 'abandon':
      return decideAbandon(snapshot, input, now);
    case 'terminate_mandate': {
      const reason = input.reason.trim();
      if (state !== 'active' || reason === '') return null;
      return {
        state: 'terminated',
        event: buildCaseEvent('terminated', now, { reason }),
        outbox: endMandateTasks(id, { notifyMandator: true }),
      };
    }
    case 'mandate_expired':
      // validUntil 是最後一天（含），隔天起屆滿
      if (state !== 'active' || snapshot.validUntil === null) return null;
      if (taiwanDate(now) <= snapshot.validUntil) return null;
      return {
        state: 'expired',
        event: buildCaseEvent('expired', now, { validUntil: snapshot.validUntil }),
        outbox: endMandateTasks(id, { notifyMandator: true }),
      };
    case 'handover_effective':
      // 移交生效時舊委託管理案件轉 terminated（ADR-0024 決議 3）。屋主已在移交中，不再提示移交
      if (state !== 'active' || !isOnOrAfter(now, input.effectiveDate)) return null;
      return {
        state: 'terminated',
        event: buildCaseEvent('handed_over', now, { handoverId: input.handoverId, effectiveDate: input.effectiveDate }),
        outbox: endMandateTasks(id, { notifyMandator: false }),
      };
    case 'start_move_out':
    case 'cancel_move_out':
    case 'complete_move_out_inspection':
    case 'complete_move_out_certificate_external':
    case 'advance_after_notice':
    case 'release_master_lease':
    case 'renewal_effective':
    case 'close':
      return null;
  }
}

function endMandateTasks(mandateCaseId: string, options: { notifyMandator: boolean }): OutboxTask[] {
  const tasks: OutboxTask[] = [{ type: 'close_mandatary_valid_period', mandateCaseId }];
  if (options.notifyMandator) tasks.push({ type: 'notify_mandator_handover', mandateCaseId });
  return tasks;
}

function decision<S extends CaseState>(
  state: S,
  type: CaseEventType,
  now: Date,
  payload: CaseEvent['payload'] = {},
): CaseTransitionDecision<S> {
  return { state, event: buildCaseEvent(type, now, payload), outbox: [] };
}

export function buildCaseEvent(type: CaseEventType, now: Date, payload: CaseEvent['payload'] = {}): CaseEvent {
  return { type, occurredAt: now.toISOString(), payload };
}

const TAIWAN_OFFSET_MS = 8 * 60 * 60 * 1000;

/** now 在台灣時間的日期，YYYY-MM-DD。 */
export function taiwanDate(now: Date): string {
  return new Date(now.getTime() + TAIWAN_OFFSET_MS).toISOString().slice(0, 10);
}

// YYYY-MM-DD 字串可以直接比大小
function isOnOrAfter(now: Date, date: string): boolean {
  return taiwanDate(now) >= date;
}
