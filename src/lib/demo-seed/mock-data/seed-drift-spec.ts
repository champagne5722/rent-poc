import { BUSINESS_DEFINITIONS, caseModel, type OwnerCaseFacts, type OwnerSubleaseFacts } from '../../case-model';
import { ENDED_CASE_STATES } from '../../asset-list/actions';
import { deriveFlowStatus, lesseeFactsOf, type FlowStatus } from '../../asset-list/flow';
import { statusPresentation } from '../../status-presentation';
import { addressOfProperty } from './addresses';
import { factsOf, SPEC_NOW } from './case-facts';
import { CASES, type CaseRec } from './cases';
import type { AccountEmail, OrgCode, UnitCode } from './codes';
import { LISTINGS } from './listings';
import { ACCOUNTS, ORGANIZATIONS } from './organizations';
import { PROPERTIES, type PropertyRec } from './properties';
import type { SpecProperty } from './seed-drift';
import { caseListFor, movablesFor, propertiesFor, propertyHealth, propertyOfUnit } from './views';

// 種子差異檢查（seed-drift.test.ts）的規格那一邊（#1242）：示範資料規格 4.3 與 4.4 規定每個帳號看得到的物件、
// 健康度與各租賃單位的案件。直接由規格資料推導，不經過任何畫面用的列。純函式，不連資料庫。

/** 示範資料規格 4.4 的八個帳號。 */
export const SPEC_ASSET_ACCOUNTS = [
  { email: 'lin@example.com' },
  { email: 'chen.ming@example.com' },
  { email: 'haoju.admin@example.com' },
  { email: 'chang@example.com' },
  { email: 'huang@example.com' },
  { email: 'e.partner1@example.com' },
  { email: 'd.admin@example.com' },
  { email: 'c.admin@example.com' },
] as const satisfies readonly { email: AccountEmail }[];

const CASE_LIST: readonly CaseRec[] = CASES;
const PROPERTY_LIST: readonly PropertyRec[] = PROPERTIES;
const ACCOUNT_LIST: readonly { email: AccountEmail; memberships: readonly { org: OrgCode }[] }[] = ACCOUNTS;

const orgOfAccount = (email: AccountEmail): OrgCode | null => ACCOUNT_LIST.find((a) => a.email === email)?.memberships[0]?.org ?? null;

function ownerFacts(c: CaseRec): OwnerCaseFacts {
  return { ...factsOf(c), caseId: c.code, rentalUnitIds: c.units, hostOrgName: orgNameOf(c.host), termStart: c.termStart ?? null, termEnd: c.termEnd ?? null };
}

const orgNameOf = (code: OrgCode) => ORGANIZATIONS.find((o) => o.code === code)!.name;

function subleaseFacts(c: CaseRec, unit: UnitCode): OwnerSubleaseFacts {
  return {
    caseId: c.code,
    rentalUnitId: unit,
    operatorName: orgNameOf(c.host),
    state: c.state,
    termStart: c.termStart ?? '',
    termEnd: c.termEnd ?? '',
    notifiedOn: c.kind === 'sublease' ? (c.lessorNotice?.notifiedOn ?? null) : null,
    sublesseeName: null,
  };
}

/**
 * 一個租賃單位的流動狀況：用這個單位上的全部案件與公開中的刊登推導。
 * 流動狀況是資產本身的事實，所以業者看到的也是全部案件推導的結果。
 * 例外是待轉租（#1323）：viewerOrg 是承租這個單位的包租業者時，包租生效而還沒轉租、也還沒招租的單位是待轉租；
 * 轉租在草擬或簽署中時是招租中。屋主與其他業者（viewerOrg 不是包租案件的主辦組織，或沒給）看到的不變。
 */
export function specUnitFlow(unit: UnitCode, viewerOrg: OrgCode | null = null): FlowStatus {
  const onUnit = CASE_LIST.filter((c) => c.units.includes(unit));
  const view = caseModel.deriveOwnerUnitView(
    {
      rentalUnitId: unit,
      cases: onUnit.filter((c) => c.kind !== 'sublease').map(ownerFacts),
      subleases: onUnit.filter((c) => c.kind === 'sublease').map((c) => subleaseFacts(c, unit)),
    },
    SPEC_NOW,
  );
  const hasListing = LISTINGS.some((l) => l.unit === unit && l.status === 'public');
  const lessee = lesseeFactsOf(onUnit.map((c) => ({ kind: c.kind, state: c.state, termEnd: c.termEnd ?? null, hostOrgId: c.host })), viewerOrg, SPEC_NOW);
  return deriveFlowStatus(view, hasListing, null, lessee);
}

/**
 * 一個帳號依規格看得到的成立的物件：健康度、各租賃單位與單位上的進行中案件。
 * 屋主看到全部租賃單位；業者只看到自己主辦案件所在的租賃單位。
 */
export function specEstablishedProperties(email: AccountEmail): SpecProperty[] {
  const org = orgOfAccount(email);
  if (!org) return [];
  const ownerSide = ORGANIZATIONS.find((o) => o.code === org)!.side === 'owner';
  const visible = new Set<string>(caseListFor(org, { includeEnded: true }));
  const open = CASE_LIST.filter((c) => visible.has(c.code) && !ENDED_CASE_STATES.has(c.state));
  return propertiesFor(org)
    .established.map((code) => PROPERTY_LIST.find((p) => p.code === code)!)
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((p) => {
      const onProperty = open.filter((c) => c.units.some((u) => propertyOfUnit(u) === p.code));
      const units = p.units.filter((u) => ownerSide || onProperty.some((c) => c.units.includes(u.code)));
      return {
        id: p.code,
        title: addressOfProperty(p.code),
        health: propertyHealth(p.code).level,
        units: units.map((u) => ({
          label: u.label,
          cases: onProperty
            .filter((c) => c.units.includes(u.code))
            .map((c) => ({ caseName: BUSINESS_DEFINITIONS[c.kind].caseName, stateLabel: statusPresentation('case', c.state).label })),
        })),
      };
    });
}

/** 一個帳號依規格看得到的資產，給「資料庫的資產列表和規格 4.4 一致」的測試比對。 */
export interface SpecAssets {
  /** 成立的物件與審核中的登錄申請，依物件代號排序。 */
  properties: { id: string; title: string; established: boolean; holdingForm: string; unitLabels: string[] }[];
  /** 動產與服務的筆數，含不再使用的。 */
  movableCount: number;
}

export function specAssetsOf(email: AccountEmail): SpecAssets {
  const org = orgOfAccount(email);
  if (!org) return { properties: [], movableCount: 0 };
  const { established, underReview } = propertiesFor(org);
  const ownerSide = ORGANIZATIONS.find((o) => o.code === org)!.side === 'owner';
  const properties = [...established, ...underReview]
    .map((code) => PROPERTY_LIST.find((p) => p.code === code)!)
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((p) => ({
      id: p.code,
      title: addressOfProperty(p.code),
      established: p.status === 'established',
      holdingForm: p.holding?.form ?? 'none',
      // 屋主看到全部租賃單位；業者只看到自己主辦案件所在的單位，所以不比對業者的單位
      unitLabels: p.status === 'established' && ownerSide ? p.units.map((u) => u.label) : [],
    }));
  return { properties, movableCount: movablesFor(org, { includeRetired: true }).length };
}
