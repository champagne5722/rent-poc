// 刊登資格（ADR-0106 決議 6）。刊登權讀案件，不讀組織種類（ADR-0111 決議 5）。

import type { LicenseKind } from '../labels';
import { isCaseInForce } from './progress';
import { definitionOf, type BusinessDefinitions } from './registry';
import type { CaseState } from './types';

export interface ListingCaseFacts {
  caseId: string;
  caseKind: string;
  state: CaseState;
  termEnd: string | null;
  hostOrgId: string;
  rentalUnitIds: readonly string[];
  /**
   * 不在這個單位上、但同一件包租之下另一邊的轉租案件（#1260）：whole_unit 是整戶的轉租（這個單位是分租單位），
   * sublet_unit 是分租單位的轉租（這個單位是整戶）。它送簽或生效時這個單位不得刊登。
   */
  relatedUnit?: 'whole_unit' | 'sublet_unit';
}

export interface ListingFacts {
  /** 想刊登的組織。 */
  orgId: string;
  rentalUnitId: string;
  /** 物件已成立，而且所有權通過核對。 */
  propertyVerified: boolean;
  archived: boolean;
  /** 物件屬於這個組織。 */
  ownedByOrg: boolean;
  /** 這個組織通過核對的業別。 */
  verifiedLicenses: readonly LicenseKind[];
  /** 這個租賃單位上的案件，含別的組織主辦的。由定義者函式讀，不回給呼叫的組織。 */
  cases: readonly ListingCaseFacts[];
}

export type ListingEligibility =
  | { eligible: true; /** 'owner' 或給刊登權的案件種類。 */ basis: string; caseId: string | null; requiresDesignatedBroker: boolean }
  | { eligible: false; reason: 'property_not_verified' | 'archived' | 'no_listing_right' }
  /** blockedBy：不是這個單位自己出租，而是同一件包租之下另一邊的轉租送簽或生效（#1260）。 */
  | { eligible: false; reason: 'unit_leased'; blockedBy?: 'whole_unit' | 'sublet_unit' };

export function deriveListingEligibility(definitions: BusinessDefinitions, facts: ListingFacts, now: Date): ListingEligibility {
  if (!facts.propertyVerified) return { eligible: false, reason: 'property_not_verified' };
  if (facts.archived) return { eligible: false, reason: 'archived' };

  const onUnit = facts.cases.filter((c) => c.rentalUnitIds.includes(facts.rentalUnitId)).map((c) => ({ ...c, def: definitionOf(definitions, c.caseKind) }));
  const source = onUnit.find(
    (c) =>
      c.hostOrgId === facts.orgId &&
      c.def.listingRight !== null &&
      facts.verifiedLicenses.includes(c.def.listingRight.license) &&
      isCaseInForce(c.def, c, now),
  );
  if (!source && !facts.ownedByOrg) return { eligible: false, reason: 'no_listing_right' };

  // 送簽或生效就不得刊登（ADR-0101 決議 7）。給刊登權的案件本身（包租）不算租出去。沒有迄日時當成還在租，避免誤刊
  const leasesNow = (c: (typeof onUnit)[number]) => c.def.leasesUnit && (c.state === 'signing' || (c.state === 'active' && (c.termEnd === null || isCaseInForce(c.def, c, now))));
  const leased = onUnit.some((c) => c !== source && leasesNow(c));
  if (leased) return { eligible: false, reason: 'unit_leased' };

  // 整戶與分租單位：同一件包租之下另一邊的轉租送簽或生效，這邊也不得刊登（#1260）
  const related = facts.cases
    .filter((c) => c.relatedUnit !== undefined)
    .map((c) => ({ ...c, def: definitionOf(definitions, c.caseKind) }))
    .find(leasesNow);
  if (related?.relatedUnit) return { eligible: false, reason: 'unit_leased', blockedBy: related.relatedUnit };

  return {
    eligible: true,
    basis: source?.caseKind ?? 'owner',
    caseId: source?.caseId ?? null,
    requiresDesignatedBroker: source?.def.listingRight?.requiresDesignatedBroker ?? false,
  };
}
