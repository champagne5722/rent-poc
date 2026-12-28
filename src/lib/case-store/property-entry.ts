import {
  availableCaseKinds,
  caseKindBlocks,
  type BlockableCaseKind,
  type CreationBlockReason,
  businessTypeForNewCase,
  canHostCaseKind,
  practiceFactsFor,
  type CaseEntryFacts,
  type NewLeaseCaseKind,
  type HostRole,
  type PracticeEligibility,
} from '../cases';
import { contractTypeForCaseKind } from '../contract-types/case-kind';
import type { ContractType, LicenseKind } from '../labels';
import { canCreateCase } from '../ownership/gate';
import { getOwnershipGate } from '../ownership/repository';
import type { OrgTx } from '../pg/with-tx';
import { getMyRegistration } from '../practice-entities/applicant';
import { listOrgEmployments } from '../practitioners/applicant';
import { signableBrokers, signableManagers } from '../practitioners/signable-managers';
import type { ContractRoutingConditions, MandateRequestKind } from '../types';
import { CaseCreationBlocked, createLeaseCase, findSourceRequest, SOURCE_REQUEST_INVALID_CODE, SOURCE_REQUEST_INVALID_MESSAGE } from './commands';
import { findCoveringMandateCase, findCoveringMasterLeaseCase } from './repository';

// 從物件建立案件的入口（MIL-209，ADR-0030 決議 1、5）。
// 兩件事：讀「這個物件能建哪些案件」，以及依案件種類建立案件。
// 呼叫端已在 `inOrgTx` 內並已 authorize()。這裡所有查詢都只看目前組織自己的資料，
// 所以別的組織的物件與案件不會進到判斷裡，呼叫端也無法傳入上層案件的 ID。

/** 鎖住這個租賃單位上今天生效中的委託管理案件，到交易結束。沒有時什麼都不鎖，由之後的檢查擋下建立。 */
async function lockValidMandate(tx: OrgTx, rentalUnitId: string): Promise<void> {
  await tx.query('SELECT org.lock_valid_mandate_for_unit($1)', [rentalUnitId]);
}

/** 物件的案件參數，與 `createLeaseCase` 的 `property` 相同。 */
export interface EntryProperty {
  id: string;
  name: string;
  address: string;
  rental_unit_id: string;
}

/**
 * 由案件種類決定合約類型，全部集中在這裡（ADR-0030 決議 6）。
 * 對應表在 `contractTypeForCaseKind`（MIL-199）：租賃案件建租賃合約，包租案件建包租合約，轉租案件建轉租合約。
 */
export function contractTypeForNewCase(caseKind: NewLeaseCaseKind): ContractType {
  return contractTypeForCaseKind(caseKind);
}

/**
 * 新路徑的合約快照 `fields.routing`，由案件種類推出（案件與合約的案件種類一致）。
 * 快照只存案件種類、租賃案件的業務類型，以及是否有經紀業者居間（MIL-203）。
 * 呼叫端不能傳案件種類以外的條件：包租案件由案件種類決定，不由使用者勾選。
 * 這個組織種類不能建這種案件時回 null。
 */
/**
 * 呼叫者組織在這個租賃單位上的角色（#855 丙段）。靠申請持有（委託管理或包租申請，沒有自己的節點）時是業者，
 * 其他情況是屋主：組織在自己的物件上辦自管的租賃案件，不看組織有沒有執業主體。
 */
export async function hostRoleOn(tx: OrgTx, rentalUnitId: string): Promise<HostRole> {
  return (await getOwnershipGate(tx, rentalUnitId)).viaRequest ? 'practice' : 'owner';
}

/** `leaseOutCaseKind` 的事實。由 `leaseOutCaseKindOn` 讀出。 */
export interface LeaseOutFacts {
  /** 組織經由申請持有這個租賃單位（沒有自己的節點）。 */
  viaRequest: boolean;
  /** 組織對這個租賃單位持有的有效申請的種類。 */
  requestKinds: readonly MandateRequestKind[];
  /** 涵蓋這個租賃單位的包租案件生效中。只有兩種申請都有時才讀，其他情況不影響結果。 */
  masterLeaseActive: boolean;
  /** 涵蓋這個租賃單位的委託管理案件生效中。只有兩種申請都有時才讀，其他情況不影響結果。 */
  mandateActive: boolean;
}

/**
 * 這個組織出租這個租賃單位給承租人時，要建哪一種案件（#1454）。依據是組織憑哪一種申請持有這個租賃單位，不由使用者選：
 * - 組織用自己的節點持有（屋主）：租賃案件。
 * - 組織靠委託管理申請持有（代管業者）：租賃案件。
 * - 組織靠住宅包租申請持有（包租業者）：轉租案件。包租業承租後再租與他人是轉租（租賃住宅條例第 3 條第 5 款、第 9 款）。
 * - 兩種申請都有：包租案件生效中是轉租案件；否則委託管理案件生效中是租賃案件；兩件都沒生效是轉租案件。
 *
 * 照現行規則，兩種申請不會落在同一個租賃單位：同一個屋主組織的住宅包租申請和其他種類互斥
 * （0085 的 registry.request_kinds_conflict，送出時由 occupied_rental_units 套用）；共有人分屬不同組織時各自有自己的租賃單位，
 * 業者讀申請用 registry.caller_unit_grants，以 rental_unit_id 精確比對。所以「兩種都有」這一支是防禦，防的是日後規則變更或別的路徑。
 * 先看包租的理由：包租生效時若建租賃案件，送簽會被 case_terms_lease_master_overlap 擋下（0326），業者拿到送不出去的草稿。
 * 兩件都沒生效時建轉租，建立時由 decideCaseCreation 回 no_valid_master_lease，和「發起流動」相同。
 * 純函式，不讀資料庫。
 */
export function leaseOutCaseKind(facts: LeaseOutFacts): 'lease' | 'sublease' {
  if (!facts.viaRequest || !facts.requestKinds.includes('master_lease')) return 'lease';
  if (!facts.requestKinds.includes('management')) return 'sublease';
  if (facts.masterLeaseActive) return 'sublease';
  return facts.mandateActive ? 'lease' : 'sublease';
}

/**
 * 讀 `leaseOutCaseKind` 要的事實再判斷。只有兩種申請都有時才多查包租案件與委託管理案件。
 * 從詢問擬約只用這個判斷決定案件種類；之後畫面要顯示「擬約會建哪一種案件」時也呼叫它。
 */
export async function leaseOutCaseKindOn(tx: OrgTx, rentalUnitId: string): Promise<'lease' | 'sublease'> {
  const gate = await getOwnershipGate(tx, rentalUnitId);
  const viaRequest = gate.viaRequest === true;
  const requestKinds = viaRequest ? (gate.requestGrants ?? []).map((g) => g.kind) : [];
  const both = requestKinds.includes('master_lease') && requestKinds.includes('management');
  const masterLeaseActive = both && (await findCoveringMasterLeaseCase(tx, rentalUnitId))?.state === 'active';
  const mandateActive = both && !masterLeaseActive && (await findCoveringMandateCase(tx, rentalUnitId))?.state === 'active';
  return leaseOutCaseKind({ viaRequest, requestKinds, masterLeaseActive, mandateActive });
}

export function routingForNewCase(hostRole: HostRole, caseKind: NewLeaseCaseKind, brokerMediated: boolean): ContractRoutingConditions | null {
  if (!canHostCaseKind(hostRole, caseKind)) return null;
  if (caseKind !== 'lease') return { caseKind, brokerMediated };
  const businessType = businessTypeForNewCase(hostRole, caseKind);
  return businessType === null ? null : { caseKind, businessType, brokerMediated };
}

/**
 * 執業主體組織的資格事實。只在執業主體組織的脈絡內呼叫。
 * - 業別：取自 `registry.my_registration()`，只看狀態。
 * - 可簽章的專任管理人員：組織內至少有一位租賃住宅管理人員，業別、證書、任職三層都已驗證，且任職期間與證書效期涵蓋現在。
 *   判定用 `credentialStatusAt`（ADR-0017 決議 6）。待法務確認：包租業者是否也要求專任管理人員（MIL-62）。
 */
export async function loadPracticeEligibility(tx: OrgTx, now: Date = new Date()): Promise<PracticeEligibility> {
  const registration = await getMyRegistration(tx);
  const licenseOf = (kind: LicenseKind) => registration?.licenses.find((l) => l.kind === kind)?.state ?? null;
  const licenses = { management: licenseOf('management'), master_lease: licenseOf('master_lease'), brokerage: licenseOf('brokerage') };
  // 資格事實只算「管理人員」。兩種業別共用同一批人員，所以業別層用任一已驗證的業別判定，各業別自己的狀態在 licenses
  const anyVerified = Object.values(licenses).includes('verified');
  const employments = anyVerified ? await listOrgEmployments(tx) : [];
  const hasSignableManager = signableManagers(employments, now).length > 0;
  return { licenses, hasSignableManager, hasSignableBroker: signableBrokers(employments, now).length > 0 };
}

/**
 * 載入「這個物件能建哪些案件」的事實。只看目前組織自己的節點與案件。
 * 呼叫端先確認物件屬於目前組織（`getProperty` 讀得到）。
 */
export async function loadCaseEntryFacts(
  tx: OrgTx,
  rc: { orgId: string; hostRole: HostRole },
  property: EntryProperty,
  now: Date = new Date(),
): Promise<CaseEntryFacts> {
  const verified = canCreateCase(await getOwnershipGate(tx, property.rental_unit_id));
  const practice = rc.hostRole === 'practice' ? await loadPracticeEligibility(tx, now) : null;
  return {
    orgId: rc.orgId,
    hostRole: rc.hostRole,
    verified,
    practice,
    masterLeaseCase: verified && rc.hostRole === 'practice' ? await findCoveringMasterLeaseCase(tx, property.rental_unit_id) : null,
    mandateCase: verified && rc.hostRole === 'practice' ? await findCoveringMandateCase(tx, property.rental_unit_id) : null,
  };
}

/**
 * 物件能建的案件種類。未核對是空陣列。
 * 業者靠申請持有這個物件（沒有自己的節點）時，只列申請的種類能連的案件種類：委託管理申請不列包租案件與轉租案件，
 * 住宅包租申請不列代管租賃案件（MIL-239）。判定與建案相同，由 `registry.request_may_source_case` 回答。
 * 業者靠自己的節點持有物件時不列包租案件：包租案件必須來自已接受的住宅包租申請（MIL-211）。
 */
export async function listAvailableCaseKinds(
  tx: OrgTx,
  rc: { orgId: string; hostRole: HostRole },
  property: EntryProperty,
  now: Date = new Date(),
): Promise<NewLeaseCaseKind[]> {
  const kinds = availableCaseKinds(await loadCaseEntryFacts(tx, rc, property, now));
  if (rc.hostRole !== 'practice' || kinds.length === 0) return kinds;
  const gate = await getOwnershipGate(tx, property.rental_unit_id);
  // 包租案件必須有來源申請（MIL-211）。業者靠自己的節點持有物件、沒有申請時，列出來的種類不含包租案件，與建案一致
  if (!gate.viaRequest) return kinds.filter((kind) => kind !== 'master_lease');
  const candidates = (gate.requestGrants ?? []).map((g) => g.requestId);
  const allowed: NewLeaseCaseKind[] = [];
  for (const kind of kinds) {
    if ((await findSourceRequest(tx, candidates, property.rental_unit_id, kind, businessTypeForNewCase(rc.hostRole, kind))) !== null) allowed.push(kind);
  }
  return allowed;
}

/**
 * 各種案件現在建不成、但使用者自己能排除的原因（#1255）：業者沒有可簽章的人員、代管租賃還沒有生效的委託管理案件、轉租還沒有生效的包租案件。
 * 只給建立對話框在送出前寫原因與去處。伺服端建立時的檢查不變，仍會再做一次。
 */
export async function listCaseKindBlocks(
  tx: OrgTx,
  rc: { orgId: string; hostRole: HostRole },
  property: EntryProperty,
  now: Date = new Date(),
): Promise<Partial<Record<BlockableCaseKind, CreationBlockReason>>> {
  if (rc.hostRole !== 'practice') return {};
  return caseKindBlocks(await loadCaseEntryFacts(tx, rc, property, now), now);
}

export interface CreateCaseFromPropertyInput {
  orgId: string;
  hostRole: HostRole;
  lessorPartyId: string;
  property: EntryProperty;
  caseKind: NewLeaseCaseKind;
  /**
   * 案件來自哪一份申請（MIL-239）。業者在受託或包租的物件上建案件時帶。
   * 申請必須是這個組織的、現在對這個物件有效，而且種類與案件種類對應，否則丟 `CaseCreationBlocked`（`source_request_invalid`）。
   * 建立後不能修改。業者能用哪一份申請，由 `registry.caller_unit_grants` 回答。
   * 包租案件必須有來源申請（MIL-211），出租人與合約的出租人欄位由申請的委託人帶入。
   * 轉租案件的 `owner` 成員（屋主）由包租案件的出租人帶入，這裡不接受呼叫端傳屋主的 party。
   */
  sourceRequestId?: string | null;
  /** 從哪一筆刊登的詢問擬約。 */
  sourceInquiryId?: string | null;
}

/**
 * 依案件種類建立案件（MIL-209）。回傳案件 ID。
 * 所有檢查都在這裡重做，不信任呼叫端：
 * - 物件未核對：`createLeaseCase` 最前面丟 `property_not_verified`。
 * - 組織種類與案件種類的對應、執業主體的業別與專任管理人員：`decideCaseCreation`，事實由這裡載入。
 * - 轉租案件的包租案件、代管的租賃案件的委託管理案件：這裡只用目前組織自己的案件查，呼叫端不能傳入。
 * 被擋下時丟 `CaseCreationBlocked`，什麼都還沒寫。
 */
export async function createCaseFromProperty(tx: OrgTx, input: CreateCaseFromPropertyInput, now: Date = new Date()): Promise<string> {
  // 包租案件一定要明確指定來源申請（MIL-211）：同一個單位可能有多位共有人各送一份申請，不能由伺服端猜。
  // 沒帶時在寫入前擋下，原因與申請不存在相同。屋主組織不能主辦包租案件，交給 decideCaseCreation 回 host_org_not_allowed
  if (input.caseKind === 'master_lease' && input.hostRole === 'practice' && !input.sourceRequestId) {
    throw new CaseCreationBlocked([{ code: SOURCE_REQUEST_INVALID_CODE, message: SOURCE_REQUEST_INVALID_MESSAGE }]);
  }
  // 組織種類不能建這種案件時，decideCaseCreation 回 host_org_not_allowed
  const businessType = businessTypeForNewCase(input.hostRole, input.caseKind);
  const practice = input.hostRole === 'practice' ? practiceFactsFor(input.caseKind, await loadPracticeEligibility(tx, now)) : null;
  // 代管的租賃案件：先鎖住它所依據的委託管理案件，和終止、到期排隊（#1594，0575）。這時還沒有寫任何東西。
  // 終止先提交時，等到鎖之後下面重新查，委託已經不在生效中，由既有的檢查擋下；建立先提交時，終止會看到這一件並在同一個交易交給屋主。
  // 不論誰先誰後，都不會留下一件委託已經結束、卻還在業者手上的新案件
  if (input.caseKind === 'lease' && input.hostRole === 'practice') await lockValidMandate(tx, input.property.rental_unit_id);
  const mandateCase =
    input.caseKind === 'lease' && input.hostRole === 'practice' ? await findCoveringMandateCase(tx, input.property.rental_unit_id) : null;
  return createLeaseCase(
    tx,
    {
      orgId: input.orgId,
      hostRole: input.hostRole,
      businessType,
      caseKind: input.caseKind,
      lessorPartyId: input.lessorPartyId,
      practice,
      mandateCase,
      linkedMandateCaseId: mandateCase?.id ?? null,
      property: input.property,
      sourceRequestId: input.sourceRequestId ?? null,
      sourceInquiryId: input.sourceInquiryId ?? null,
    },
    now,
  );
}
