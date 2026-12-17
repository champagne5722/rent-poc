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
  | { eligible: false; reason: 'property_not_verified' | 'archived' | 'unit_leased' | 'no_listing_right' };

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
  const leased = onUnit.some((c) => c !== source && c.def.leasesUnit && (c.state === 'signing' || (c.state === 'active' && (c.termEnd === null || isCaseInForce(c.def, c, now)))));
  if (leased) return { eligible: false, reason: 'unit_leased' };

  return {
    eligible: true,
    basis: source?.caseKind ?? 'owner',
    caseId: source?.caseId ?? null,
    requiresDesignatedBroker: source?.def.listingRight?.requiresDesignatedBroker ?? false,
  };
}
