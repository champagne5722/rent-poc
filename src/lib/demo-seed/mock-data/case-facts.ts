import { BUSINESS_DEFINITIONS, caseModel, type CaseFacts, type DocumentFacts, type DocumentSubjectFacts } from '../../case-model';
import type { CaseCode, UnitCode } from './codes';
import { CASES, type CaseRec } from './cases';
import { CONTRACTS } from './contracts';
import { SPEC_BASE_DATE } from './dates';
import { PROPERTIES, type PropertyRec } from './properties';
import { propertyOfUnit } from './views';

// 示範資料的案件換成 case-model 的輸入（CaseFacts）。資料庫接上後，由讀資料庫的程式產生同一種輸入。
// 案件列表（#872）與資料檔對照測試（case-model.test.ts）共用這一份，推導規則只在 case-model。

/** 規格基準日的台北中午。示範資料的狀態以這一天為準。 */
export const SPEC_NOW = new Date(`${SPEC_BASE_DATE}T04:00:00Z`);

const cases: readonly CaseRec[] = CASES;
const properties: readonly PropertyRec[] = PROPERTIES;
const caseOf = (code: CaseCode) => cases.find((c) => c.code === code)!;
const propertyOf = (unit: UnitCode) => properties.find((p) => p.code === propertyOfUnit(unit))!;

export function conditionsOf(c: CaseRec) {
  const holders = new Set(c.units.flatMap((u) => propertyOf(u).holding?.holders.map((h) => h.party) ?? []));
  return {
    businessType: c.kind === 'lease' ? c.operatingMode : null,
    brokered: c.kind === 'lease' && c.brokerage !== undefined,
    coOwned: c.kind !== 'sublease' && holders.size > 1,
  };
}

export function targetsOf(c: CaseRec) {
  return c.units.map((u) => ({ assetType: 'property' as const, propertyId: propertyOfUnit(u), rentalUnitId: u }));
}

function inForce(c: CaseRec) {
  return caseModel.isCaseInForce({ caseKind: c.kind, state: c.state, termEnd: c.termEnd ?? null }, SPEC_NOW);
}

/** 資料檔裡有證據的文件才算存在：共有人同意看 consents，說明書看 propertyDisclosure，合約看案件狀態與合約詳情。 */
function documentsOf(c: CaseRec): DocumentFacts[] {
  const out: DocumentFacts[] = [];
  const rec = CONTRACTS.find((k) => k.case === c.code);
  const subject = (state: DocumentSubjectFacts['state'], deliveredOn: string | null = null): DocumentSubjectFacts => ({ state, contentReady: true, deliveredOn });
  const beyondSigning = ['active', 'move_out', 'settling', 'closed', 'terminated', 'expired'].includes(c.state);
  for (const requirement of BUSINESS_DEFINITIONS[c.kind].documents) {
    const key = requirement.key;
    const completionMethod = 'online' as const;
    let s: DocumentSubjectFacts | null = null;
    if (requirement.documentType === 'co_owner_consent') {
      if (c.consents) s = subject(c.consents.every((x) => x.status === 'signed') ? 'completed' : 'draft');
    } else if (requirement.documentType === 'property_disclosure') {
      if (c.kind === 'lease' && c.propertyDisclosure) s = subject('completed');
    } else if (requirement.documentType === 'lessor_notice') {
      if (c.kind === 'sublease' && c.lessorNotice?.notifiedOn) s = subject('completed');
    } else if (requirement.documentType === 'sublease_consent') {
      const item = rec?.checklist.find((i) => i.requirementKey === key);
      if (item?.status === 'done') s = subject('completed');
      else if (beyondSigning) s = subject('completed');
    } else if (c.step >= 3 && c.state !== 'aborted') {
      if (c.state === 'signing') s = subject('signing', c.delivery?.deliveredOn ?? null);
      else if (beyondSigning) s = subject('completed', c.delivery?.deliveredOn ?? null);
      else s = subject('draft', c.delivery?.deliveredOn ?? null);
    }
    out.push({ requirementKey: key, completionMethod, subject: s });
  }
  return out.filter((d) => d.subject !== null || d.requirementKey.endsWith('.contract'));
}

export function factsOf(c: CaseRec): CaseFacts {
  const conditions = conditionsOf(c);
  const need = caseModel.requirementsOf(c.kind, conditions);
  const action = c.awaiting?.kind === 'host' ? c.awaiting.action : undefined;
  const partySeats = need.seats.filter((s) => s.step === 'parties').map((s) => s.relation);
  // 資料寫「確認當事人」「補次承租人資料」時，對應的席位還沒填好。
  const unfilled = action === 'confirm_parties' ? partySeats.slice(0, 1) : action === 'complete_party_info' ? ['lessee'] : [];
  const lesseeKnown = c.kind === 'lease' ? c.lessee !== null : c.kind === 'sublease' ? c.sublessee !== null : true;
  return {
    caseKind: c.kind,
    state: c.state,
    conditions,
    targetCount: c.units.length,
    filledSeats: partySeats.filter((r) => !unfilled.includes(r) && (r !== 'lessee' || lesseeKnown)),
    authorityConfirmed: !(c.awaiting?.kind === 'org' && c.awaiting.action === 'provide_authorization'),
    prerequisites: c.links.map((l) => {
      const pre = caseOf(l.prerequisite);
      return { link: l.kind, effective: inForce(pre) && c.units.every((u) => pre.units.includes(u)) };
    }),
    documents: documentsOf(c),
  };
}
