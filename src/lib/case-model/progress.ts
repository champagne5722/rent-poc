// 一件案件走到哪裡：前提、文件項目、能否生效、骨幹步驟。全部由事實推導，不存欄位（ADR-0112 決議 2）。

import type { CaseMemberRelation } from '../cases/transitions';
import { reviewSignableFrom, reviewSignableOn, taipeiDateOf } from '../review-period';
import { requirementsOf } from './registry';
import type { BusinessDefinition, CaseConditions, CaseLinkKind, CaseState, DocumentRequirement, DocumentStep, DocumentType } from './types';

/** 簽署標的目前的情況。沒有簽署標的的項目（通知出租人、共有人同意）由呼叫端換成同一組值。 */
export interface DocumentSubjectFacts {
  state: 'draft' | 'signing' | 'completed' | 'declined' | 'voided';
  /** 必填內容與簽名欄都齊了。說明書是檔案已上傳。 */
  contentReady: boolean;
  /** 交付日，台北日期 YYYY-MM-DD。 */
  deliveredOn: string | null;
}

/** case_documents 的一列，加上它的簽署標的。 */
export interface DocumentFacts {
  requirementKey: string;
  completionMethod: 'online' | 'paper' | 'auto';
  subject: DocumentSubjectFacts | null;
}

export interface CaseFacts {
  caseKind: string;
  state: CaseState;
  conditions: CaseConditions;
  targetCount: number;
  /** 已填好的當事人席位。 */
  filledSeats: readonly CaseMemberRelation[];
  /** 出面的人是所有權人，或授權文件已通過核對。 */
  authorityConfirmed: boolean;
  /** 已連結的前提案件。`effective` 用 isCaseInForce 算，而且前提案件必須涵蓋同一個租賃單位（ADR-0030 決議 5）。別家業者的前提只讀得到 effective（ADR-0106 決議 3）。 */
  prerequisites: readonly {
    link: CaseLinkKind;
    effective: boolean;
    /** 前提案件曾經生效，現在已經結束（#1675）。別家業者的前提不帶。 */
    ended?: boolean;
  }[];
  documents: readonly DocumentFacts[];
}

/** 被擋住、待準備、審閱期中、待送簽、簽署中、已完成、不適用。 */
export const DOCUMENT_STATUSES = ['blocked', 'todo', 'in_review', 'ready', 'signing', 'done', 'not_applicable'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** 狀態的原因，畫面用它寫下一步。 */
export type DocumentStatusReason =
  | { type: 'prerequisite'; links: CaseLinkKind[] }
  | { type: 'document'; requirementKey: string }
  | { type: 'parties_not_confirmed' }
  | { type: 'case_not_active' }
  | { type: 'not_delivered' }
  | { type: 'signable_on'; date: string }
  | { type: 'redo'; outcome: 'declined' | 'voided' }
  | { type: 'condition_off' }
  | { type: 'case_aborted' };

export interface DocumentItem {
  requirementKey: string;
  documentType: DocumentType;
  title: string;
  step: DocumentStep;
  required: boolean;
  status: DocumentStatus;
  reason: DocumentStatusReason | null;
}

export interface CaseBlocker {
  link: CaseLinkKind;
  /** 前提案件的業務。 */
  caseKind: string;
  /** 已連到前提案件，但還沒生效。false 是還沒有連結。 */
  linked: boolean;
  /** 已連結的前提都已經結束，不會自己生效。其他情況不帶。 */
  ended?: true;
}

export const SPINE_STEPS = ['create', 'parties', 'documents', 'signing', 'ongoing', 'ended'] as const;
export type SpineStep = (typeof SPINE_STEPS)[number];

export const isBeforeActive = (state: CaseState) => state === 'draft' || state === 'signing';

const isCompleted = (facts: CaseFacts, key: string) =>
  facts.documents.some((d) => d.requirementKey === key && d.subject?.state === 'completed');

/** 生效中，而且期間的最後一天（含）還沒過。 */
export function isCaseInForce(def: BusinessDefinition, c: { state: CaseState; termEnd: string | null }, now: Date): boolean {
  if (c.state !== 'active') return false;
  return c.termEnd === null ? def.openEnded : taipeiDateOf(now) <= c.termEnd;
}

/** 「確認當事人」那一步完成：席位填齊、出面的人有授權、共有人同意已達門檻。 */
function partiesConfirmed(def: BusinessDefinition, facts: CaseFacts): boolean {
  const { seats, documents } = requirementsOf(def, facts.conditions);
  return (
    facts.authorityConfirmed &&
    seats.every((s) => s.step !== 'parties' || facts.filledSeats.includes(s.relation)) &&
    documents.every((d) => d.step !== 'parties' || !d.required || isCompleted(facts, d.key))
  );
}

/** 擋住這件案件的前提。空陣列是沒有被擋住。案件生效之後不再看前提。 */
export function deriveBlockers(def: BusinessDefinition, facts: CaseFacts): CaseBlocker[] {
  if (!isBeforeActive(facts.state)) return [];
  return requirementsOf(def, facts.conditions).prerequisites.flatMap(({ link, caseKind }) => {
    const linked = facts.prerequisites.filter((p) => p.link === link);
    return linked.some((p) => p.effective) ? [] : [{ link, caseKind, linked: linked.length > 0, ...(linked.length > 0 && linked.every((p) => p.ended) ? { ended: true as const } : {}) }];
  });
}

export function deriveDocumentItems(def: BusinessDefinition, facts: CaseFacts, now: Date): DocumentItem[] {
  const applicable = new Set(requirementsOf(def, facts.conditions).documents.map((d) => d.key));
  const rows = new Map(facts.documents.map((d) => [d.requirementKey, d]));
  for (const key of rows.keys()) {
    if (!def.documents.some((d) => d.key === key)) throw new RangeError(`${def.caseName}沒有這個文件項目：${key}`);
  }
  const blockers = deriveBlockers(def, facts);
  return def.documents
    .filter((d) => applicable.has(d.key) || rows.has(d.key))
    .map((requirement) => {
      const [status, reason] = applicable.has(requirement.key)
        ? statusOf(def, requirement, rows.get(requirement.key) ?? null, facts, applicable, blockers, now)
        : (['not_applicable', { type: 'condition_off' }] as StatusWithReason);
      const { key, documentType, title, step, required } = requirement;
      return { requirementKey: key, documentType, title, step, required, status, reason };
    });
}

type StatusWithReason = [DocumentStatus, DocumentStatusReason | null];

function statusOf(def: BusinessDefinition, requirement: DocumentRequirement, row: DocumentFacts | null, facts: CaseFacts, applicable: ReadonlySet<string>, blockers: readonly CaseBlocker[], now: Date): StatusWithReason {
  const subject = row?.subject ?? null;
  // 已簽與簽署中是法律事實，優先於案件的其他情況
  if (subject?.state === 'completed') return ['done', null];
  if (facts.state === 'aborted') return ['not_applicable', { type: 'case_aborted' }];
  if (subject?.state === 'signing') return ['signing', null];
  if (blockers.length > 0) return ['blocked', { type: 'prerequisite', links: blockers.map((b) => b.link) }];
  if (requirement.step === 'ongoing' && isBeforeActive(facts.state)) return ['blocked', { type: 'case_not_active' }];

  if (!row || !subject) return ['todo', null];
  if (subject.state === 'declined' || subject.state === 'voided') return ['todo', { type: 'redo', outcome: subject.state }];
  if (!subject.contentReady) return ['todo', null];
  if (requirement.reviewPeriod && row.completionMethod === 'online') {
    if (subject.deliveredOn === null) return ['todo', { type: 'not_delivered' }];
    if (now < reviewSignableFrom(subject.deliveredOn)) return ['in_review', { type: 'signable_on', date: reviewSignableOn(subject.deliveredOn) }];
  }
  // 送簽前的先後只看這件案件適用的項目
  if (requirement.step === 'documents' && !partiesConfirmed(def, facts)) return ['blocked', { type: 'parties_not_confirmed' }];
  const waitingFor = requirement.sendAfter?.find((key) => applicable.has(key) && !isCompleted(facts, key));
  if (waitingFor) return ['blocked', { type: 'document', requirementKey: waitingFor }];
  return ['ready', null];
}

export interface ActivationCheck {
  canActivate: boolean;
  /** 還沒完成的必要項目。 */
  outstanding: string[];
}

/** 必要項目全部完成，簽署中的案件才生效（ADR-0112 決議 4）。 */
export function checkActivation(def: BusinessDefinition, facts: CaseFacts): ActivationCheck {
  const outstanding = requirementsOf(def, facts.conditions)
    .documents.filter((d) => d.required && !isCompleted(facts, d.key))
    .map((d) => d.key);
  return { canActivate: facts.state === 'signing' && outstanding.length === 0, outstanding };
}

/**
 * 生效之前，案件是草稿還是簽署中（ADR-0112 決議 4）。已生效、已結束與已放棄的案件不變。
 * 只看「準備合約與文件」那一步的必要項目：有任何一項在簽或已完成就是簽署中，都沒有時回草稿。
 * 共有人同意書屬於「確認當事人」，送簽不算。生效另由 checkActivation 判斷。
 */
export function deriveContractingState(def: BusinessDefinition, facts: CaseFacts): CaseState {
  if (!isBeforeActive(facts.state)) return facts.state;
  const contracting = requirementsOf(def, facts.conditions).documents.filter((d) => d.required && d.step === 'documents');
  const started = contracting.some((d) =>
    facts.documents.some((row) => row.requirementKey === d.key && (row.subject?.state === 'signing' || row.subject?.state === 'completed')),
  );
  return started ? 'signing' : 'draft';
}

/** 案件在六步骨幹的哪一步。草稿由當事人是否都確認，分成「確認當事人」與「準備合約與文件」。 */
export function deriveSpineStep(def: BusinessDefinition, facts: CaseFacts): SpineStep {
  if (facts.state === 'signing') return 'signing';
  if (facts.state === 'active') return 'ongoing';
  if (facts.state !== 'draft') return 'ended';
  if (facts.targetCount === 0) return 'create';
  return partiesConfirmed(def, facts) ? 'documents' : 'parties';
}

/** 到簽約的進度 n/m（ADR-0113 決議 6）：生效前必須完成的項目有幾項，已完成幾項。生效後才做的項目與不適用的項目不算。 */
export function deriveSigningProgress(items: readonly DocumentItem[]): { done: number; total: number } {
  const counted = items.filter((i) => i.required && i.step !== 'ongoing' && i.status !== 'not_applicable');
  return { done: counted.filter((i) => i.status === 'done').length, total: counted.length };
}
