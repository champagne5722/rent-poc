// 案件模型的入口（#855）。純函式，不讀時鐘，「現在」一律由呼叫端傳入。說明在 docs/data-model.md。

import { BUSINESS_DEFINITIONS } from './definitions';
import { deriveListingEligibility, type ListingFacts } from './listing-eligibility';
import { deriveManagers, type ManagerFacts } from './managers';
import { deriveOwnerUnitView, type OwnerCaseFacts, type OwnerSubleaseFacts } from './owner-view';
import * as progress from './progress';
import * as registry from './registry';
import type { CaseConditions, CaseState, CaseTarget } from './types';

export * from './types';
export {
  DOCUMENT_STATUSES,
  SPINE_STEPS,
  type ActivationCheck,
  type CaseBlocker,
  type CaseFacts,
  type DocumentFacts,
  type DocumentItem,
  type DocumentStatus,
  type DocumentStatusReason,
  type DocumentSubjectFacts,
  type SpineStep,
} from './progress';
export type { ListingCaseFacts, ListingEligibility, ListingFacts } from './listing-eligibility';
export type { OwnerCaseFacts, OwnerCaseRow, OwnerSection, OwnerSubleaseFacts, OwnerSubleaseRow, OwnerUnitView, RentalMode } from './owner-view';
export { deriveSubleaseNotice, SUBLEASE_NOTICE_DAYS, type SubleaseNotice, type SubleaseNoticeFacts } from './sublease-notice';
export { BUSINESS_DEFINITIONS, RESERVED_CASE_KINDS, type CaseKind } from './definitions';
export { DOCUMENT_STATUS_LABELS, RENTAL_MODE_LABEL, SPINE_STEP_LABELS } from './labels';
export type { Manager, ManagerFacts } from './managers';
export { deriveSigningProgress } from './progress';

/** 用一份業務清單建立全部推導函式。正式程式用 `caseModel`，測試能傳入多一種業務的清單。 */
export function createCaseModel(definitions: registry.BusinessDefinitions) {
  const of = (kind: string) => registry.definitionOf(definitions, kind);
  return {
    definitionOf: of,
    requirementsOf: (kind: string, conditions: CaseConditions) => registry.requirementsOf(of(kind), conditions),
    canTransition: (kind: string, from: CaseState, to: CaseState) => registry.canTransition(of(kind), from, to),
    statesOf: (kind: string) => registry.statesOf(of(kind)),
    checkTargets: (kind: string, targets: readonly CaseTarget[]) => registry.checkTargets(of(kind), targets),
    isCaseInForce: (c: { caseKind: string; state: CaseState; termEnd: string | null }, now: Date) => progress.isCaseInForce(of(c.caseKind), c, now),
    deriveBlockers: (facts: progress.CaseFacts) => progress.deriveBlockers(of(facts.caseKind), facts),
    deriveDocumentItems: (facts: progress.CaseFacts, now: Date) => progress.deriveDocumentItems(of(facts.caseKind), facts, now),
    checkActivation: (facts: progress.CaseFacts) => progress.checkActivation(of(facts.caseKind), facts),
    deriveContractingState: (facts: progress.CaseFacts) => progress.deriveContractingState(of(facts.caseKind), facts),
    deriveSpineStep: (facts: progress.CaseFacts) => progress.deriveSpineStep(of(facts.caseKind), facts),
    deriveOwnerUnitView: (input: { rentalUnitId: string; cases: readonly OwnerCaseFacts[]; subleases: readonly OwnerSubleaseFacts[] }, now: Date) =>
      deriveOwnerUnitView(definitions, input, now),
    deriveManagers: (cases: readonly ManagerFacts[]) => deriveManagers(definitions, cases),
    deriveListingEligibility: (facts: ListingFacts, now: Date) => deriveListingEligibility(definitions, facts, now),
  };
}

export type CaseModel = ReturnType<typeof createCaseModel>;

export const caseModel = createCaseModel(BUSINESS_DEFINITIONS);
