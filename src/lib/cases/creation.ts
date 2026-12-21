// 案件建立（ADR-0023 決議 1、4、5，ADR-0030 決議 1、3、5）。
// 四種案件的主辦組織規則在這裡：租賃、委託管理、包租、轉租。案件種類的用詞見 case-kind.ts。
// 只有租賃案件有業務類型（自管、代管）。包租、轉租與委託管理案件的業務類型是 null。
// 純函式，沒有 I/O。事實由呼叫端查好傳入，這裡只判斷「能不能建」與「建出什麼」。
// 寫入案件、成員與案件事件由之後的 repository 負責，見同目錄 README.md。

import { caseModel } from '../case-model';
import { masterLeaseInForce } from '../master-lease-validity/rules';
import { HOST_ROLES_FOR_CASE_KIND, type EntrustmentCaseKind, type StatutoryCaseKind, type TenancyCaseKind } from './case-kind';
import {
  buildCaseEvent,
  taiwanDate,
  type BusinessType,
  type CaseEvent,
  type CaseMemberRelation,
  type LeaseCaseState,
  type ManagementCaseState,
} from './transitions';

/**
 * 主辦組織在這個租賃單位上的角色：屋主（自己的所有權節點）或業者（靠申請持有，或案件來自申請）。
 * 組織沒有種類（#855 丙段，ADR-0111 決議 5、ADR-0093 決議 11）：同一個組織得在自己的物件當屋主，在受託的物件當業者。
 * 角色由關係推導，見 `src/lib/case-store/property-entry.ts` 的 `hostRoleOn`。
 */
export const HOST_ROLES = ['owner', 'practice'] as const;
export type HostRole = (typeof HOST_ROLES)[number];

/** 業別、證書、任職共用的驗證三態（ADR-0017 決議 3）。 */
export type CredentialStatus = 'pending' | 'verified' | 'lapsed';

/** 案件種類對應的執業主體業別（ADR-0030 決議 1）。租賃案件只有代管要看業別，所以不在表內。 */
export const PRACTICE_CATEGORY_FOR_CASE_KIND = {
  management: 'management',
  master_lease: 'master_lease',
  sublease: 'master_lease',
  letting_mandate: 'brokerage',
} as const;

/** 各組織種類在「建立新租賃案件」時允許的業務類型（ADR-0023 決議 1）。包租與轉租案件沒有業務類型，不在這張表內。 */
export const NEW_LEASE_BUSINESS_TYPES: Record<HostRole, readonly BusinessType[]> = {
  owner: ['self_managed'],
  practice: ['managed'],
};

interface HostOrg {
  orgId: string;
  role: HostRole;
}

/** 執業主體組織的事實：對應業別的驗證狀態，以及是否至少有一位可簽章的專任管理人員。 */
export interface PracticeFacts {
  /** 業務類型對應業別的狀態。沒有登錄業別時是 null。 */
  entityStatus: CredentialStatus | null;
  hasSignablePractitioner: boolean;
}

/** 代管案件要連到的委託管理案件（ADR-0023 決議 4）。 */
export interface MandateCaseFacts {
  id: string;
  state: ManagementCaseState;
  /** 委託期間的最後一天（含）。未定時是 null。 */
  termEnd?: string | null;
  /** 委託標的清單是否涵蓋這個租賃單位。 */
  coversRentalUnit: boolean;
}

/** 轉租案件要連到的包租案件（ADR-0030 決議 5）。 */
export interface MasterLeaseCaseFacts {
  id: string;
  /** 包租案件的主辦組織。必須等於轉租案件的主辦組織，否則視為沒有。 */
  orgId: string;
  state: LeaseCaseState;
  /** 包租案件的租賃單位是否就是這個租賃單位。 */
  coversRentalUnit: boolean;
  /**
   * 包租案件的出租人（屋主）。轉租案件把它記成 `owner` 成員（MIL-211）。
   * 只有包租案件來自已接受的申請（`source_request_id` 不是空值）時才有值：沒有申請的舊包租案件，出租人是業者自己的人員，不是屋主。
   */
  ownerPartyId: string | null;
  /** 包租案件的租期起迄（YYYY-MM-DD）。轉租合約的 `masterLeaseStart`、`masterLeaseEnd` 由它帶入。還沒送簽時是 null。 */
  leaseStart: string | null;
  leaseEnd: string | null;
}

/** `new_lease` 能建的案件種類。委託管理案件走 `new_management`。 */
export type NewLeaseCaseKind = TenancyCaseKind;

/** 建約 wizard 第一步：建立租賃案件（ADR-0023 決議 1）。 */
export interface NewLeaseCaseInput {
  type: 'new_lease';
  caseId: string;
  rentalUnitId: string;
  hostOrg: HostOrg;
  /** 案件種類（ADR-0030）。不傳時是租賃案件。 */
  caseKind?: NewLeaseCaseKind;
  /** 租賃案件是 `self_managed` 或 `managed`。包租案件與轉租案件沒有業務類型，必須傳 null（ADR-0030 決議 3）。 */
  businessType: BusinessType | null;
  /** 租賃案件是出租人，代管案件是屋主，包租案件是屋主，轉租案件是包租業者（ADR-0023 決議 5，ADR-0030 決議 1）。 */
  lessorPartyId: string;
  /** 只用於轉租案件，取自包租案件的出租人（屋主）。找不到時是 null。 */
  ownerPartyId: string | null;
  /** 主辦組織勾選居間並選了經紀業者時才有。 */
  brokerPartyId: string | null;
  /** 主辦組織是執業主體組織時才需要。 */
  practice: PracticeFacts | null;
  /** 只有代管案件需要。 */
  mandateCase: MandateCaseFacts | null;
  /** 只有轉租案件需要。呼叫端只能用目前主辦組織看得到的案件查，見 case-store 的 findCoveringMasterLeaseCase。 */
  masterLeaseCase: MasterLeaseCaseFacts | null;
}

/** 建立委託管理案件（ADR-0016 決議 9、ADR-0023 決議 5）。 */
export interface NewManagementCaseInput {
  type: 'new_management';
  /** 委託管理或委託租賃。兩種委託案件的成立條件與成員相同，差別是業別與簽章人員。 */
  caseKind?: EntrustmentCaseKind;
  caseId: string;
  hostOrg: HostOrg;
  mandatorPartyId: string;
  mandataryPartyId: string;
  /** 委託期間的最後一天（含），YYYY-MM-DD。期限未定是 null。 */
  validUntil: string | null;
  /** 主辦組織是代管業者（ADR-0030 決議 1），對應業別必須已驗證。 */
  practice: PracticeFacts | null;
}

export type CaseCreationInput = NewLeaseCaseInput | NewManagementCaseInput;

interface NewCaseBase {
  id: string;
  orgId: string;
  stateVersion: 0;
  /** 後繼案件不建合約列（ADR-0024 決議 4），新案件的合約由之後的送簽流程掛上。 */
}

export interface NewLeaseCase extends NewCaseBase {
  kind: 'lease';
  state: 'draft' | 'active';
  caseKind: NewLeaseCaseKind;
  /** 只有租賃案件有。包租案件與轉租案件是 null。 */
  businessType: BusinessType | null;
  rentalUnitId: string;
  /** 代管案件連到的委託管理案件。 */
  linkedMandateCaseId: string | null;
  /** 轉租案件連到的包租案件（ADR-0030 決議 5）。 */
  linkedMasterLeaseCaseId: string | null;
  predecessorCaseId: string | null;
  handoverId: string | null;
}

export interface NewManagementCase extends NewCaseBase {
  kind: 'management';
  caseKind: EntrustmentCaseKind;
  state: 'draft';
  validUntil: string | null;
}

export type NewCase = NewLeaseCase | NewManagementCase;

export interface NewCaseMember {
  partyId: string;
  relation: CaseMemberRelation;
}

export type CreationBlockCode =
  | 'business_type_not_allowed'
  | 'host_org_not_allowed'
  | 'practice_entity_not_verified'
  | 'no_signable_manager'
  | 'no_signable_broker'
  | 'no_valid_mandate'
  | 'no_valid_master_lease'
  | 'invalid_party'
  | 'mandator_equals_mandatary'
  | 'invalid_valid_until';

export interface CreationBlockReason {
  code: CreationBlockCode;
  message: string;
}

export type CaseCreationResult =
  | { ok: true; case: NewCase; members: NewCaseMember[]; event: CaseEvent }
  | { ok: false; reasons: CreationBlockReason[] };

const MESSAGES: Record<CreationBlockCode, string> = {
  business_type_not_allowed:
    '這個組織不得建立這種業務類型的案件。屋主組織只得建自管，執業主體組織只得建代管。包租案件、轉租案件與委託管理案件沒有業務類型。',
  host_org_not_allowed: '這個組織不得建立這種案件。委託管理案件、包租案件與轉租案件只得由執業主體組織建立。',
  practice_entity_not_verified: '執業主體的對應業別不是已驗證，不得建立這種案件。',
  no_signable_manager: '沒有可簽章的專任管理人員，不得建立這種案件。',
  no_signable_broker: '沒有可簽章的不動產經紀人，不得建立這種案件。',
  no_valid_mandate: '代管案件必須連到有效的委託管理案件，且委託標的必須涵蓋這個租賃單位。',
  // 不區分「沒有包租案件」「包租案件不是這個組織的」「沒涵蓋這個租賃單位」「包租合約還沒簽完」，避免洩漏別的組織的案件
  no_valid_master_lease: '轉租案件必須連到有效的包租案件，且包租案件必須涵蓋這個租賃單位。',
  invalid_party: '案件成員的當事人 ID 不得是空白。',
  mandator_equals_mandatary: '委託人與受託人不得是同一個當事人。',
  invalid_valid_until: '委託期間的最後一天必須是有效的 YYYY-MM-DD 日期。',
};

/** 由輸入決定能不能建案件，以及建出的案件、成員與案件事件。被擋下時回傳全部原因。 */
export function decideCaseCreation(input: CaseCreationInput, now: Date): CaseCreationResult {
  switch (input.type) {
    case 'new_lease':
      return decideNewLease(input, now);
    case 'new_management':
      return decideNewManagement(input, now);
  }
}

function decideNewLease(input: NewLeaseCaseInput, now: Date): CaseCreationResult {
  const codes: CreationBlockCode[] = [];
  const { hostOrg, businessType } = input;
  const caseKind: NewLeaseCaseKind = input.caseKind ?? 'lease';

  if (caseKind === 'lease') {
    if (businessType === null || !NEW_LEASE_BUSINESS_TYPES[hostOrg.role].includes(businessType)) codes.push('business_type_not_allowed');
  } else {
    // 包租案件與轉租案件沒有業務類型（ADR-0030 決議 3）
    if (businessType !== null) codes.push('business_type_not_allowed');
    if (!HOST_ROLES_FOR_CASE_KIND[caseKind].includes(hostOrg.role)) codes.push('host_org_not_allowed');
  }

  // 代管、包租、轉租由執業主體組織主辦，才需要業別驗證與專任管理人員
  const needsPracticeChecks = hostOrg.role === 'practice' && (caseKind !== 'lease' || businessType === 'managed');
  if (needsPracticeChecks) codes.push(...practiceBlockCodes(input.practice, caseKind));

  const mandate = input.mandateCase;
  if (caseKind === 'lease' && businessType === 'managed' && !(mandate?.coversRentalUnit && caseModel.isCaseInForce({ caseKind: 'management', state: mandate.state, termEnd: mandate.termEnd ?? null }, now))) {
    codes.push('no_valid_mandate');
  }

  // 轉租案件必須連到同一個主辦組織的有效包租案件，而且它涵蓋這個租賃單位，租期的最後一天（term_end）還沒過（ADR-0030 決議 5）。
  // 到期用台北日期判定：小於或等於 term_end 仍有效，隔天起擋下。今天由呼叫端傳入的 now 算出，不讀系統時鐘。
  // 沒有 term_end（或格式不合）視為已到期，與送簽前檢查的規則相同（master-lease-validity 的 masterLeaseInForce）
  const masterLease = input.masterLeaseCase;
  const masterLeaseValid =
    masterLease !== null &&
    masterLease.orgId === hostOrg.orgId &&
    masterLease.coversRentalUnit &&
    masterLeaseInForce(masterLease, taiwanDate(now));
  if (caseKind === 'sublease' && !masterLeaseValid) codes.push('no_valid_master_lease');

  const partyIds = [input.lessorPartyId, input.brokerPartyId, caseKind === 'sublease' ? input.ownerPartyId : null];
  if (partyIds.some((id) => id !== null && isBlank(id))) codes.push('invalid_party');

  if (codes.length > 0) return blocked(codes);

  const linkedMandateCaseId = caseKind === 'lease' && businessType === 'managed' ? (mandate?.id ?? null) : null;
  const linkedMasterLeaseCaseId = caseKind === 'sublease' ? (masterLease?.id ?? null) : null;
  const members: NewCaseMember[] = [{ partyId: input.lessorPartyId, relation: 'lessor' }];
  if (caseKind === 'sublease' && input.ownerPartyId !== null) {
    members.push({ partyId: input.ownerPartyId, relation: 'owner' });
  }
  if (input.brokerPartyId !== null) members.push({ partyId: input.brokerPartyId, relation: 'broker' });

  return {
    ok: true,
    case: {
      kind: 'lease',
      id: input.caseId,
      orgId: hostOrg.orgId,
      state: 'draft',
      stateVersion: 0,
      caseKind,
      businessType,
      rentalUnitId: input.rentalUnitId,
      linkedMandateCaseId,
      linkedMasterLeaseCaseId,
      predecessorCaseId: null,
      handoverId: null,
    },
    members,
    event: buildCaseEvent('created', now, {
      kind: 'lease',
      caseKind,
      businessType,
      rentalUnitId: input.rentalUnitId,
      linkedMandateCaseId,
      linkedMasterLeaseCaseId,
    }),
  };
}

function decideNewManagement(input: NewManagementCaseInput, now: Date): CaseCreationResult {
  const codes: CreationBlockCode[] = [];
  // 委託管理案件由代管業者主辦（ADR-0030 決議 1）。屋主不上線時走代辦申請（ADR-0029 決議 7，2026-11-30 修訂），主辦組織仍是業者
  const caseKind = input.caseKind ?? 'management';
  if (!HOST_ROLES_FOR_CASE_KIND[caseKind].includes(input.hostOrg.role)) {
    codes.push('host_org_not_allowed');
  } else {
    codes.push(...practiceBlockCodes(input.practice, caseKind));
  }
  if (isBlank(input.mandatorPartyId) || isBlank(input.mandataryPartyId)) {
    codes.push('invalid_party');
  } else if (input.mandatorPartyId === input.mandataryPartyId) {
    codes.push('mandator_equals_mandatary');
  }
  if (input.validUntil !== null && !isValidDate(input.validUntil)) codes.push('invalid_valid_until');

  if (codes.length > 0) return blocked(codes);

  return {
    ok: true,
    case: {
      kind: 'management',
      caseKind,
      id: input.caseId,
      orgId: input.hostOrg.orgId,
      state: 'draft',
      stateVersion: 0,
      validUntil: input.validUntil,
    },
    members: [
      { partyId: input.mandatorPartyId, relation: 'mandator' },
      { partyId: input.mandataryPartyId, relation: 'mandatary' },
    ],
    event: buildCaseEvent('created', now, { kind: 'management', caseKind, validUntil: input.validUntil }),
  };
}

/** 執業主體組織主辦時的共同檢查：對應業別已驗證，且至少一位可簽章的專任管理人員。 */
function practiceBlockCodes(practice: PracticeFacts | null, caseKind: StatutoryCaseKind): CreationBlockCode[] {
  const codes: CreationBlockCode[] = [];
  if (practice?.entityStatus !== 'verified') codes.push('practice_entity_not_verified');
  if (!practice?.hasSignablePractitioner) codes.push(caseKind === 'letting_mandate' ? 'no_signable_broker' : 'no_signable_manager');
  return codes;
}

function blocked(codes: CreationBlockCode[]): CaseCreationResult {
  return { ok: false, reasons: codes.map((code) => ({ code, message: MESSAGES[code] })) };
}

function isBlank(value: string): boolean {
  return value.trim() === '';
}

/** 嚴格的 YYYY-MM-DD，且是日曆上存在的日期。 */
function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// --- 從物件建立案件的入口（MIL-209，ADR-0030 決議 1、5）---

/**
 * 從物件建立案件時能選的案件種類。委託管理案件不綁單一物件，不在這裡（見 MIL-212）。
 * 包租案件指屋主租給包租業者那一份，轉租案件指包租業者租給承租人那一份。
 */
export const PROPERTY_CASE_KINDS = ['lease', 'master_lease', 'sublease'] as const satisfies readonly NewLeaseCaseKind[];

export function isPropertyCaseKind(value: unknown): value is NewLeaseCaseKind {
  return typeof value === 'string' && (PROPERTY_CASE_KINDS as readonly string[]).includes(value);
}

/**
 * 執業主體組織的資格事實：各業別的驗證狀態，以及是否至少有一位可簽章的專任管理人員。
 * 租賃案件（代管）看代管業別，包租案件與轉租案件看包租業別，委託租賃案件看經紀業別（`PRACTICE_CATEGORY_FOR_CASE_KIND`）。
 */
export interface PracticeEligibility {
  licenses: { management: CredentialStatus | null; master_lease: CredentialStatus | null; brokerage?: CredentialStatus | null };
  hasSignableManager: boolean;
  /** 有沒有可簽章的不動產經紀人。委託租賃案件看它。 */
  hasSignableBroker?: boolean;
}

/** 某一種案件適用的 `PracticeFacts`。 */
export function practiceFactsFor(caseKind: StatutoryCaseKind, eligibility: PracticeEligibility): PracticeFacts {
  const category = caseKind === 'lease' ? 'management' : PRACTICE_CATEGORY_FOR_CASE_KIND[caseKind];
  return {
    entityStatus: eligibility.licenses[category] ?? null,
    hasSignablePractitioner: caseKind === 'letting_mandate' ? eligibility.hasSignableBroker === true : eligibility.hasSignableManager,
  };
}

/** 這個組織種類能不能主辦這種案件（ADR-0030 決議 1）。 */
export function canHostCaseKind(hostRole: HostRole, caseKind: NewLeaseCaseKind): boolean {
  return HOST_ROLES_FOR_CASE_KIND[caseKind].includes(hostRole);
}

/**
 * 新建案件的業務類型。屋主組織的租賃案件是自管，執業主體組織的租賃案件是代管。
 * 包租案件與轉租案件沒有業務類型，回 null（ADR-0030 決議 3）。
 * 這個組織種類不能主辦這種案件時也回 null，要區分時先問 `canHostCaseKind`。
 */
export function businessTypeForNewCase(hostRole: HostRole, caseKind: NewLeaseCaseKind): BusinessType | null {
  if (caseKind !== 'lease') return null;
  return hostRole === 'owner' ? 'self_managed' : 'managed';
}

/** `availableCaseKinds` 的輸入。事實由呼叫端查好，組織範圍的查詢只看呼叫者組織自己的案件。 */
export interface CaseEntryFacts {
  orgId: string;
  hostRole: HostRole;
  /** 呼叫者組織自己對這個物件有已驗證的所有權節點（MIL-205）。 */
  verified: boolean;
  /** 執業主體組織必須傳。屋主組織傳 null。 */
  practice: PracticeEligibility | null;
  /** 自家涵蓋這個物件的包租案件。 */
  masterLeaseCase: MasterLeaseCaseFacts | null;
  /** 自家涵蓋這個物件的委託管理案件。 */
  mandateCase: MandateCaseFacts | null;
}

/**
 * 這個物件能建哪些案件，依 `PROPERTY_CASE_KINDS` 的順序。
 * 用 `decideCaseCreation` 逐種試算，所以規則只有一份：這裡列出的種類，伺服端建立時一定放行。
 * 物件沒有通過核對時是空陣列。
 */
export function availableCaseKinds(facts: CaseEntryFacts): NewLeaseCaseKind[] {
  if (!facts.verified) return [];
  const now = new Date(0);
  return PROPERTY_CASE_KINDS.filter((caseKind) => {
    if (!canHostCaseKind(facts.hostRole, caseKind)) return false;
    const businessType = businessTypeForNewCase(facts.hostRole, caseKind);
    const practice = facts.hostRole === 'practice' && facts.practice ? practiceFactsFor(caseKind, facts.practice) : null;
    if (facts.hostRole === 'practice' && practice === null) return false;
    return decideCaseCreation(
      {
        type: 'new_lease',
        caseId: 'probe',
        rentalUnitId: 'probe',
        hostOrg: { orgId: facts.orgId, role: facts.hostRole },
        caseKind,
        businessType,
        lessorPartyId: 'probe',
        ownerPartyId: null,
        brokerPartyId: null,
        practice,
        mandateCase: facts.mandateCase,
        masterLeaseCase: facts.masterLeaseCase,
      },
      now,
    ).ok;
  });
}

/** 使用者自己能排除的原因（#1255）：補上可簽章人員、先建立委託管理案件、先有生效的包租案件。其他原因（組織種類、業務類型）不是。 */
const FIXABLE_BLOCK_CODES: ReadonlySet<CreationBlockCode> = new Set<CreationBlockCode>([
  'practice_entity_not_verified',
  'no_signable_manager',
  'no_signable_broker',
  'no_valid_mandate',
  'no_valid_master_lease',
]);

/** `caseKindBlocks` 的案件種類：資產建得出的五種。 */
export type BlockableCaseKind = NewLeaseCaseKind | EntrustmentCaseKind;

/**
 * 業者在這個物件上，各種案件「現在建不成、但使用者自己能排除」的第一個原因（#1255）。
 * 用 `decideCaseCreation` 與 `practiceBlockCodes` 試算，與伺服端建立時同一份規則；沒有被擋下的種類不在結果裡。
 * 只給執業主體組織、物件已通過核對時用，其他情況回空物件。畫面在送出前寫出原因與去處，不等伺服端回 409。
 * 與 `availableCaseKinds` 不同，這裡用真實的現在時間：委託與包租的期限看台北日期。
 */
export function caseKindBlocks(facts: CaseEntryFacts, now: Date): Partial<Record<BlockableCaseKind, CreationBlockReason>> {
  const out: Partial<Record<BlockableCaseKind, CreationBlockReason>> = {};
  if (!facts.verified || facts.hostRole !== 'practice' || facts.practice === null) return out;
  const firstFixable = (codes: readonly CreationBlockCode[]) => {
    const code = codes.find((c) => FIXABLE_BLOCK_CODES.has(c));
    return code ? { code, message: MESSAGES[code] } : null;
  };
  for (const caseKind of PROPERTY_CASE_KINDS) {
    const result = decideCaseCreation(
      {
        type: 'new_lease',
        caseId: 'probe',
        rentalUnitId: 'probe',
        hostOrg: { orgId: facts.orgId, role: facts.hostRole },
        caseKind,
        businessType: businessTypeForNewCase(facts.hostRole, caseKind),
        lessorPartyId: 'probe',
        ownerPartyId: null,
        brokerPartyId: null,
        practice: practiceFactsFor(caseKind, facts.practice),
        mandateCase: facts.mandateCase,
        masterLeaseCase: facts.masterLeaseCase,
      },
      now,
    );
    const reason = result.ok ? null : firstFixable(result.reasons.map((r) => r.code));
    if (reason) out[caseKind] = reason;
  }
  for (const caseKind of ['management', 'letting_mandate'] as const) {
    const reason = firstFixable(practiceBlockCodes(practiceFactsFor(caseKind, facts.practice), caseKind));
    if (reason) out[caseKind] = reason;
  }
  return out;
}
