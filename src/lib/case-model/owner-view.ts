// 屋主依租賃單位看的簽約清單（ADR-0112）。它是檢視，不是資料：把屋主是當事人的案件排在一起。

import { deriveBlockers, deriveDocumentItems, type CaseBlocker, type CaseFacts, type DocumentItem } from './progress';
import { definitionOf, type BusinessDefinitions } from './registry';
import type { CaseState, Entrustment } from './types';

/** 屋主是當事人的一件案件。 */
export interface OwnerCaseFacts extends CaseFacts {
  caseId: string;
  rentalUnitIds: readonly string[];
  hostOrgName: string;
  termStart: string | null;
  termEnd: string | null;
}

/** 包租業者轉租給別人的案件。屋主不是當事人，查詢只得帶這些欄位。 */
export interface OwnerSubleaseFacts {
  caseId: string;
  rentalUnitId: string;
  operatorName: string;
  state: CaseState;
  termStart: string;
  termEnd: string;
  /** 業者書面通知出租人的日期。 */
  notifiedOn: string | null;
  sublesseeName: string | null;
}

/** 出租方式（ADR-0104 決議 1）：自己出租、純代租、純代管、代租代管、包租包管。 */
export type RentalMode = 'self' | 'letting_only' | 'management_only' | 'letting_and_management' | 'master_lease';

export interface OwnerCaseRow {
  caseId: string;
  caseKind: string;
  caseName: string;
  hostOrgName: string;
  state: CaseState;
  termStart: string | null;
  termEnd: string | null;
  requiredDone: number;
  requiredTotal: number;
  blockers: CaseBlocker[];
  items: DocumentItem[];
}

export interface OwnerSection {
  /** 已生效的案件數與進行中的案件數。 */
  done: number;
  total: number;
  cases: OwnerCaseRow[];
  /** 已結束與已放棄的案件，預設不顯示。 */
  past: OwnerCaseRow[];
}

export type OwnerSubleaseRow = Omit<OwnerSubleaseFacts, 'rentalUnitId' | 'state'>;

export interface OwnerUnitView {
  rentalMode: RentalMode | null;
  entrust: OwnerSection;
  rent: OwnerSection;
  subleases: OwnerSubleaseRow[];
}

const PAST: ReadonlySet<CaseState> = new Set(['closed', 'terminated', 'expired', 'aborted']);
const BEFORE_ACTIVE: ReadonlySet<CaseState> = new Set(['draft', 'signing']);

export function deriveOwnerUnitView(
  definitions: BusinessDefinitions,
  input: { rentalUnitId: string; cases: readonly OwnerCaseFacts[]; subleases: readonly OwnerSubleaseFacts[] },
  now: Date,
): OwnerUnitView {
  const cases = input.cases.filter((c) => c.rentalUnitIds.includes(input.rentalUnitId));
  for (const c of cases) {
    const def = definitionOf(definitions, c.caseKind);
    if (def.ownerSection === null) throw new RangeError(`屋主不是${def.caseName}的當事人`);
  }
  const sectionOf = (section: 'entrust' | 'rent'): OwnerSection => {
    const rows = cases.filter((c) => definitionOf(definitions, c.caseKind).ownerSection === section).map((c) => rowOf(definitions, c, now));
    const current = rows.filter((r) => !PAST.has(r.state));
    return {
      done: current.filter((r) => !BEFORE_ACTIVE.has(r.state)).length,
      total: current.length,
      cases: current,
      past: rows.filter((r) => PAST.has(r.state)),
    };
  };
  return {
    rentalMode: rentalModeOf(definitions, cases),
    entrust: sectionOf('entrust'),
    rent: sectionOf('rent'),
    subleases: input.subleases
      .filter((s) => s.rentalUnitId === input.rentalUnitId && !PAST.has(s.state) && !BEFORE_ACTIVE.has(s.state))
      // 逐欄挑，呼叫端多帶的聯絡資料不會流出去
      .map((s) => ({
        caseId: s.caseId,
        operatorName: s.operatorName,
        termStart: s.termStart,
        termEnd: s.termEnd,
        notifiedOn: s.notifiedOn,
        sublesseeName: s.notifiedOn === null ? null : s.sublesseeName,
      })),
  };
}

function rowOf(definitions: BusinessDefinitions, c: OwnerCaseFacts, now: Date): OwnerCaseRow {
  const def = definitionOf(definitions, c.caseKind);
  const items = deriveDocumentItems(def, c, now);
  const required = items.filter((i) => i.required && i.status !== 'not_applicable');
  return {
    caseId: c.caseId,
    caseKind: c.caseKind,
    caseName: def.caseName,
    hostOrgName: c.hostOrgName,
    state: c.state,
    termStart: c.termStart,
    termEnd: c.termEnd,
    requiredDone: required.filter((i) => i.status === 'done').length,
    requiredTotal: required.length,
    blockers: deriveBlockers(def, c),
    items,
  };
}

/** 只看已送簽與已生效的案件。草稿還沒有決定任何事。 */
function rentalModeOf(definitions: BusinessDefinitions, cases: readonly OwnerCaseFacts[]): RentalMode | null {
  const counted = cases.filter((c) => c.state !== 'draft' && !PAST.has(c.state)).map((c) => definitionOf(definitions, c.caseKind));
  const entrusted = new Set<Entrustment | null>(counted.map((d) => d.entrusts));
  if (entrusted.has('master_lease')) return 'master_lease';
  if (entrusted.has('letting')) return entrusted.has('management') ? 'letting_and_management' : 'letting_only';
  if (entrusted.has('management')) return 'management_only';
  return counted.some((d) => d.leasesUnit) ? 'self' : null;
}
