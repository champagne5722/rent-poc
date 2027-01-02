import { appendAudit } from '../audit';
import {
  buildCaseEvent,
  decideCaseCreation,
  isTenantRelation,
  type BusinessType,
  type CaseMemberRelation,
  type CreationBlockReason,
  type EntrustmentCaseKind,
  type MandateCaseFacts,
  type NewLeaseCaseKind,
  type HostRole,
  type PracticeFacts,
  type StatutoryCaseKind,
} from '../cases';
import { resolveSocialHousingDefault } from '../case-ledger/social-housing-default';
import {
  canCreateCase,
  PROPERTY_NOT_VERIFIED_CODE,
  PROPERTY_NOT_VERIFIED_MESSAGE,
  type OwnershipGate,
} from '../ownership/gate';
import { getOwnershipGate } from '../ownership/repository';
import { readRequestPrincipal, type RequestPrincipal } from '../mandate-requests/link-repository';
import { getContract } from '../contracts/repository';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { isSigningStatus } from '../types';
import { deliverMissingConsents } from '../sublease-consent-delivery/deliver';
import { endRecipientDeliveries } from '../sublease-consent-delivery/store';
import { lockCase } from './case-lock';
import { findCurrentLessee, listActiveLessees } from './current-lessee';
import {
  closeMemberPeriod,
  findActiveMemberId,
  findCoveringMasterLeaseCase,
  findOrCreateParty,
  getCase,
  getMandatorPartyId,
  hasStaleOpenRelation,
  insertCase,
  insertCaseEvent,
  insertCaseMember,
  isEmailActiveMember,
  lockMemberForReplacement,
  normalizePartyEmail,
  setCurrentContract,
  setMemberDisplayName,
} from './repository';
import type { CaseActor } from './types';

// 案件的建立、掛合約與加成員（MIL-115）。轉移不在這裡，一律走 dispatch()。
// 全部用呼叫端的 tx，與合約的寫入同一個交易。權限由呼叫端先 authorize()。

/** 物件沒有通過平台的文件核對（MIL-205，ADR-0028 決議 5）。不屬於 `decideCaseCreation` 的原因碼。 */
export interface PropertyNotVerifiedReason {
  code: typeof PROPERTY_NOT_VERIFIED_CODE;
  message: typeof PROPERTY_NOT_VERIFIED_MESSAGE;
}

/**
 * 來源申請對這個物件無效，或申請的種類與案件的種類不對應（MIL-239）。不區分原因：別的組織的申請、不存在的申請、
 * 已結束或已失效的申請、租賃單位不在申請裡、種類不對應，回應都相同，避免洩漏別的組織的申請。
 */
export const SOURCE_REQUEST_INVALID_CODE = 'source_request_invalid' as const;
export const SOURCE_REQUEST_INVALID_MESSAGE = '來源申請對這個物件無效，或申請的種類與案件的種類不對應';
export interface SourceRequestInvalidReason {
  code: typeof SOURCE_REQUEST_INVALID_CODE;
  message: typeof SOURCE_REQUEST_INVALID_MESSAGE;
}

/**
 * 包租案件的出租人是屋主，由申請帶入（MIL-211）。讀不到委託人時擋下：申請沒有記錄送出者（舊的申請），
 * 或屋主送出申請時沒有同意告知（MIL-212 資料段一補上告知檢查後，`registry.request_principal` 在沒有告知時不回資料）。
 * 不區分原因，也不洩漏屋主是誰。
 */
export const REQUEST_PRINCIPAL_UNAVAILABLE_CODE = 'request_principal_unavailable' as const;
export const REQUEST_PRINCIPAL_UNAVAILABLE_MESSAGE = '讀不到申請的屋主資料，請屋主到申請頁完成告知的同意';
export interface RequestPrincipalUnavailableReason {
  code: typeof REQUEST_PRINCIPAL_UNAVAILABLE_CODE;
  message: typeof REQUEST_PRINCIPAL_UNAVAILABLE_MESSAGE;
}

export type CaseCreationBlockReason =
  | CreationBlockReason
  | PropertyNotVerifiedReason
  | SourceRequestInvalidReason
  | RequestPrincipalUnavailableReason;

/** 建立案件被擋下。`reasons` 是全部原因：`decideCaseCreation` 的原因，或物件沒有通過核對。 */
export class CaseCreationBlocked extends Error {
  constructor(readonly reasons: CaseCreationBlockReason[]) {
    super(reasons.map((r) => r.message).join(' '));
    this.name = 'CaseCreationBlocked';
  }
}

export interface NewLeaseCaseInput {
  orgId: string;
  hostRole: HostRole;
  /** 租賃案件是自管或代管。包租案件、轉租案件沒有業務類型，傳 null（ADR-0030 決議 3）。 */
  businessType: BusinessType | null;
  /** 案件種類（ADR-0030）。不傳時是租賃案件。包租案件與轉租案件由包租業者的組織建立。 */
  caseKind?: NewLeaseCaseKind;
  /**
   * 租賃案件是出租人（建約的使用者），代管是屋主，轉租案件是包租業者（建約的使用者）。
   * 包租案件的出租人（成員）是屋主，由來源申請帶入（`readRequestPrincipal`），不是這個欄位。包租案件裡它是建立案件的業者人員，
   * 只寫進 `created` 事件的行為者，不成為成員。
   */
  lessorPartyId: string;
  /**
   * 案件來自哪一份申請（MIL-239）。申請必須是這個組織的、現在對這個物件有效，而且申請的種類與案件的種類對應
   * （委託管理申請連委託管理案件與代管租賃案件，住宅包租申請連包租案件與轉租案件）。不符時丟 `CaseCreationBlocked`
   * （`source_request_invalid`），什麼都還沒寫。資料庫的觸發器 cases_source_guard 在寫入時再檢查一次。
   * 包租案件必須有來源申請（MIL-211）。
   */
  sourceRequestId?: string | null;
  /** 從哪一筆刊登的詢問擬約（ADR-0108 決議 3）。 */
  sourceInquiryId?: string | null;
  brokerPartyId?: string | null;
  /** 主辦組織是執業主體組織時必須傳，由呼叫端查好業別與專任管理人員的事實。 */
  practice?: PracticeFacts | null;
  /** 代管案件必須傳。 */
  mandateCase?: MandateCaseFacts | null;
  property: { id: string; name: string; address: string; rental_unit_id: string };
  /**
   * 社宅代管案件旗標（ADR-0050 決議 10）。不傳或傳 null 時，有委託管理案件就帶入它的旗標，否則是 false。
   * 自管案件沒有代管業者，旗標一律 false。事後修改走 changeSocialHousing。
   */
  socialHousing?: boolean | null;
  /** 代管案件連到的委託管理案件。目前只用來決定社宅旗標的預設值，案件欄位由 MIL-116 寫入。 */
  linkedMandateCaseId?: string | null;
}

/**
 * 建立租賃、包租或轉租案件（建約 wizard 第一步，ADR-0023 決議 1，ADR-0030 決議 1、5），回傳案件 ID。
 * 委託管理案件不在這裡建，見 `decideCaseCreation` 的 `new_management`。
 * 案件、出租人成員、`created` 事件與稽核事件在同一個交易。
 *
 * 誰能呼叫：已在 `inOrgTx` 內、並已 authorize() 的 route。這個函式不做權限判斷。
 * 轉租案件的包租案件事實由這裡自己查（`findCoveringMasterLeaseCase`），呼叫端不能傳入，所以無法偽造。
 * 查詢只看目前組織主辦的案件。找不到時丟 `CaseCreationBlocked`，說明不分「沒有」與「別的組織的」。
 * 物件沒有通過平台的文件核對時，在最前面丟 `CaseCreationBlocked`（`property_not_verified`），見 `requireVerifiedProperty`。
 *
 * 屋主與案件成員（MIL-211）：
 * - 包租案件：`lessor` 成員是來源申請的委託人（屋主），不是建立案件的業者。必須有來源申請，申請讀不到委託人時擋下
 *   （`request_principal_unavailable`）。
 * - 轉租案件：`lessor` 成員是建立案件的業者人員。包租案件來自申請時，把它的 `lessor`（屋主）記成 `owner` 成員，
 *   屋主以成員的身分讀得到案件的租期與狀態，讀不到承租人的資料。包租案件的合約必須已簽完，否則擋下。
 */
export async function createLeaseCase(tx: OrgTx, input: NewLeaseCaseInput, now: Date = new Date()): Promise<string> {
  const gate = await requireVerifiedProperty(tx, input.property.rental_unit_id);
  const caseId = newUlid();
  const caseKind: NewLeaseCaseKind = input.caseKind ?? 'lease';
  const masterLeaseCase =
    caseKind === 'sublease' ? await findCoveringMasterLeaseCase(tx, input.property.rental_unit_id) : null;
  // 轉租案件的 owner 成員是包租案件的出租人（屋主），由包租案件查出，呼叫端不能傳入（MIL-211）
  const decide = (lessorPartyId: string) =>
    decideCaseCreation(
      {
        type: 'new_lease',
        caseId,
        rentalUnitId: input.property.rental_unit_id,
        hostOrg: { orgId: input.orgId, role: input.hostRole },
        caseKind,
        businessType: input.businessType,
        lessorPartyId,
        ownerPartyId: caseKind === 'sublease' ? (masterLeaseCase?.ownerPartyId ?? null) : null,
        brokerPartyId: input.brokerPartyId ?? null,
        practice: input.practice ?? null,
        mandateCase: input.mandateCase ?? null,
        masterLeaseCase,
      },
      now,
    );
  let result = decide(input.lessorPartyId);
  if (!result.ok) throw new CaseCreationBlocked(result.reasons);
  // 代管的租賃案件必須找得到委託人。找不到（委託管理案件沒有有效的 mandator 成員）時擋下，不退回「出租人是業者員工」的舊做法
  const managedLessor = await resolveManagedLessor(tx, caseKind, input.businessType, result.case.kind === 'lease' ? result.case.linkedMandateCaseId : null);
  if (managedLessor === 'missing') {
    throw new CaseCreationBlocked([{ code: 'no_valid_mandate', message: '代管案件必須連到有效的委託管理案件，且委託標的必須涵蓋這個租賃單位。' }]);
  }
  // 來源申請（MIL-239）。帶了就檢查。業者靠申請持有這個物件（沒有自己的節點）而沒有帶時，從它的有效申請裡選種類對應的那一份，
  // 沒有對應的就擋下：委託管理申請不能建包租案件，住宅包租申請不能建代管租賃案件。業者自己的節點已核對時，案件不連申請。
  const sourceRequestId = input.sourceRequestId
    ? await requireSourceRequest(tx, [input.sourceRequestId], input.property.rental_unit_id, caseKind, input.businessType)
    : gate.viaRequest
      ? await requireSourceRequest(tx, (gate.requestGrants ?? []).map((g) => g.requestId), input.property.rental_unit_id, caseKind, input.businessType)
      : null;

  // 包租案件必須來自已接受的住宅包租申請，出租人是屋主（MIL-211 決定 1、2）。沒有申請就擋下。
  // 讀委託人放在所有檢查之後、寫入之前：被擋下時不讀屋主的聯絡資料。讀不到（沒有記錄送出者、屋主沒同意告知）就擋下，什麼都還沒寫。
  if (caseKind === 'master_lease') {
    if (sourceRequestId === null) throw new CaseCreationBlocked([{ code: SOURCE_REQUEST_INVALID_CODE, message: SOURCE_REQUEST_INVALID_MESSAGE }]);
    const principal = await readRequestPrincipal(tx, sourceRequestId);
    if (principal === null) {
      throw new CaseCreationBlocked([{ code: REQUEST_PRINCIPAL_UNAVAILABLE_CODE, message: REQUEST_PRINCIPAL_UNAVAILABLE_MESSAGE }]);
    }
    result = decide(principal.partyId);
    if (!result.ok) throw new CaseCreationBlocked(result.reasons);
  }

  // 自管租賃與包租案件沒有代管業者，旗標一律 false。轉租案件與代管案件照原規則
  const socialHousing =
    input.businessType === 'self_managed' || caseKind === 'master_lease'
      ? false
      : (input.socialHousing ?? (await resolveSocialHousingDefault(tx, input.linkedMandateCaseId ?? null)));
  await insertCase(
    tx,
    result.case,
    {
      title: caseTitleOf(input.property),
      propertyId: input.property.id,
      rentalUnitId: input.property.rental_unit_id,
      socialHousing,
      sourceRequestId,
      sourceInquiryId: input.sourceInquiryId ?? null,
      assigneePartyId: input.lessorPartyId,
    },
    now,
  );
  // 包租案件涵蓋來源申請在同一個物件的每個租賃單位（ADR-0116）。第一個標的已由資料庫的觸發器寫入
  if (caseKind === 'master_lease' && sourceRequestId !== null) {
    await addMasterLeaseUnits(tx, caseId, input.property.rental_unit_id, sourceRequestId, input.businessType);
  }
  // 代管的租賃案件：出租人是委託人（屋主），建約的業者員工記成受託人（MIL-212 資料段二，ADR-0023 決議 4、5）。
  // 委託人取自連結的委託管理案件的 mandator 成員，它是建立委託管理案件時由申請帶入的（資料庫的 request_principal）
  const members = result.members.map((m) => (m.relation === 'lessor' && managedLessor ? { ...m, partyId: managedLessor.mandatorPartyId } : m));
  if (managedLessor) members.push({ partyId: input.lessorPartyId, relation: 'mandatary' });
  for (const member of members) await insertCaseMember(tx, caseId, member, now);
  await insertCaseEvent(tx, caseId, { event: result.event, toState: result.case.state, actorPartyId: input.lessorPartyId });
  // payload 不放姓名、地址、租金：canonical 寫入後刪不掉（ADR-0019 決議 5）
  await appendAudit(tx, {
    action: 'case.create',
    object: { type: 'case', id: caseId },
    payload: { kind: 'lease', case_kind: result.case.caseKind, business_type: input.businessType },
  });
  return caseId;
}

/**
 * 包租案件的其餘標的（ADR-0116）：來源申請在同一個物件（錨點）的其他租賃單位，申請現在對它有效。
 * 其他單位已有這份申請的未放棄的包租案件涵蓋時不帶入。業者選的那個單位照舊一定是標的（和多房間之前相同，草稿得重複，
 * 送簽時由期間不得重疊的檢查擋下）。
 * 單位清單由資料庫的 `registry.get_sibling_units` 與 `registry.request_may_source_case` 回答，呼叫端不能傳入。
 * 標的的範圍由資料庫再檢查一次（`case_targets_in_request`、`case_targets_same_property`）。
 */
async function addMasterLeaseUnits(tx: OrgTx, caseId: string, firstUnitId: string, requestId: string, businessType: BusinessType | null): Promise<void> {
  const { rows } = await tx.query<{ unit_id: string }>(
    `SELECT s.unit_id
       FROM (SELECT DISTINCT unit_id, suffix FROM registry.get_sibling_units($1)) s
      WHERE s.unit_id <> $1
        AND registry.request_may_source_case($2, s.unit_id, 'master_lease', $3)
        AND NOT EXISTS (
              SELECT 1 FROM org.case_targets t
                JOIN org.cases k ON k.org_id = t.org_id AND k.id = t.case_id
               WHERE k.org_id = current_setting('app.org_id', true) AND k.case_kind = 'master_lease'
                 AND k.source_request_id = $2 AND k.state <> 'aborted' AND t.rental_unit_id = s.unit_id)
      ORDER BY s.suffix`,
    [firstUnitId, requestId, businessType],
  );
  for (const row of rows) {
    await tx.query(`INSERT INTO org.case_targets (org_id, case_id, rental_unit_id) VALUES (current_setting('app.org_id', true), $1, $2)`, [caseId, row.unit_id]);
  }
}

/**
 * 代管的租賃案件的委託人：連結的委託管理案件目前有效的 `mandator` 成員。
 * 不是代管的租賃案件回 null（沿用呼叫者指定的出租人）。代管的租賃案件找不到委託人回 `'missing'`。
 * 只讀目前組織自己的委託管理案件的成員，呼叫端不能傳入委託人。
 */
async function resolveManagedLessor(
  tx: OrgTx,
  caseKind: NewLeaseCaseKind,
  businessType: BusinessType | null,
  linkedMandateCaseId: string | null,
): Promise<{ mandatorPartyId: string } | 'missing' | null> {
  if (caseKind !== 'lease' || businessType !== 'managed') return null;
  const mandatorPartyId = linkedMandateCaseId ? await getMandatorPartyId(tx, linkedMandateCaseId) : null;
  return mandatorPartyId ? { mandatorPartyId } : 'missing';
}

/**
 * 物件通過核對後才能建立案件（MIL-205，ADR-0028 決議 5）。
 * 由這裡自己查這個組織對這個租賃單位有沒有已驗證的所有權節點，呼叫端不能傳入結果，所以無法偽造。
 * 別的組織的租賃單位、不存在的租賃單位與沒有節點的結果相同，原因文字固定，不洩漏物件在不在平台上。
 * 放在 `createLeaseCase` 的最前面：被擋下時什麼都還沒寫。
 */
async function requireVerifiedProperty(tx: OrgTx, rentalUnitId: string): Promise<OwnershipGate> {
  const gate = await getOwnershipGate(tx, rentalUnitId);
  if (!canCreateCase(gate)) {
    throw new CaseCreationBlocked([{ code: PROPERTY_NOT_VERIFIED_CODE, message: PROPERTY_NOT_VERIFIED_MESSAGE }]);
  }
  return gate;
}

/**
 * 從候選的申請裡，選第一份能當這個案件的來源的（對這個租賃單位有效，而且種類與案件種類對應），回它的 ID。沒有就回 null（MIL-239）。
 * 由資料庫的 `registry.request_may_source_case` 回答，呼叫端不能傳入結果。它只回布林，別人的申請與無效的申請都是 false。
 */
export async function findSourceRequest(
  tx: OrgTx,
  candidateRequestIds: readonly string[],
  rentalUnitId: string,
  caseKind: StatutoryCaseKind,
  businessType: BusinessType | null,
): Promise<string | null> {
  for (const requestId of candidateRequestIds) {
    const { rows } = await tx.query<{ ok: boolean }>('SELECT registry.request_may_source_case($1, $2, $3, $4) AS ok', [requestId, rentalUnitId, caseKind, businessType]);
    if (rows[0]?.ok === true) return requestId;
  }
  return null;
}

/**
 * 同 `findSourceRequest`，但一份都沒有就丟 `CaseCreationBlocked`（`source_request_invalid`）。
 * 放在寫入之前：被擋下時什麼都還沒寫。真正的守門是 org.cases 的觸發器，這裡只是讓錯誤有清楚的原因碼。
 */
async function requireSourceRequest(
  tx: OrgTx,
  candidateRequestIds: readonly string[],
  rentalUnitId: string,
  caseKind: NewLeaseCaseKind,
  businessType: BusinessType | null,
): Promise<string> {
  const found = await findSourceRequest(tx, candidateRequestIds, rentalUnitId, caseKind, businessType);
  if (found === null) throw new CaseCreationBlocked([{ code: SOURCE_REQUEST_INVALID_CODE, message: SOURCE_REQUEST_INVALID_MESSAGE }]);
  return found;
}

/** 案件清單顯示的名稱：物件名稱加地址。 */
export function caseTitleOf(property: { name: string; address: string }): string {
  const name = property.name.trim();
  const address = property.address.trim();
  return name && address ? `${name}（${address}）` : name || address;
}

/**
 * 案件的目前合約改指向這份合約，並寫 `contract_attached` 事件。
 * 建案件時掛第一份草稿，撤回或拒簽後複製的新草稿也留在同一案件（P0-09 AC7、ADR-0016 決議 12）。
 */
export async function attachContract(
  tx: OrgTx,
  caseId: string,
  contractId: string,
  options: { now?: Date; actor?: CaseActor; derivedFrom?: string | null } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  await setCurrentContract(tx, caseId, contractId);
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('contract_attached', now, { contractId, derivedFrom: options.derivedFrom ?? null }),
    actorPartyId: options.actor?.partyId ?? null,
  });
}

/**
 * 加入案件成員。同一人同一關係已有效時不重複，回傳 false。新增時寫 `member_added` 事件與稽核事件。
 * 事件與稽核 payload 只放 ID 與關係，不放 email 與姓名。
 */
export async function addCaseMember(
  tx: OrgTx,
  caseId: string,
  member: { partyId: string; relation: CaseMemberRelation; displayName?: string | null },
  options: { now?: Date; actor?: CaseActor } = {},
): Promise<boolean> {
  const now = options.now ?? new Date();
  // 後面會交付附件二（#1053），所以先鎖案件：同時加入兩位時依序進行，不會互等
  if (member.relation === 'co_lessee') await lockCase(tx, caseId);
  const added = await insertCaseMember(tx, caseId, member, now);
  if (!added) return false;
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('member_added', now, { relation: member.relation, partyId: member.partyId }),
    actorPartyId: options.actor?.partyId ?? null,
  });
  await appendAudit(tx, {
    action: 'case_member.add',
    object: { type: 'case', id: caseId },
    payload: { relation: member.relation, party_id: member.partyId },
  });
  // 轉租契約書送簽後才加入的共同承租人，加入時交付附件二（#1053）。還沒送簽時什麼都不做，送簽時一起交付
  if (member.relation === 'co_lessee') await deliverMissingConsents(tx, caseId, 'member_added', now);
  return true;
}

/**
 * 送簽時，讓案件的承租人和這份合約的乙方一致（#1268，ADR-0023 決議 5）。呼叫端已把合約改成送簽，並已呼叫 lockCase：和更正 email 依序進行。
 *
 * - 乙方是現在的承租人（含更正過 email 的同一個人）：成員不變，不寫事件。
 * - 乙方換人：關閉前一位的成員列（不刪列），加入新的承租人，各寫一筆案件事件與稽核。前一位的下一個請求就讀不到案件。
 * - 乙方的 email 格式不符，對不到人：只關閉前一位。簽署以服務商寄的連結為準。
 * 共同承租人不動。案件目前的合約是另一份，而且在簽署中或已完成時，什麼都不改：承租人端讀的是目前的合約，換人會讓這份合約的承租人讀到別人的。
 */
export async function settleContractLessee(
  tx: OrgTx,
  caseId: string,
  contract: { id: string; fields: { tenantName: string; tenantEmail: string } },
  options: { now: Date },
): Promise<void> {
  const { tenantEmail } = contract.fields;
  const currentId = (await getCase(tx, caseId))?.currentContractId ?? null;
  if (currentId !== null && currentId !== contract.id) {
    const other = await getContract(tx, currentId);
    if (other && (isSigningStatus(other.status) || other.status === 'completed')) return;
  }
  const current = await findCurrentLessee(tx, caseId, tenantEmail);
  const email = normalizePartyEmail(tenantEmail ?? '');
  const partyId = current?.partyId ?? (email === null ? null : await findOrCreateParty(tx, email));
  for (const former of await listActiveLessees(tx, caseId)) {
    if (former.partyId === partyId) continue;
    await closeMemberPeriod(tx, former.memberId);
    await insertCaseEvent(tx, caseId, {
      event: buildCaseEvent('member_ended', options.now, { relation: 'lessee', partyId: former.partyId }),
      actorPartyId: null,
    });
    await appendAudit(tx, {
      action: 'case_member.end',
      object: { type: 'case', id: caseId },
      payload: { relation: 'lessee', party_id: former.partyId },
    });
  }
  // 承租人的姓名不另外抄一份：主辦組織讀到的就是這件案件合約上的乙方姓名（org.case_member_name，migration 0611）
  if (partyId !== null) await addCaseMember(tx, caseId, { partyId, relation: 'lessee' }, { now: options.now });
}

export type ReplaceMemberEmailResult =
  | { ok: true; newPartyId: string; newMemberId: string; relation: CaseMemberRelation }
  /** member_not_found：案件下沒有這個成員。not_active：這一列已結束。not_tenant：不是承租人或共同承租人。
   *  same_email：新 email 與目前相同。already_member：新 email 已是同案件的有效成員。 */
  | { ok: false; reason: 'member_not_found' | 'not_active' | 'not_tenant' | 'same_email' | 'already_member' | 'stale_same_relation' };

/**
 * 更新承租人或共同承租人的 email（MIL-121，ADR-0023 決議 5，P0-21 AC5）。呼叫端先 authorize(case_member.manage)。
 *
 * 不改 control.parties.email：party 是跨組織的自然人，改它會動到這個人在其他案件的身分。
 * 做法是關閉舊成員列的 valid_period（不刪列），以新 email 找或建 party，加一列新的成員，關係沿用原本的。
 * 關閉用資料庫的 now()，與讀取政策同一個時鐘，舊 email 的下一個請求就失去成員資格。
 * 全部檢查通過才寫入，檢查不過什麼都不改。合約內的乙方 email 不改（合約不可變，ADR-0006）。
 * 事件與稽核的 payload 只放 ID 與關係，不放 email（canonical 寫入後刪不掉，ADR-0019 決議 5）。
 */
export async function replaceTenantMemberEmail(
  tx: OrgTx,
  caseId: string,
  memberId: string,
  input: { email: string; displayName?: string },
  options: { now?: Date; actor?: CaseActor } = {},
): Promise<ReplaceMemberEmailResult> {
  const now = options.now ?? new Date();
  await lockCase(tx, caseId); // 理由同 addCaseMember
  const old = await lockMemberForReplacement(tx, caseId, memberId);
  if (!old) return { ok: false, reason: 'member_not_found' };
  if (!isTenantRelation(old.relation)) return { ok: false, reason: 'not_tenant' };
  if (!old.active) return { ok: false, reason: 'not_active' };

  const email = normalizePartyEmail(input.email);
  if (!email) throw new Error('email 格式不正確');
  if (email === old.email) return { ok: false, reason: 'same_email' };
  if (await isEmailActiveMember(tx, caseId, email)) return { ok: false, reason: 'already_member' };

  // 姓名：這次另外填了就用它，沒有就沿用主辦組織原本替這一列填的。合約上的姓名不抄：讀取時沿更正紀錄找回
  const displayName = input.displayName?.trim() || old.ownName || null;
  const newPartyId = await findOrCreateParty(tx, email);
  // 先加新列再關舊列：加入被唯一索引擋下（並行的請求搶先加了同一個人）時，回 already_member，舊列原封不動。
  // 成員列在上面已 FOR UPDATE 鎖住，同一列的並行更新會排隊，後到的看到 not_active
  const added = await insertCaseMember(tx, caseId, { partyId: newPartyId, relation: old.relation, displayName }, now);
  // 擋下來的那一列已經不算數（當事人離開了所靠的組織）：是舊資料留著同一種關係還沒關閉，不是有效的成員。
  // 回明確的說明，不改寫舊資料（議題 #1789）
  if (!added) return { ok: false, reason: (await hasStaleOpenRelation(tx, caseId, newPartyId, old.relation)) ? 'stale_same_relation' : 'already_member' };
  const newMemberId = (await findActiveMemberId(tx, caseId, newPartyId, old.relation))!;
  await closeMemberPeriod(tx, memberId);
  // 轉租的附件二（#1053）：舊收件人的連結與排隊中的信同一個交易作廢，作廢失敗時更正也不成立。
  // 必須在寫稽核之前：下載也是先鎖交付、再寫稽核，順序相反會互等
  await endRecipientDeliveries(tx, caseId, old.partyId);
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('member_replaced', now, { relation: old.relation, fromPartyId: old.partyId, toPartyId: newPartyId }),
    actorPartyId: options.actor?.partyId ?? null,
  });
  await appendAudit(tx, {
    action: 'case_member.replace_email',
    object: { type: 'case', id: caseId },
    payload: { relation: old.relation, from_party_id: old.partyId, to_party_id: newPartyId },
  });
  // 轉租：把附件二交付給新的收件人（#1053）
  await deliverMissingConsents(tx, caseId, 'member_replaced', now);
  // 續約（#1475，主控定案）：這件案件是來源案件時，對還沒結束的續約案件裡的同一位成員做同一個更正，兩邊的成員一致，
  // 被更正掉的地址也讀不到續約案件。走同一個正式的更正寫入（事件與稽核照常）。續約案件已經是更正後的人、或已有這個 Email 的成員時不動。
  // 只從來源帶到續約：在續約案件更正時不改來源案件，舊約的成員由屋主在舊約那一件自己更正
  for (const target of await openRenewalMembersOf(tx, caseId, old.partyId, old.relation)) {
    await replaceTenantMemberEmail(tx, target.caseId, target.memberId, input, options);
  }
  return { ok: true, newPartyId, newMemberId, relation: old.relation };
}

export type SetMemberNameResult =
  | { ok: true; changed: boolean }
  /** member_not_found：案件下沒有這個成員。not_active：這一列已結束。not_tenant：不是承租人或共同承租人。 */
  | { ok: false; reason: 'member_not_found' | 'not_active' | 'not_tenant' };

/**
 * 改主辦組織替承租人或共同承租人填的姓名（migration 0611）。呼叫端先 authorize(case_member.manage)。
 * 只改這一列成員上的姓名：當事人的帳號名稱、別的組織替同一個人填的姓名、合約欄位都不動。
 * 上線前就有的成員，姓名查不出是誰填的，顯示空白，由主辦組織在這裡重新填。
 * 事件與稽核的 payload 只放成員列的編號與關係，不放姓名（canonical 寫入後刪不掉，ADR-0019 決議 5）。
 */
export async function setTenantMemberName(
  tx: OrgTx,
  caseId: string,
  memberId: string,
  displayName: string,
): Promise<SetMemberNameResult> {
  await lockCase(tx, caseId); // 和更正 email 依序進行
  const member = await lockMemberForReplacement(tx, caseId, memberId);
  if (!member) return { ok: false, reason: 'member_not_found' };
  if (!isTenantRelation(member.relation)) return { ok: false, reason: 'not_tenant' };
  if (!member.active) return { ok: false, reason: 'not_active' };
  const changed = await setMemberDisplayName(tx, caseId, memberId, displayName);
  if (changed) {
    await appendAudit(tx, {
      action: 'case_member.set_name',
      object: { type: 'case', id: caseId },
      payload: { relation: member.relation, member_id: memberId },
    });
  }
  return { ok: true, changed };
}

/** 來源案件還沒結束（不是已放棄、已結案）的續約案件裡，這位當事人這個關係的有效成員列。 */
async function openRenewalMembersOf(tx: OrgTx, sourceCaseId: string, partyId: string, relation: CaseMemberRelation): Promise<{ caseId: string; memberId: string }[]> {
  const { rows } = await tx.query<{ case_id: string; id: string }>(
    `SELECT m.case_id, m.id FROM org.case_renewals r
       JOIN org.cases n ON n.org_id = r.org_id AND n.id = r.case_id
       JOIN org.case_members m ON m.org_id = r.org_id AND m.case_id = r.case_id
      WHERE r.org_id = current_setting('app.org_id', true) AND r.source_case_id = $1 AND n.state NOT IN ('aborted', 'closed')
        AND m.party_id = $2 AND m.relation = $3 AND upper_inf(m.valid_period)
      ORDER BY m.case_id, m.id`,
    [sourceCaseId, partyId, relation],
  );
  return rows.map((r) => ({ caseId: r.case_id, memberId: r.id }));
}


/** 申請涵蓋、業者持有的一個租賃單位。名稱與地址是業者自己那一列物件的快照（名稱用地址）。 */
export interface ManagementCaseUnit {
  /** 業者組織自己那一列物件的 ID（有來源申請）。委託標的清單的 `propertyId`。 */
  propertyId: string;
  rentalUnitId: string;
  name: string;
  address: string;
}

export interface NewEntrustmentCaseInput {
  orgId: string;
  hostRole: HostRole;
  /** 委託管理或委託租賃。 */
  caseKind: EntrustmentCaseKind;
  /** 來源申請。必須是這個組織的、現在有效的，而且種類和案件種類相同。 */
  requestId: string;
  /** 委託租賃案件只有一個標的。申請含多個租賃單位時必須指定是哪一個。委託管理案件涵蓋全部單位，不看這個欄位。 */
  rentalUnitId?: string | null;
  /** 建約的使用者，記成案件的 `mandatary` 成員。委託人由申請帶入，呼叫端不能指定。 */
  mandataryPartyId: string;
  /** 業者的資格事實，由呼叫端查好（對應的業別與簽章人員，practiceFactsFor）。 */
  practice: PracticeFacts | null;
}

export interface CreatedEntrustmentCase {
  caseId: string;
  /** 委託人：屋主送出申請的那一位。姓名與 email 給合約的甲方欄位。 */
  principal: RequestPrincipal;
  /** 申請涵蓋、現在有效的租賃單位，依租賃單位 ID 排序。第一個是案件記的租賃單位。 */
  units: ManagementCaseUnit[];
}

/**
 * 業者從已接受的申請建立委託管理案件或委託租賃案件（MIL-212 資料段一，ADR-0030 決議 1、ADR-0029、ADR-0112 決議 10）。
 * 委託管理：一件案件涵蓋申請的全部租賃單位，標的由合約的委託標的清單決定。
 * 委託租賃：一件案件一個租賃單位（ADR-0106 決議 4），申請含多個單位時每個單位各建一件。
 *
 * 誰能呼叫：已在 `inOrgTx` 內、並已 authorize() 的 route。這個函式不做權限判斷。
 * 申請、委託人、單位全部由資料庫讀，呼叫端不能傳入：
 * - 委託人取自 `registry.request_principal`（只在申請現在有效、送出者已同意告知時有值）。
 * - 單位取自業者自己的物件列，政策只讓現在有效的申請的來源列可見。
 * 申請不存在、別的組織的、結束、失效、沒有委託人、沒有有效的單位，一律丟 `source_request_invalid`，彼此不可區分。
 * 組織不是執業主體、業別未驗證、沒有專任管理人員，由 `decideCaseCreation` 擋下。
 * 被擋下時什麼都還沒寫。案件、成員、`created` 事件與稽核事件在同一個交易。
 */
export async function createEntrustmentCase(tx: OrgTx, input: NewEntrustmentCaseInput, now: Date = new Date()): Promise<CreatedEntrustmentCase> {
  // 組織種類與資格先檢查，再讀申請：不符的組織不讀委託人，也不寫讀取的稽核事件。委託人的 ID 之後才有，先用占位值
  const eligibility = decideCaseCreation(
    { type: 'new_management', caseKind: input.caseKind, caseId: 'probe', hostOrg: { orgId: input.orgId, role: input.hostRole }, mandatorPartyId: 'probe', mandataryPartyId: input.mandataryPartyId, validUntil: null, practice: input.practice },
    now,
  );
  if (!eligibility.ok) throw new CaseCreationBlocked(eligibility.reasons);
  // 先讀單位（讀取政策跟著申請的有效性），再問預檢：種類不對應（住宅包租申請）與別人的申請都在這裡擋下，才讀委託人
  const covered = await listRequestUnits(tx, input.requestId);
  const units = input.caseKind === 'management' ? covered : selectOneUnit(covered, input.rentalUnitId ?? null);
  const preflight = units.length > 0 ? await findSourceRequest(tx, [input.requestId], units[0].rentalUnitId, input.caseKind, null) : null;
  const principal = preflight === null ? null : await readRequestPrincipal(tx, input.requestId);
  if (units.length === 0 || preflight === null) throw new CaseCreationBlocked([{ code: SOURCE_REQUEST_INVALID_CODE, message: SOURCE_REQUEST_INVALID_MESSAGE }]);
  // 預檢通過代表申請是呼叫者自己的、種類對、現在有效。這時讀不到委託人，原因只有委託人已不可用（MIL-212 補丁一），這個區分只對該業者可見
  if (!principal) throw new CaseCreationBlocked([{ code: REQUEST_PRINCIPAL_UNAVAILABLE_CODE, message: REQUEST_PRINCIPAL_UNAVAILABLE_MESSAGE }]);
  // 每個單位都要通過平台核對。業者靠申請持有，核對結果由申請決定
  for (const unit of units) {
    if (!canCreateCase(await getOwnershipGate(tx, unit.rentalUnitId))) {
      throw new CaseCreationBlocked([{ code: PROPERTY_NOT_VERIFIED_CODE, message: PROPERTY_NOT_VERIFIED_MESSAGE }]);
    }
  }
  const caseId = newUlid();
  const result = decideCaseCreation(
    {
      type: 'new_management',
      caseKind: input.caseKind,
      caseId,
      hostOrg: { orgId: input.orgId, role: input.hostRole },
      mandatorPartyId: principal.partyId,
      mandataryPartyId: input.mandataryPartyId,
      validUntil: null,
      practice: input.practice,
    },
    now,
  );
  if (!result.ok) throw new CaseCreationBlocked(result.reasons);
  const first = units[0];
  await insertCase(
    tx,
    result.case,
    {
      title: units.length === 1 ? caseTitleOf(first) : `${caseTitleOf(first)}等 ${units.length} 個租賃單位`,
      // 委託管理案件涵蓋多個單位，不綁單一物件列
      propertyId: input.caseKind === 'management' ? null : first.propertyId,
      rentalUnitId: first.rentalUnitId,
      socialHousing: false,
      sourceRequestId: input.requestId,
      assigneePartyId: input.mandataryPartyId,
    },
    now,
  );
  for (const member of result.members) await insertCaseMember(tx, caseId, member, now);
  await insertCaseEvent(tx, caseId, { event: result.event, toState: result.case.state, actorPartyId: input.mandataryPartyId });
  // payload 只放種類與數量，不放姓名、地址（canonical 寫入後刪不掉，ADR-0019 決議 5）
  await appendAudit(tx, {
    action: 'case.create',
    object: { type: 'case', id: caseId },
    payload: { kind: 'management', case_kind: input.caseKind, business_type: null, unit_count: units.length },
  });
  return { caseId, principal, units };
}

/** 指定的單位，或申請唯一的單位。申請含多個單位而沒有指定，或指定的單位不在申請裡，回空陣列。 */
function selectOneUnit(covered: ManagementCaseUnit[], rentalUnitId: string | null): ManagementCaseUnit[] {
  if (rentalUnitId !== null) return covered.filter((unit) => unit.rentalUnitId === rentalUnitId);
  return covered.length === 1 ? covered : [];
}

/**
 * 這份申請涵蓋、業者持有而且現在有效的租賃單位。讀業者自己的來源列：讀取政策在申請無效時讓列消失，所以結果跟著申請的有效性。
 * 只看來源列的申請 ID，不信任呼叫端。
 */
async function listRequestUnits(tx: OrgTx, requestId: string): Promise<ManagementCaseUnit[]> {
  const { rows } = await tx.query<{ id: string; rental_unit_id: string; name: string; address: string }>(
    `SELECT p.id, p.rental_unit_id, p.name, p.address FROM org.properties p
      WHERE p.org_id = current_setting('app.org_id', true) AND p.source_request_id = $1 AND p.archived_at IS NULL
      ORDER BY p.rental_unit_id`,
    [requestId],
  );
  return rows.map((r) => ({ propertyId: r.id, rentalUnitId: r.rental_unit_id, name: r.name, address: r.address }));
}
