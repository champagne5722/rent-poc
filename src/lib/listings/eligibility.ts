// 能不能刊登（#855，ADR-0106 決議 6、10）。規則在 src/lib/case-model 的 deriveListingEligibility，這裡只讀事實。
// 刊登權讀案件，不讀組織種類（ADR-0111 決議 5）：屋主刊登自己的物件，包租業者憑生效的包租案件，經紀業者憑生效的委託租賃案件。
import { brokerCandidates } from '../brokering';
import { caseModel, type CaseState, type ListingEligibility } from '../case-model';
import { canCreateCase } from '../ownership/gate';
import { getOwnershipGate } from '../ownership/repository';
import type { OrgTx } from '../pg/with-tx';
import { getMyRegistration } from '../practice-entities/applicant';
import type { Property } from '../types';
import { NO_LISTING_RIGHT_MESSAGE } from './display';

/** 別的組織主辦的案件，資料庫只回「有一件這種狀態的案件」，不回是誰。 */
const OTHER_ORG = 'other';
const SELF = 'self';

export async function loadListingEligibility(tx: OrgTx, property: Property, now: Date = new Date()): Promise<ListingEligibility> {
  // via（#1260）：空值與 master_lease_cover 是這個單位的案件（後者是涵蓋事後分出的單位的包租案件）；
  // whole_unit、sublet_unit 是同一件包租之下另一邊的轉租案件
  const { rows } = await tx.query<{ case_id: string | null; case_kind: string; state: CaseState; term_end: string | null; own: boolean; via: string | null }>(
    `SELECT case_id, case_kind, state, to_char(term_end, 'YYYY-MM-DD') AS term_end, own, via FROM registry.unit_case_facts($1)`,
    [property.rental_unit_id],
  );
  const registration = await getMyRegistration(tx);
  return caseModel.deriveListingEligibility(
    {
      orgId: SELF,
      rentalUnitId: property.rental_unit_id,
      propertyVerified: canCreateCase(await getOwnershipGate(tx, property.rental_unit_id)),
      archived: property.archived_at !== null,
      ownedByOrg: property.source === null,
      verifiedLicenses: (registration?.licenses ?? []).filter((l) => l.state === 'verified').map((l) => l.kind),
      cases: rows.map((r, index) => {
        const relatedUnit = r.via === 'whole_unit' || r.via === 'sublet_unit' ? r.via : undefined;
        return {
          caseId: r.case_id ?? `${OTHER_ORG}-${index}`,
          caseKind: r.case_kind,
          state: r.state,
          termEnd: r.term_end,
          hostOrgId: r.own ? SELF : OTHER_ORG,
          rentalUnitIds: relatedUnit ? [] : [property.rental_unit_id],
          ...(relatedUnit ? { relatedUnit } : {}),
        };
      }),
    },
    now,
  );
}

/** 刊登者標示（條例第 13 條第 4 項、經紀業條例第 21 條第 2 項：業者的廣告要註明業者名稱）。屋主自己刊登回 null。 */
export async function listerNameFor(tx: OrgTx, eligibility: Extract<ListingEligibility, { eligible: true }>): Promise<string | null> {
  if (eligibility.caseId === null) return null;
  const registration = await getMyRegistration(tx);
  if (!registration) throw new Error('憑案件刊登，但組織沒有登錄執業主體');
  return registration.name;
}

/** 物件頁的刊登區要的資料。 */
export interface ListingAccess {
  /** 沒有刊登權的原因。有刊登權時是 null，其他不能發布的原因按下去才由 API 回。 */
  blockedReason: string | null;
  /** 發布時要指定的經紀人候選（經紀業條例第 22 條第 1 項第 4 款）。不必指定時是 null。 */
  brokers: { employmentId: string; name: string }[] | null;
}

export async function loadListingAccess(tx: OrgTx, property: Property, now: Date = new Date()): Promise<ListingAccess> {
  const eligibility = await loadListingEligibility(tx, property, now);
  if (!eligibility.eligible) return { blockedReason: eligibility.reason === 'no_listing_right' ? NO_LISTING_RIGHT_MESSAGE : null, brokers: null };
  return { blockedReason: null, brokers: eligibility.requiresDesignatedBroker ? await brokerCandidates(tx, now) : null };
}
