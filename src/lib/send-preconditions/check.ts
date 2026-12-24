// 送簽前檢查 checkSendPreconditions(facts)（ADR-0018 決議 10，ADR-0021 決議 4）。
// 純函式，沒有 I/O，不綁合約 ID：輸入是分流事實與簽署人清單，E 線的文件也能用。
// 任一項不符就擋下，並一次列出全部原因。換證窗口內仍得送簽，期限放在 notices。
//
// 七項檢查：
//   1. 規則表有定義這個組合。
//   2. 規則要求執業人員時，有指派執業人員。ADR-0021 的過渡條件是「合約有指派」。
//      C 線完成後，這一項改成「案件有指派 practitioner 成員」，只換呼叫端組 signers 的來源。
//   3. credentialStatusAt(facts, now) 為可簽章。
//   4. 證書種類與專任要求符合規則。經紀營業員不得簽章。
//   5. 任職屬於規則指定的執業主體。
//   6. 執業人員的 email 取自其帳號。
//   7. 合併後 email 不重複。同一人兼任時先合併成一位簽署人（ADR-0018 決議 9），再檢查 email。
//      合併的判定在 signature-routing 的 findMergedSeats，這裡與 buildSignerSequence 用同一個函式，兩邊不會不一致。
//
// 另外併入 B 線的出租權源送簽前提（MIL-150）。呼叫端有權源事實才傳 `leasingAuthority`。
// 本函式不檢查簽署區域與範本審閱，那兩項由 wizard 與送簽流程各自處理。

import { credentialStatusAt, type CredentialFacts } from '../credential-status';
import { taipeiToday } from '../jobs/dates';
import { subleaseSendProblem, type SubleaseMasterLeaseFacts } from '../master-lease-validity/rules';
import {
  CO_OWNER_CONSENT_NOT_MET_MESSAGE,
  CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE,
  coOwnerConsentFactsList,
  consentCheckApplies,
  consentShortfallMessage,
  type CoOwnerConsentFactsInput,
  type ConsentEvaluation,
  type UnitCoOwnerConsentFacts,
} from '../ownership/consent-threshold';
import { PRACTITIONER_TITLE, practitionerTitle, signerRoleTitle, type CertificateKind, type ContractType } from '../labels';
import {
  checkLeasingAuthorityPreconditions,
  leasingAuthorityFactsList,
  type LeasingAuthorityBlockReason,
  type LeasingAuthoritySendFactsInput,
} from '../leasing-authority/preconditions';
import { normalizeEmail } from '../signing-module/progress';
import {
  contractTypeOfFacts,
  findMergedSeats,
  routeSignatures,
  type PlannedSeat,
  type PractitionerEntitySource,
  type RoutingFacts,
  type SeatIdentity,
} from '../signature-routing';

/** 已指派的執業人員，以及判定用的事實。`accountEmail` 是其帳號的 email。 */
export interface AssignedPractitionerFacts {
  practitionerId: string;
  accountEmail: string;
  /** null 代表沒有證書，例如負責人沒有管理人員證書。 */
  certificateKind: CertificateKind | null;
  /** 專任旗標。 */
  fullTime: boolean;
  isResponsiblePerson: boolean;
  /** 任職所屬的執業主體。 */
  employmentEntityId: string;
  credential: CredentialFacts;
}

/** 一個席位的簽署人。執業人員席位另帶 `practitioner`。 */
export interface SeatSigner {
  /** 席位的 rule_id。 */
  seatRuleId: string;
  name: string;
  email: string;
  practitioner?: AssignedPractitionerFacts;
  /**
   * 簽署人是誰，合併的判定依據。當事人簽署人與執業人員的 `partyId` 相同，
   * 而且屬於同一執業主體時，兩個席位合併成一位簽署人。沒有帶的席位不合併。
   */
  identity?: SeatIdentity;
}

export interface SendPreconditionFacts {
  routing: RoutingFacts;
  /** 判定時點，ISO 8601。送簽時是送簽當下。 */
  at: string;
  /** 規則表各個取得來源指向的執業主體 ID。過渡期取自指派時選的執業主體。 */
  entities: Partial<Record<PractitionerEntitySource, string>>;
  signers: readonly SeatSigner[];
  /** 登錄資料來源是否可用。正式金鑰下沒有真實 adapter 時是 false（ADR-0021）。 */
  registryAvailable: boolean;
  leasingAuthority?: LeasingAuthoritySendFactsInput;
  /**
   * 共有人的同意門檻（MIL-226，民法第 820 條第 1 項）。呼叫端有事實才傳。合約類型是轉租時不檢查，傳了也忽略。
   * 同意門檻的事實只含出面簽約人自己的列與遮罩名單，不含其他共有人在不在平台上。
   */
  coOwnerConsent?: CoOwnerConsentFactsInput;
  /**
   * 轉租合約對包租案件的事實（MIL-211 資料段二甲）。呼叫端有事實才傳。合約類型不是轉租時不檢查，傳了也忽略。
   * 今天的日期取自 `at`（台北日期），不讀系統時鐘。
   */
  masterLease?: SubleaseMasterLeaseFacts;
}

export type SendBlockCode =
  | 'no_rule'
  | 'not_required'
  | 'registry_unavailable'
  | 'practitioner_not_assigned'
  | 'entity_not_selected'
  | 'credential_not_signable'
  | 'certificate_missing'
  | 'certificate_kind_not_allowed'
  | 'not_full_time'
  | 'employment_entity_mismatch'
  | 'email_not_from_account'
  | 'duplicate_email'
  // 下面三個不是七項檢查，是指派資料不完整。由組出簽署人清單的呼叫端產生（practitioner-assignment 的 evaluateSend）。
  | 'practitioner_not_found'
  | 'party_signer_not_assigned'
  | 'party_signer_mismatch'
  | 'party_signer_name_unverified'
  // 範本閘門（MIL-73），由送簽流程的 prepareContractSend 產生，不是七項檢查
  | 'template_not_reviewed'
  // 現況確認附件頁沒有執業人員的簽署區域（MIL-71），由 status-annex.ts 產生，不是七項檢查
  | 'status_annex_signature_missing'
  // 共有人的同意門檻（MIL-226），不是七項檢查
  | 'co_owner_consent_below_threshold'
  | 'co_owner_consent_signer_not_on_roster'
  // 轉租合約對包租案件的檢查（MIL-211 資料段二甲），不是七項檢查
  | 'no_valid_master_lease'
  | 'sublease_exceeds_master_period'
  // 包租案件沒有有效的轉租同意出租權源（#855 丙段）
  | 'no_sublease_consent'
  // 審閱期（MIL-242），由 review-period.ts 產生，不是七項檢查。沒有交付日，或交付後還沒滿三個曆日
  | 'review_not_delivered'
  | 'review_period_open'
  // 代辦帳號（MIL-258 資料段二），由 proxy-owner.ts 產生，不是七項檢查。簽署人的 email 是保留網域，線上簽署送不出去，要改紙本
  | 'proxy_owner_online_sign_unavailable'
  // 線上送簽時席位沒有簽署區域（ADR-0021 決議 5），由 prepareContractSend 產生，不是七項檢查。紙本不擋
  | 'signature_field_missing'
  | LeasingAuthorityBlockReason['code'];

/** 正式金鑰下沒有真實 adapter 時，要求執業人員簽章的組合被擋下的原因（ADR-0021）。 */
export const REGISTRY_UNAVAILABLE_REASON =
  '正式環境尚未設定執業主體與執業人員的登錄資料來源，要求執業人員簽章的合約無法送簽';

export interface SendBlockReason {
  code: SendBlockCode;
  message: string;
  /** 原因屬於哪個席位。 */
  seatRuleId?: string;
  /** 只在 `co_owner_consent_below_threshold` 出現：人數與應有部分的差距、最小集合與候選。只給屋主自己的脈絡。 */
  coOwnerConsent?: ConsentEvaluation;
}

export interface SendNotice {
  code: 'renewal_window';
  seatRuleId: string;
  validUntil: string;
  message: string;
}

export interface SendPreconditionResult {
  ok: boolean;
  reasons: SendBlockReason[];
  notices: SendNotice[];
}

function seatLabel(seat: PlannedSeat, contractType: ContractType): string {
  const kind = seat.practitioner?.certificateKinds[0];
  return kind ? `${PRACTITIONER_TITLE}（${practitionerTitle(kind)}）` : signerRoleTitle(seat.role, contractType);
}

function checkPractitionerSeat(
  seat: PlannedSeat,
  signer: SeatSigner | undefined,
  facts: SendPreconditionFacts,
  reasons: SendBlockReason[],
  notices: SendNotice[],
): void {
  const requirement = seat.practitioner!;
  const reason = (code: SendBlockCode, message: string) => reasons.push({ code, message, seatRuleId: seat.ruleId });

  // 第 2 項
  const assigned = signer?.practitioner;
  if (!signer || !assigned) {
    reason('practitioner_not_assigned', `尚未指派${seatLabel(seat, contractTypeOfFacts(facts.routing))}`);
    return;
  }
  const name = signer.name;
  const requiredTitle = practitionerTitle(requirement.certificateKinds[0]);

  // 第 3 項
  const status = credentialStatusAt(assigned.credential, facts.at);
  if (status.signable) {
    if (status.renewalWindow) {
      const { validUntil } = status.renewalWindow;
      notices.push({
        code: 'renewal_window',
        seatRuleId: seat.ruleId,
        validUntil,
        message: `${name}的證書將於 ${validUntil} 期滿，請於期滿前換證`,
      });
    }
  } else {
    for (const issue of status.issues) reason('credential_not_signable', `${name}：${issue.message}`);
  }

  // 第 4 項
  if (assigned.certificateKind === null) {
    const prefix = assigned.isResponsiblePerson ? `${name}是負責人，但` : name;
    reason('certificate_missing', `${prefix}沒有${requiredTitle}證書`);
  } else if (assigned.certificateKind === 'real_estate_sales_agent') {
    reason('certificate_kind_not_allowed', `${name}是${practitionerTitle(assigned.certificateKind)}，不得簽章`);
  } else if (!requirement.certificateKinds.includes(assigned.certificateKind)) {
    reason(
      'certificate_kind_not_allowed',
      `${name}的證書種類（${practitionerTitle(assigned.certificateKind)}）不符合${requiredTitle}席位的要求`,
    );
  }
  if (requirement.fullTime && !assigned.fullTime) {
    reason('not_full_time', `${name}不是專任，不可擔任專任管理人員`);
  }

  // 第 5 項
  const expectedEntity = facts.entities[requirement.entitySource];
  if (expectedEntity === undefined) {
    reason('entity_not_selected', `尚未選定${seatLabel(seat, contractTypeOfFacts(facts.routing))}所屬的執業主體`);
  } else if (assigned.employmentEntityId !== expectedEntity) {
    reason('employment_entity_mismatch', `${name}的任職不屬於這個席位指定的執業主體`);
  }

  // 第 6 項
  if (normalizeEmail(signer.email) !== normalizeEmail(assigned.accountEmail)) {
    reason('email_not_from_account', `${name}的 email 必須取自其帳號，不得修改`);
  }
}

function checkDuplicateEmails(
  plannedSeats: readonly PlannedSeat[],
  signers: readonly SeatSigner[],
  reasons: SendBlockReason[],
  contractType: ContractType,
): void {
  // 同一人兼任的當事人席位已併入執業人員席位，不再單獨算一位簽署人
  const identities = Object.fromEntries(signers.map((s) => [s.seatRuleId, s.identity]));
  const absorbed = new Set(findMergedSeats({ seats: plannedSeats }, identities).map((m) => m.partyRuleId));
  const byEmail = new Map<string, string[]>();
  for (const seat of plannedSeats) {
    if (absorbed.has(seat.ruleId)) continue;
    const signer = signers.find((s) => s.seatRuleId === seat.ruleId);
    // 草稿的 email 可能還沒填（undefined），缺漏由欄位檢查列出，這裡跳過
    if (!signer || (signer.email ?? '').trim() === '') continue;
    const key = normalizeEmail(signer.email);
    byEmail.set(key, [...(byEmail.get(key) ?? []), signerRoleTitle(seat.role, contractType)]);
  }
  for (const [email, roles] of byEmail) {
    if (roles.length > 1) {
      reasons.push({ code: 'duplicate_email', message: `簽署人的 email 重複：${email}（${roles.join('、')}）` });
    }
  }
}

/**
 * 共有人同意門檻的原因（MIL-226）。
 * 轉租不檢查（決定 7）。沒有所有權部的舊物件與呼叫者不是已核對所有權人時不產生原因：後者前面的送簽核對已經擋下。
 * 單獨所有永遠達標，不產生任何原因，所以不出現任何提示。
 */
function coOwnerConsentReasons(facts: SendPreconditionFacts): SendBlockReason[] {
  if (!consentCheckApplies(contractTypeOfFacts(facts.routing))) return [];
  // 委託管理合約逐個受託單位各算一次，原因指出是哪一個單位（MIL-212）
  return coOwnerConsentFactsList(facts.coOwnerConsent).flatMap((consent) => {
    const reasons = coOwnerConsentReasonsOfUnit(consent);
    return consent.unitLabel ? reasons.map((r) => ({ ...r, message: `${consent.unitLabel}：${r.message}` })) : reasons;
  });
}

function coOwnerConsentReasonsOfUnit(consent: UnitCoOwnerConsentFacts): SendBlockReason[] {
  // 業者因為有效的申請持有單位：只有達標與否，沒有差距與名單
  if (consent.status === 'practice') {
    return consent.met ? [] : [{ code: 'co_owner_consent_below_threshold', message: CO_OWNER_CONSENT_NOT_MET_MESSAGE }];
  }
  if (consent.status === 'signer_not_on_roster') {
    return [{ code: 'co_owner_consent_signer_not_on_roster', message: CO_OWNER_CONSENT_SIGNER_NOT_ON_ROSTER_MESSAGE }];
  }
  if (consent.status !== 'evaluated' || consent.evaluation.met) return [];
  return [{ code: 'co_owner_consent_below_threshold', message: consentShortfallMessage(consent.evaluation, { allRequired: consent.ownershipType === 'joint' }), coOwnerConsent: consent.evaluation }];
}

/**
 * 轉租合約對包租案件的原因（MIL-211 資料段二甲）。只檢查轉租合約。包租無效與租期超出是兩個原因碼，
 * 包租無效時不再比對期間。判定用 `at` 的台北日期：台北日期小於或等於包租的 lease_end 仍有效。
 */
function masterLeaseReasons(facts: SendPreconditionFacts): SendBlockReason[] {
  if (!facts.masterLease || contractTypeOfFacts(facts.routing) !== 'sublease') return [];
  const at = new Date(facts.at);
  if (Number.isNaN(at.getTime())) return [{ code: 'no_valid_master_lease', message: '送簽時間格式不合，無法判斷包租案件是否有效' }];
  const problem = subleaseSendProblem(facts.masterLease, taipeiToday(at));
  return problem ? [problem] : [];
}

export function checkSendPreconditions(facts: SendPreconditionFacts): SendPreconditionResult {
  const reasons: SendBlockReason[] = [];
  const notices: SendNotice[] = [];

  // 第 1 項
  const route = routeSignatures(facts.routing);
  if (route.kind === 'rejected') {
    reasons.push({ code: 'no_rule', message: route.reason });
  } else if (route.kind === 'not_required') {
    reasons.push({ code: 'not_required', message: '這個組合不送簽，由雙方確認' });
  } else {
    const seats = route.plan.seats;
    const practitionerSeats = seats.filter((seat) => seat.practitioner);
    if (practitionerSeats.length > 0 && !facts.registryAvailable) {
      reasons.push({ code: 'registry_unavailable', message: REGISTRY_UNAVAILABLE_REASON });
    } else {
      for (const seat of practitionerSeats) {
        checkPractitionerSeat(seat, facts.signers.find((s) => s.seatRuleId === seat.ruleId), facts, reasons, notices);
      }
    }
    // 第 7 項
    checkDuplicateEmails(seats, facts.signers, reasons, contractTypeOfFacts(facts.routing));
  }

  // 委託管理合約逐個受託單位各檢查一次，原因指出是哪一個單位（MIL-212）
  for (const authority of leasingAuthorityFactsList(facts.leasingAuthority)) {
    for (const reason of checkLeasingAuthorityPreconditions(authority).reasons) {
      reasons.push(authority.unitLabel ? { ...reason, message: `${authority.unitLabel}：${reason.message}` } : reason);
    }
  }

  reasons.push(...coOwnerConsentReasons(facts));
  reasons.push(...masterLeaseReasons(facts));

  return { ok: reasons.length === 0, reasons, notices };
}
