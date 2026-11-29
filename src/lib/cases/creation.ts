// 案件建立（ADR-0023 決議 1、4、5，ADR-0024 決議 2 到 4，ADR-0030 決議 1、3、5）。
// 四種案件的主辦組織規則在這裡：租賃、委託管理、包租、轉租。案件種類的用詞見 case-kind.ts。
// 只有租賃案件有業務類型（自管、代管）。包租、轉租與委託管理案件的業務類型是 null。
// 純函式，沒有 I/O。事實由呼叫端查好傳入，這裡只判斷「能不能建」與「建出什麼」。
// 寫入案件、成員與案件事件由之後的 repository 負責，見同目錄 README.md。

import { taipeiToday } from '../jobs/dates';
import { masterLeaseExpired } from '../master-lease-validity/rules';
import { HOST_ORG_KINDS_FOR_CASE_KIND, type StatutoryCaseKind } from './case-kind';
import {
  buildCaseEvent,
  type BusinessType,
  type CaseEvent,
  type CaseMemberRelation,
  type LeaseCaseState,
  type ManagementCaseState,
} from './transitions';

/** 組織種類（ADR-0022 的 orgKind 去掉平台營運者）：屋主組織、執業主體組織。 */
export const ORG_KINDS = ['owner', 'practice'] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

/** 業別、證書、任職共用的驗證三態（ADR-0017 決議 3）。 */
export type CredentialStatus = 'pending' | 'verified' | 'lapsed';

/** 案件種類對應的執業主體業別（ADR-0030 決議 1）。租賃案件只有代管要看業別，所以不在表內。 */
export const PRACTICE_CATEGORY_FOR_CASE_KIND = {
  management: 'management',
  master_lease: 'master_lease',
  sublease: 'master_lease',
} as const;

/** 各組織種類在「建立新租賃案件」時允許的業務類型（ADR-0023 決議 1）。包租與轉租案件沒有業務類型，不在這張表內。 */
export const NEW_LEASE_BUSINESS_TYPES: Record<OrgKind, readonly BusinessType[]> = {
  owner: ['self_managed'],
  practice: ['managed'],
};

/** 接收方在「建立後繼案件」時允許的業務類型。移交只適用代管，結果是改派新受託人或交回屋主（ADR-0024 決議 1、2）。 */
export const SUCCESSOR_BUSINESS_TYPES: Record<OrgKind, readonly BusinessType[]> = {
  owner: ['self_managed'],
  practice: ['managed'],
};

interface HostOrg {
  orgId: string;
  kind: OrgKind;
}

/** 執業主體組織的事實：對應業別的驗證狀態，以及是否至少有一位可簽章的專任管理人員。 */
export interface PracticeFacts {
  /** 業務類型對應業別的狀態。沒有登錄業別時是 null。 */
  entityStatus: CredentialStatus | null;
  hasSignableManager: boolean;
}

/** 代管案件要連到的委託管理案件（ADR-0023 決議 4）。 */
export interface MandateCaseFacts {
  id: string;
  state: ManagementCaseState;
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
   * 包租案件目前的合約已經全員簽完（`org.contracts.status = 'completed'`）（MIL-211）。
   * 案件狀態在業者自己的表，業者的程式能自己改，所以轉租案件的建立除了看案件是 active，還要看包租合約已完成。
   * 完成的包租合約是出租人同意轉租的書面（條例第 9 條、第 29 條）。
   */
  contractCompleted: boolean;
  /**
   * 包租案件的出租人（屋主）。轉租案件把它記成 `owner` 成員（MIL-211）。
   * 只有包租案件來自已接受的申請（`source_request_id` 不是空值）時才有值：沒有申請的舊包租案件，出租人是業者自己的人員，不是屋主。
   */
  ownerPartyId: string | null;
  /** 包租合約的租期起迄（YYYY-MM-DD）。轉租合約的 `masterLeaseStart`、`masterLeaseEnd` 由它帶入。合約沒有填時是 null。 */
  leaseStart: string | null;
  leaseEnd: string | null;
}

/** `new_lease` 能建的案件種類。委託管理案件走 `new_management`。 */
export type NewLeaseCaseKind = Exclude<StatutoryCaseKind, 'management'>;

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
  caseId: string;
  hostOrg: HostOrg;
  mandatorPartyId: string;
  mandataryPartyId: string;
  /** 委託期間的最後一天（含），YYYY-MM-DD。期限未定是 null。 */
  validUntil: string | null;
  /** 主辦組織是代管業者（ADR-0030 決議 1），對應業別必須已驗證。 */
  practice: PracticeFacts | null;
}

/** 可以有後繼案件的案件種類。移交只適用租賃案件（ADR-0024 決議 1）。 */
const SUCCESSOR_CASE_KINDS: readonly NewLeaseCaseKind[] = ['lease'];

function isSuccessorCaseKind(kind: StatutoryCaseKind): kind is NewLeaseCaseKind {
  return (SUCCESSOR_CASE_KINDS as readonly string[]).includes(kind);
}

/** 移交生效時，接收方組織建立後繼案件（ADR-0024 決議 2 到 4）。 */
export interface SuccessorCaseInput {
  type: 'successor_lease';
  caseId: string;
  /** 與舊案件相同（ADR-0013 決議 9）。 */
  rentalUnitId: string;
  predecessorCaseId: string;
  /**
   * 原案件的案件種類。後繼案件沿用它（ADR-0030 決議 2，MIL-198）。
   * 移交只適用租賃代管案件（ADR-0024 決議 1），所以只接受租賃案件。其他種類被擋下。
   */
  predecessorCaseKind: StatutoryCaseKind;
  handoverId: string;
  receiverOrg: HostOrg;
  businessType: BusinessType;
  /** 接收方案件的出租人：代管是屋主，改自管時是屋主本人。 */
  lessorPartyId: string;
  /** 舊案件的承租人與共同承租人，承接原合約，所以一併帶過來。 */
  lesseePartyIds: readonly string[];
  coLesseePartyIds: readonly string[];
}

export type CaseCreationInput = NewLeaseCaseInput | NewManagementCaseInput | SuccessorCaseInput;

interface NewCaseBase {
  id: string;
  orgId: string;
  stateVersion: 0;
  /** 後繼案件不建合約列（ADR-0024 決議 4），新案件的合約由之後的送簽流程掛上。 */
  currentContractId: null;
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
  caseKind: 'management';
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
  | 'case_kind_not_allowed'
  | 'host_org_not_allowed'
  | 'practice_entity_not_verified'
  | 'no_signable_manager'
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
  case_kind_not_allowed: '移交只適用租賃案件。後繼案件沿用原案件的案件種類，其他種類的案件不得建立後繼案件。',
  business_type_not_allowed:
    '這個組織不得建立這種業務類型的案件。屋主組織只得建自管，執業主體組織只得建代管。包租案件、轉租案件與委託管理案件沒有業務類型。',
  host_org_not_allowed: '這個組織不得建立這種案件。委託管理案件、包租案件與轉租案件只得由執業主體組織建立。',
  practice_entity_not_verified: '執業主體的對應業別不是已驗證，不得建立這種案件。',
  no_signable_manager: '沒有可簽章的專任管理人員，不得建立這種案件。',
  no_valid_mandate: '代管案件必須連到有效的委託管理案件，且委託標的必須涵蓋這個租賃單位。',
  // 不區分「沒有包租案件」「包租案件不是這個組織的」「沒涵蓋這個租賃單位」「包租合約還沒簽完」，避免洩漏別的組織的案件
  no_valid_master_lease: '轉租案件必須連到有效的包租案件，包租合約必須已經簽完，且包租案件必須涵蓋這個租賃單位。',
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
    case 'successor_lease':
      return decideSuccessor(input, now);
  }
}

function decideNewLease(input: NewLeaseCaseInput, now: Date): CaseCreationResult {
  const codes: CreationBlockCode[] = [];
  const { hostOrg, businessType } = input;
  const caseKind: NewLeaseCaseKind = input.caseKind ?? 'lease';

  if (caseKind === 'lease') {
    if (businessType === null || !NEW_LEASE_BUSINESS_TYPES[hostOrg.kind].includes(businessType)) codes.push('business_type_not_allowed');
  } else {
    // 包租案件與轉租案件沒有業務類型（ADR-0030 決議 3）
    if (businessType !== null) codes.push('business_type_not_allowed');
    if (!HOST_ORG_KINDS_FOR_CASE_KIND[caseKind].includes(hostOrg.kind)) codes.push('host_org_not_allowed');
  }

  // 代管、包租、轉租由執業主體組織主辦，才需要業別驗證與專任管理人員
  const needsPracticeChecks = hostOrg.kind === 'practice' && (caseKind !== 'lease' || businessType === 'managed');
  if (needsPracticeChecks) codes.push(...practiceBlockCodes(input.practice));

  const mandate = input.mandateCase;
  if (caseKind === 'lease' && businessType === 'managed' && !(mandate?.state === 'active' && mandate.coversRentalUnit)) {
    codes.push('no_valid_mandate');
  }

  // 轉租案件必須連到同一個主辦組織的有效包租案件，而且它涵蓋這個租賃單位，租期的最後一天（lease_end）還沒過（ADR-0030 決議 5）。
  // 到期用台北日期判定：小於或等於 lease_end 仍有效，隔天起擋下。今天由呼叫端傳入的 now 算出，不讀系統時鐘。
  // 沒有 lease_end（或格式不合）視為已到期，與送簽前檢查的規則相同（master-lease-validity 的 masterLeaseExpired）
  const masterLease = input.masterLeaseCase;
  const masterLeaseValid =
    masterLease !== null &&
    masterLease.orgId === hostOrg.orgId &&
    masterLease.state === 'active' &&
    masterLease.contractCompleted &&
    masterLease.coversRentalUnit &&
    !masterLeaseExpired(masterLease.leaseEnd, taipeiToday(now));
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
      currentContractId: null,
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
  if (!HOST_ORG_KINDS_FOR_CASE_KIND.management.includes(input.hostOrg.kind)) {
    codes.push('host_org_not_allowed');
  } else {
    codes.push(...practiceBlockCodes(input.practice));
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
      caseKind: 'management',
      id: input.caseId,
      orgId: input.hostOrg.orgId,
      state: 'draft',
      stateVersion: 0,
      currentContractId: null,
      validUntil: input.validUntil,
    },
    members: [
      { partyId: input.mandatorPartyId, relation: 'mandator' },
      { partyId: input.mandataryPartyId, relation: 'mandatary' },
    ],
    event: buildCaseEvent('created', now, { kind: 'management', caseKind: 'management', validUntil: input.validUntil }),
  };
}

/** 執業主體組織主辦時的共同檢查：對應業別已驗證，且至少一位可簽章的專任管理人員。 */
function practiceBlockCodes(practice: PracticeFacts | null): CreationBlockCode[] {
  const codes: CreationBlockCode[] = [];
  if (practice?.entityStatus !== 'verified') codes.push('practice_entity_not_verified');
  if (!practice?.hasSignableManager) codes.push('no_signable_manager');
  return codes;
}

function decideSuccessor(input: SuccessorCaseInput, now: Date): CaseCreationResult {
  const codes: CreationBlockCode[] = [];
  const { receiverOrg, businessType } = input;

  // 委託是否有效、接收方是否已驗證，由移交的擋下條件負責（ADR-0024 決議 12），這裡不重查
  if (!isSuccessorCaseKind(input.predecessorCaseKind)) codes.push('case_kind_not_allowed');
  if (!SUCCESSOR_BUSINESS_TYPES[receiverOrg.kind].includes(businessType)) codes.push('business_type_not_allowed');
  if ([input.lessorPartyId, ...input.lesseePartyIds, ...input.coLesseePartyIds].some(isBlank)) {
    codes.push('invalid_party');
  }

  if (codes.length > 0 || !isSuccessorCaseKind(input.predecessorCaseKind)) return blocked(codes);

  const members: NewCaseMember[] = [{ partyId: input.lessorPartyId, relation: 'lessor' }];
  const lessees = new Set(input.lesseePartyIds);
  for (const partyId of lessees) members.push({ partyId, relation: 'lessee' });
  // 同一人同時在兩份清單時，只留承租人身分
  for (const partyId of new Set(input.coLesseePartyIds)) {
    if (!lessees.has(partyId)) members.push({ partyId, relation: 'co_lessee' });
  }

  return {
    ok: true,
    case: {
      kind: 'lease',
      id: input.caseId,
      orgId: receiverOrg.orgId,
      // 後繼案件直接生 active（ADR-0024 決議 4），因為承接的是已生效的租約
      state: 'active',
      stateVersion: 0,
      currentContractId: null,
      caseKind: input.predecessorCaseKind,
      businessType,
      rentalUnitId: input.rentalUnitId,
      linkedMandateCaseId: null,
      linkedMasterLeaseCaseId: null,
      predecessorCaseId: input.predecessorCaseId,
      handoverId: input.handoverId,
    },
    members,
    event: buildCaseEvent('succeeded', now, {
      kind: 'lease',
      caseKind: input.predecessorCaseKind,
      businessType,
      rentalUnitId: input.rentalUnitId,
      predecessorCaseId: input.predecessorCaseId,
      handoverId: input.handoverId,
    }),
  };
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
 * 租賃案件（代管）看代管業別，包租案件與轉租案件看包租業別（`PRACTICE_CATEGORY_FOR_CASE_KIND`）。
 */
export interface PracticeEligibility {
  licenses: { management: CredentialStatus | null; master_lease: CredentialStatus | null };
  hasSignableManager: boolean;
}

/** 某一種案件適用的 `PracticeFacts`。 */
export function practiceFactsFor(caseKind: NewLeaseCaseKind, eligibility: PracticeEligibility): PracticeFacts {
  const category = caseKind === 'lease' ? 'management' : 'master_lease';
  return { entityStatus: eligibility.licenses[category], hasSignableManager: eligibility.hasSignableManager };
}

/** 這個組織種類能不能主辦這種案件（ADR-0030 決議 1）。 */
export function canHostCaseKind(orgKind: OrgKind, caseKind: NewLeaseCaseKind): boolean {
  return HOST_ORG_KINDS_FOR_CASE_KIND[caseKind].includes(orgKind);
}

/**
 * 新建案件的業務類型。屋主組織的租賃案件是自管，執業主體組織的租賃案件是代管。
 * 包租案件與轉租案件沒有業務類型，回 null（ADR-0030 決議 3）。
 * 這個組織種類不能主辦這種案件時也回 null，要區分時先問 `canHostCaseKind`。
 */
export function businessTypeForNewCase(orgKind: OrgKind, caseKind: NewLeaseCaseKind): BusinessType | null {
  if (caseKind !== 'lease') return null;
  return orgKind === 'owner' ? 'self_managed' : 'managed';
}

/** `availableCaseKinds` 的輸入。事實由呼叫端查好，組織範圍的查詢只看呼叫者組織自己的案件。 */
export interface CaseEntryFacts {
  orgId: string;
  orgKind: OrgKind;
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
    if (!canHostCaseKind(facts.orgKind, caseKind)) return false;
    const businessType = businessTypeForNewCase(facts.orgKind, caseKind);
    const practice = facts.orgKind === 'practice' && facts.practice ? practiceFactsFor(caseKind, facts.practice) : null;
    if (facts.orgKind === 'practice' && practice === null) return false;
    return decideCaseCreation(
      {
        type: 'new_lease',
        caseId: 'probe',
        rentalUnitId: 'probe',
        hostOrg: { orgId: facts.orgId, kind: facts.orgKind },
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
