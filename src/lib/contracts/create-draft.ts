import {
  attachContract,
  CaseCreationBlocked,
  contractTypeForNewCase,
  createCaseFromProperty,
  createEntrustmentCase,
  findActiveMemberIdentity,
  getCase,
  hostRoleOn,
  leaseOutCaseKindOn,
  linkBrokeringCase,
  linkRenewal,
  inSourceOrg,
  lockRenewalSource,
  loadPracticeEligibility,
  notifyMandatorToFillContact,
  renewalBlock,
  renewalPropertyOf,
  routingForNewCase,
  SOURCE_REQUEST_INVALID_CODE,
  SOURCE_REQUEST_INVALID_MESSAGE,
} from '../case-store';
import { practiceFactsFor, type NewLeaseCaseKind } from '../cases';
import { initialFieldsFor, withParty } from '../contract-types';
import { annexRowOf } from '../equipment';
import { inquiryForDraft, markInquiryDrafted } from '../inquiries';
import { applyLettingPlatformData, loadLettingPlatformData } from '../letting-mandate/platform';
import { operatorRepairAnnexFromMaster, usesOperatorRepairAnnex } from '../master-lease-annex/operator-repair';
import { usesConditionAnnex } from '../master-lease-clauses';
import { mandateItemFromProperty } from '../mandate-schedule';
import { replaceMandateItems } from '../mandate-schedule/repository';
import { applyPlatformManagementData } from '../management-notice-fields';
import { loadManagementPlatformData, loadProxyMandatorContact } from '../management-platform';
import { annexMovables } from '../movables';
import { canCreateCase, PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '../ownership/gate';
import { getOwnershipGate } from '../ownership/repository';
import { requestRightsScopeOf, withRightsScope } from '../ownership/consent-facts';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { carriedContact, LEASE_FAMILY_SIDES } from '../lease-party-contact/lease-family';
import { premisesProfileOf } from '../lease-premises/terms';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { getProperty } from '../properties';
import { withPremisesMark } from '../premises-mark/contract-draft';
import type { Contract, LeaseContractFields, LettingMandateContractFields, ManagementContractFields, MasterLeaseContractFields, SubleaseContractFields } from '../types';
import { assertClock, dbNow } from '../pg/clock';
import { coveringMasterLeaseCaseOf } from './covering-master-lease';
import { managedLessorContactOf } from './managed-lessor-contact';
import { createContract, getContract } from './repository';
import { preparePayeeCopy, type PayeeCopy } from './payee-account';
import { renewalFieldsFrom } from './renewal-draft';
import { draftOwnerName, resolveOwnerNameOfUnits } from './owner-name';
import { unopenedTemplateFor } from './unopened-template';

// 建立案件與合約草稿的核心（route 與種子共用）。三種來源：
// 1. 從物件與案件種類建立租賃、包租、轉租（createCaseDraftFromProperty）。
// 2. 業者從已接受的申請建立委託管理（createManagementCaseDraft）。
// 3. 經紀業者從已接受的申請建立委託租賃（createLettingMandateCaseDraft）。
// 規則與每一條的來源寫在 src/app/api/contracts/route.ts、management-route.ts、letting-mandate-route.ts 的註解，這裡不重複。
//
// 這裡的函式在呼叫端已開好的組織交易內執行，不開交易，也不檢查權限：route 先 authorize，種子是示範資料的建立者。
// 時間：route 不傳（at 是 undefined），由資料庫在寫入當下取（control.clock_now()，網站的身分永遠是資料庫時間），
// 所以應用伺服器與資料庫的時鐘有差，也不會被時間規則擋下。只有種子傳回溯的時間。
// 進場先呼叫 assertClock：網站的身分傳與資料庫時間差超過 5 分鐘的值被擋下；種子的身分放行，並在稽核鏈記一筆 demo_seed.write
// （案件、案件歷程、案件連結與合約的回溯時間都隨這一筆記錄，案件連結另有資料庫函式自己的紀錄）。
// 回傳拒絕時沒有寫案件與合約。進場的 assertClock 在種子的身分下已經記了稽核（那是「嘗試帶入時間」的紀錄），不屬於案件資料。

/** 呼叫者在組織內的身分。 */
export interface DraftActor {
  orgId: string;
  partyId: string;
  /** 組織有沒有執業主體。決定主辦的角色是業者還是屋主（#855 丙段）。 */
  hasPracticeEntity: boolean;
}

export type DraftCreateResult =
  | { kind: 'created'; contractId: string; caseId: string; caseKind: string }
  /** 物件不存在、別的組織的，或呼叫者看不到。route 回同一個「不存在」。 */
  | { kind: 'property_not_found' }
  | { kind: 'refused'; status: 409; message: string; code?: string };

const blocked = (error: CaseCreationBlocked): DraftCreateResult => {
  const reason = error.reasons[0];
  if (reason.code === PROPERTY_NOT_VERIFIED_CODE) return { kind: 'refused', status: 409, message: PROPERTY_NOT_VERIFIED_MESSAGE, code: PROPERTY_NOT_VERIFIED_CODE };
  return { kind: 'refused', status: 409, message: reason.message, code: reason.code };
};

export interface PropertyDraftInput {
  propertyId: string;
  caseKind: NewLeaseCaseKind;
  /** 包租案件的來源申請。其他種類不讀。格式錯誤當作沒帶。 */
  requestId?: unknown;
  /**
   * 從詢問擬約（#762、#1454）。只有呼叫端要的是租賃或轉租案件時得帶；格式錯誤、不屬於這個物件的刊登時回 inquiry_invalid。
   * 帶了詢問時，案件種類由伺服端依組織憑哪一種申請持有這個租賃單位決定（leaseOutCaseKindOn），呼叫端傳的 lease 或 sublease 不採用。
   */
  inquiryId?: unknown;
  /** 從詢問擬約時覆蓋租期。只有種子傳（route 不傳，也不讀請求內容）。 */
  leaseTerm?: { start?: string; end?: string };
  /**
   * 續約（#1473）：新案件續約自這一件來源案件，出租人成員與來源案件相同。只由 createRenewalCaseDraft 設定，
   * route 不讀請求內容。來源案件必須已由 createRenewalCaseDraft 鎖住並檢查過。
   */
  renewal?: { sourceCaseId: string; sourceOrgId: string; sourceContract: Contract; lessorPartyId: string };
}

/** 從物件與案件種類建立（MIL-209，ADR-0030）。 */
export async function createCaseDraftFromProperty(tx: OrgTx, actor: DraftActor, input: PropertyDraftInput, at?: Date): Promise<DraftCreateResult> {
  const now = at ?? (await dbNow(tx));
  const { propertyId } = input;
  let caseKind = input.caseKind;
  await assertClock(tx, 'case.create', now);
  const property = await getProperty(tx, propertyId);
  if (!property) return { kind: 'property_not_found' };
  if (property.archived_at) return { kind: 'refused', status: 409, message: '物件已封存，不能建立合約' };
  // 未核對優先於案件種類的檢查。createLeaseCase 最前面還會再檢查一次
  if (!canCreateCase(await getOwnershipGate(tx, property.rental_unit_id))) {
    return { kind: 'refused', status: 409, message: PROPERTY_NOT_VERIFIED_MESSAGE, code: PROPERTY_NOT_VERIFIED_CODE };
  }
  // 從詢問擬約：寫入任何資料前先檢查
  let inquiry: Awaited<ReturnType<typeof inquiryForDraft>> = null;
  if (input.inquiryId !== undefined) {
    inquiry = caseKind !== 'master_lease' && isUlid(input.inquiryId) ? await inquiryForDraft(tx, input.inquiryId) : null;
    if (!inquiry || inquiry.propertyId !== propertyId) return { kind: 'refused', status: 409, message: '這筆詢問不能用來擬約', code: 'inquiry_invalid' };
    // 要建哪一種案件由組織憑哪一種申請持有這個租賃單位決定（#1454）：屋主與代管業者建租賃案件，包租業者建轉租案件。
    // 舊畫面一律送 lease，所以這裡不採用呼叫端的種類。包租案件無效時由下面的建立擋下，原因和「發起流動」建轉租相同
    caseKind = await leaseOutCaseKindOn(tx, property.rental_unit_id);
  }
  const type = contractTypeForNewCase(caseKind);
  // 主辦的角色由關係決定（#855 丙段）：靠申請持有是業者，自己的物件是屋主
  const hostRole = await hostRoleOn(tx, property.rental_unit_id);
  // 只有包租案件讀 request_id，其他種類由伺服端依自己的有效申請選（MIL-239）。包租案件沒帶或格式錯誤時傳 null，
  // createCaseFromProperty 在寫入前擋下，回應與申請不存在相同
  const sourceRequestId = caseKind === 'master_lease' && isUlid(input.requestId) ? input.requestId : null;
  let caseId: string;
  try {
    caseId = await createCaseFromProperty(
      tx,
      { orgId: actor.orgId, hostRole, lessorPartyId: input.renewal?.lessorPartyId ?? actor.partyId, property, caseKind, sourceRequestId, sourceInquiryId: inquiry ? (input.inquiryId as string) : null },
      now,
    );
  } catch (error) {
    if (error instanceof CaseCreationBlocked) return blocked(error);
    throw error;
  }
  // 居間由平台判定（ADR-0106 決議 8）：這個租賃單位有生效的委託租賃案件時，帶入那一家經紀業者。請求裡的值不讀
  const brokerMediated = caseKind === 'lease' && (await linkBrokeringCase(tx, caseId, now));
  // 案件建成就代表這個角色能建這種案件，所以分流條件一定算得出來
  const routing = routingForNewCase(hostRole, caseKind, brokerMediated);
  if (!routing) throw new Error('案件已建立，但分流條件算不出來');
  // 設備附件由租賃單位裡使用中的動產帶入（#516、#517）：主辦組織自己的，代管的租賃案件再加屋主的
  const equipmentAnnex = (await annexMovables(tx, { rentalUnitId: property.rental_unit_id, contractType: type, caseId })).map(annexRowOf);
  // 權利範圍由伺服器端依最新核對的所有權部帶入（MIL-226）
  // 範本照 currentTemplate；開發與測試環境得用環境變數指定還沒開放的版本（#1492），其他環境一律是 null
  const template = unopenedTemplateFor(type) ?? undefined;
  let fields = await withRightsScope(tx, type, property.rental_unit_id, initialFieldsFor(type, { property, equipmentAnnex, routing, template }));
  // 登記標示由物件當時的那一份帶入（#1481，ADR-0120 決議 6）。物件還沒有時草稿沒有這個鍵。
  // 讀不到只會發生在呼叫者沒有持有這個物件，而上面已經讀到物件，所以視為程式錯誤
  const withPremises = await withPremisesMark(tx, type, property.rental_unit_id, fields);
  if (!withPremises) throw new Error('物件讀得到，登記標示卻讀不到');
  fields = withPremises;
  // 屋主那一方的姓名是核對過的姓名（#1286）。沒有可用的姓名時先空著，送簽前檢查會擋下
  const ownerName = async () => draftOwnerName(await resolveOwnerNameOfUnits(tx, [{ rentalUnitId: property.rental_unit_id, label: property.name }]));
  if (caseKind === 'master_lease') {
    // 出租人是案件的 lessor 成員（申請的委託人）。email 由資料庫的成員帶入，使用者不能改（PUT 合約時鎖住）
    const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
    if (!lessor) throw new Error('包租案件已建立，但找不到出租人成員');
    fields = withParty({ contract_type: type, fields }, 'party_a', { name: await ownerName(), email: lessor.email });
    // 範本 v6 起印專有部分權利範圍（#1317）：出租人是送出來源申請的屋主，取他在這份申請上的應有部分。沒有時不帶，契約印空格
    if (premisesProfileOf(type, fields) && sourceRequestId) {
      const rightsScope = await requestRightsScopeOf(tx, sourceRequestId, property.rental_unit_id);
      if (rightsScope) fields = { ...(fields as MasterLeaseContractFields), rightsScope };
      // 出租人的戶籍地址、通訊地址與電話：來源申請上有屋主自己填的資料時帶入，草稿上得修改。沒有時空著，送簽前列為缺漏
      const contact = carriedContact(await loadProxyMandatorContact(tx, sourceRequestId), ['registeredAddress', 'mailingAddress', 'phone']);
      if (contact) fields = { ...(fields as MasterLeaseContractFields), terms: { ...(fields as MasterLeaseContractFields).terms, [LEASE_FAMILY_SIDES.master_lease.person]: contact } };
    }
  } else if (caseKind === 'sublease') {
    // 轉租期間不得逾包租期間：把已簽完的包租合約的租期帶入轉租合約，之後使用者不能改（PUT 合約時鎖住）
    // 包租案件只查這一次，下面的權利範圍、包租業的資料與附件三都取自同一個結果（#1492）
    const masterLease = await coveringMasterLeaseCaseOf(tx, property.rental_unit_id);
    const signed = masterLease?.fields;
    if (masterLease?.leaseStart && masterLease.leaseEnd) {
      fields = { ...(fields as SubleaseContractFields), masterLeaseStart: masterLease.leaseStart, masterLeaseEnd: masterLease.leaseEnd };
    }
    // 範本 v5 起印專有部分權利範圍（#1317）：取涵蓋這個單位、已簽完的包租契約。
    // 包租 v5 以下沒有這一格，欄位裡殘留的值沒有經過伺服器檢查，不帶。他項權利、查封與租賃範圍每份契約重新確認，也不帶
    if (premisesProfileOf(type, fields)) {
      const rightsScope = signed && usesAgreedTerms('master_lease', signed) ? signed.rightsScope : undefined;
      if (rightsScope) fields = { ...(fields as SubleaseContractFields), rightsScope };
      // 包租業的代表人、營業地址與電話：同一家業者在包租契約簽過的，草稿上得修改。管理人員的資料要等指派之後才帶（practice-platform-fields.ts）
      const operator = carriedContact(signed?.terms?.[LEASE_FAMILY_SIDES.master_lease.operator], ['representative', 'registeredAddress', 'phone']);
      if (operator) fields = { ...(fields as SubleaseContractFields), terms: { ...(fields as SubleaseContractFields).terms, [LEASE_FAMILY_SIDES.sublease.operator]: operator } };
    }
    // 範本 v5 起的附件三（#1319）：帶入包租合約附件三已填的設備、數量與點交狀態，業者能改。責任由轉租雙方另外約定，留空
    if (usesOperatorRepairAnnex(fields)) {
      // 包租範本 v3 以下沒有附件三，欄位裡殘留的內容也不帶
      const filled = signed && usesConditionAnnex(signed) ? signed.repairAnnex : undefined;
      fields = { ...(fields as SubleaseContractFields), operatorRepairAnnex: operatorRepairAnnexFromMaster(filled) };
    }
  } else if (routing.caseKind === 'lease' && routing.businessType === 'managed') {
    // 代管的租賃案件：合約的出租人是委託人（屋主）。email 取自案件的 lessor 成員，它取自委託管理案件的 mandator（MIL-212 資料段二）
    const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
    if (!lessor) throw new Error('代管租賃案件已建立，但找不到出租人成員');
    fields = withParty({ contract_type: type, fields }, 'party_a', { name: await ownerName(), email: lessor.email });
    // 出租人的戶籍地址、通訊地址與電話：從同一家業者對這個單位目前有效、已簽完的委託管理契約帶入，草稿上得修改（#1337）
    const lessorContact = await managedLessorContactOf(tx, property.rental_unit_id);
    if (lessorContact) fields = { ...(fields as LeaseContractFields), partyA: lessorContact };
  } else if (routing.caseKind === 'lease' && routing.businessType === 'self_managed') {
    // 屋主自營租賃：出租人是屋主自己。email 是建立案件的屋主帳號（案件的 lessor 成員），簽署連結寄到這裡
    const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
    if (!lessor) throw new Error('自營租賃案件已建立，但找不到出租人成員');
    fields = withParty({ contract_type: type, fields }, 'party_a', { name: await ownerName(), email: lessor.email });
  }
  let renewalPayee: PayeeCopy<LeaseContractFields> | null = null;
  if (input.renewal) {
    // 續約（#1474）：以上面的新草稿為底，蓋上來源案件目前的租賃契約。出租人、房子的標示、登記標示（premises，物件現在沒有時不帶上一份的舊值）、權利範圍、設備附件留新草稿的值。
    // 每個鍵取哪一份由 renewal-draft.ts 的 RENEWAL_KEY_SOURCE 決定
    const { sourceCaseId, sourceOrgId, sourceContract } = input.renewal;
    fields = await renewalFieldsFrom(tx, { caseId: sourceCaseId, contract: sourceContract }, fields as LeaseContractFields);
    if (sourceOrgId !== actor.orgId) {
      // 接手自前一手（#1594）：示意圖的檔案與資料列在前一手的組織，不引用，由屋主重新上傳。
      // 收款帳號是前一手登錄的，下面在自己的組織讀不到，所以遮罩與版本號會一起拿掉
      const { layoutDiagramId: _diagram, ...rest } = fields as LeaseContractFields & { layoutDiagramId?: string };
      void _diagram;
      fields = rest as LeaseContractFields;
    }
    // 收款帳號（#1336）：完整帳號不在合約欄位，欄位只帶了遮罩與版本號。帳號在建立草稿之後複製（帳號表要草稿列先存在）。
    // 讀不到帳號（帳號表沒有那一列，或目前的身分讀不到）時，草稿不留遮罩與版本號，免得有遮罩卻沒有帳號
    renewalPayee = await preparePayeeCopy(tx, sourceContract.id, fields as LeaseContractFields);
    fields = renewalPayee.fields;
  }
  if (inquiry) {
    // 承租人與刊登的條件帶入。案件種類只會是租賃或轉租，兩者的租期、租金與承租人欄位相同。
    // 承租人的手機：租賃合約放 partyB，轉租合約放 terms.partyB（條文印的乙方聯絡資料）
    fields = withParty({ contract_type: type, fields }, 'party_b', { name: inquiry.name, email: inquiry.email });
    const terms = fields as LeaseContractFields;
    const withTerms = {
      ...terms,
      rent: inquiry.rent,
      deposit: inquiry.deposit,
      startDate: input.leaseTerm?.start ?? inquiry.availableFrom ?? terms.startDate,
      ...(input.leaseTerm?.end ? { endDate: input.leaseTerm.end } : {}),
    };
    if (!inquiry.phone) fields = withTerms;
    else if (caseKind === 'sublease') {
      const sublease = withTerms as SubleaseContractFields;
      const { person } = LEASE_FAMILY_SIDES.sublease;
      fields = { ...sublease, terms: { ...sublease.terms, [person]: { ...sublease.terms?.[person], phone: inquiry.phone } } };
    } else fields = { ...withTerms, partyB: { ...terms.partyB, phone: inquiry.phone } };
  }
  const contractId = await createContract(tx, { property_id: property.id, fields, contract_type: type, case_id: caseId }, now);
  await renewalPayee?.commit(contractId);
  await attachContract(tx, caseId, contractId, { actor: { partyId: actor.partyId }, now });
  if (inquiry) await markInquiryDrafted(tx, input.inquiryId as string, contractId);
  if (input.renewal) await linkRenewal(tx, { caseId, sourceCaseId: input.renewal.sourceCaseId, sourceOrgId: input.renewal.sourceOrgId, actorPartyId: actor.partyId, now });
  return { kind: 'created', contractId, caseId, caseKind };
}

/**
 * 屋主對生效中的租賃自管案件續約（#1473，規格 #1471）。續約是同一個核心（createCaseDraftFromProperty）的另一種來源：
 * 開一件新的租賃自管案件與一份租賃契約草稿，記下續約自來源案件。草稿以新草稿為底，再帶入來源案件目前的租賃契約（#1474，renewal-draft.ts）；到期前建立的草稿起日固定，存檔時鎖住（PUT /api/contracts/[id]）。
 * 來源案件由伺服端自己查：別的組織的、不存在的、不是租賃自管的案件，回 `property_not_found`（route 回應與「案件不存在」相同）。
 * 寫入前先鎖住來源案件，所以同一件來源案件的兩個請求同時到達時，第二個看得到第一個的續約案件，回 `renewal_exists`。
 * 不是生效中、沒有已簽完的租賃契約，或已有進行中的續約案件時回 409，什麼都沒寫。物件已封存或沒有通過文件核對，沿用建立案件既有的擋下與原因碼。
 * 來源案件與來源契約都不改寫。
 */
export async function createRenewalCaseDraft(tx: OrgTx, actor: DraftActor, input: { sourceCaseId: string }, at?: Date): Promise<DraftCreateResult> {
  const now = at ?? (await dbNow(tx));
  // 來源案件的鎖與檢查在它的資料所在的組織做，新案件建在自己的組織
  const checked = await inSourceOrg(tx, actor.orgId, input.sourceCaseId, async (sourceOrgId) => {
    const source = await lockRenewalSource(tx, sourceOrgId, input.sourceCaseId);
    if (!source) return null;
    const block = await renewalBlock(tx, source);
    if (block) return { source, block };
    // 出租人成員與來源案件相同。來源案件沒有現任出租人是資料不一致，不悄悄改用呼叫者
    const lessor = await findActiveMemberIdentity(tx, source.id, 'lessor');
    if (!lessor) throw new Error(`續約的來源案件 ${source.id} 找不到出租人成員`);
    const contractId = (await getCase(tx, source.id))?.currentContractId;
    const contract = contractId ? await getContract(tx, contractId, 'share') : null;
    if (!contract) throw new Error(`續約的來源案件 ${source.id} 找不到目前的契約`);
    return { source, block: null, lessor, contract };
  });
  const source = checked?.source;
  const propertyId = source ? await renewalPropertyOf(tx, actor.orgId, source) : null;
  // 這個物件現在不是屋主自己出租（靠申請持有，是業者的角色）時，新案件不會是租賃自管，與「不是租賃自管的案件」同一個回應
  if (!source || !propertyId || !source.rentalUnitId || (await hostRoleOn(tx, source.rentalUnitId)) !== 'owner') return { kind: 'property_not_found' };
  if (checked.block) return { kind: 'refused', status: 409, message: checked.block.message, code: checked.block.code };
  // 共同承租人不在這裡加：送簽時才帶入續約案件（carryRenewalCoLessees，#1475），和承租人本人同一條規則
  return createCaseDraftFromProperty(
    tx,
    actor,
    { propertyId, caseKind: 'lease', renewal: { sourceCaseId: source.id, sourceOrgId: source.orgId, sourceContract: checked.contract, lessorPartyId: checked.lessor.partyId } },
    now,
  );
}

/** 業者從已接受的申請建立委託管理案件與合約草稿（MIL-212 資料段一，ADR-0029、ADR-0030 決議 1）。 */
export async function createManagementCaseDraft(tx: OrgTx, actor: DraftActor, input: { requestId: string }, at?: Date): Promise<DraftCreateResult> {
  const now = at ?? (await dbNow(tx));
  await assertClock(tx, 'case.create', now);
  // 委託案件來自申請，主辦組織是申請的業者那一方：沒有執業主體的組織沒有業者的角色（#855 丙段）
  const hostRole = actor.hasPracticeEntity ? 'practice' : 'owner';
  const practice = hostRole === 'practice' ? practiceFactsFor('management', await loadPracticeEligibility(tx, now)) : null;
  let created;
  try {
    created = await createEntrustmentCase(
      tx,
      { orgId: actor.orgId, hostRole, caseKind: 'management', requestId: input.requestId, mandataryPartyId: actor.partyId, practice },
      now,
    );
  } catch (error) {
    if (error instanceof CaseCreationBlocked) return blocked(error);
    throw error;
  }

  // 受託人（乙方）預設是建約的使用者，擬約時可以改成別的簽約代表
  const { rows } = await tx.query<{ display_name: string; email: string }>('SELECT display_name, email FROM control.parties WHERE id = $1', [actor.partyId]);
  const items = created.units.map((unit) => mandateItemFromProperty({ id: unit.propertyId, name: unit.name, address: unit.address, rentalUnitId: unit.rentalUnitId }));
  // 委託人的姓名是核對過的姓名（#1286）。委託標的的姓名不同或沒有時先空著，送簽前檢查會擋下
  const mandatorName = draftOwnerName(await resolveOwnerNameOfUnits(tx, created.units.map((u) => ({ rentalUnitId: u.rentalUnitId, label: u.name }))));
  // 平台帶入的欄位（受託人、管理人員、每個單位的建號與權利範圍）一開始就寫進草稿，之後每次存檔與送簽前都重新帶入
  const fields = applyPlatformManagementData(
    {
      ...(initialFieldsFor('management', {}) as ManagementContractFields),
      mandatorName,
      mandatorEmail: created.principal.email,
      mandataryName: rows[0]?.display_name ?? '',
      mandataryEmail: rows[0]?.email ?? '',
    },
    await loadManagementPlatformData(tx, input.requestId, items, null),
  );
  const contractId = await createContract(tx, { property_id: null, fields, contract_type: 'management', case_id: created.caseId }, now);
  await attachContract(tx, created.caseId, contractId, { actor: { partyId: actor.partyId }, now });
  await replaceMandateItems(tx, contractId, items);
  // 委託人的戶籍地址、通訊地址與聯絡電話只由委託人自己填：通知屋主去填（#252）。代辦申請的屋主沒有能登入的帳號，函式不通知
  await notifyMandatorToFillContact(tx, created.caseId);
  return { kind: 'created', contractId, caseId: created.caseId, caseKind: 'management' };
}

/** 經紀業者從已接受的委託租賃申請建立委託租賃案件與契約草稿（#855，ADR-0106 決議 1、ADR-0112 決議 10）。 */
export async function createLettingMandateCaseDraft(tx: OrgTx, actor: DraftActor, input: { requestId: string; rentalUnitId: string | null }, at?: Date): Promise<DraftCreateResult> {
  const now = at ?? (await dbNow(tx));
  await assertClock(tx, 'case.create', now);
  const hostRole = actor.hasPracticeEntity ? 'practice' : 'owner';
  const practice = hostRole === 'practice' ? practiceFactsFor('letting_mandate', await loadPracticeEligibility(tx, now)) : null;
  let created;
  try {
    created = await createEntrustmentCase(
      tx,
      { orgId: actor.orgId, hostRole, caseKind: 'letting_mandate', requestId: input.requestId, rentalUnitId: input.rentalUnitId, mandataryPartyId: actor.partyId, practice },
      now,
    );
  } catch (error) {
    if (error instanceof CaseCreationBlocked) return blocked(error);
    throw error;
  }

  const unit = created.units[0];
  const { rows } = await tx.query<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [actor.partyId]);
  const initial = initialFieldsFor('letting_mandate', {}) as LettingMandateContractFields;
  // 委託人與標的的所有權人是核對過的姓名（#1286）
  const mandatorName = draftOwnerName(await resolveOwnerNameOfUnits(tx, [{ rentalUnitId: unit.rentalUnitId, label: unit.name }]));
  const fields = applyLettingPlatformData(
    {
      ...initial,
      mandatorName,
      mandatorEmail: created.principal.email,
      mandataryEmail: rows[0]?.email ?? '',
      property: { ...initial.property, owners: mandatorName, address: unit.address },
    },
    await loadLettingPlatformData(tx, input.requestId, unit.rentalUnitId, null),
  );
  const contractId = await createContract(tx, { property_id: unit.propertyId, fields, contract_type: 'letting_mandate', case_id: created.caseId }, now);
  await attachContract(tx, created.caseId, contractId, { actor: { partyId: actor.partyId }, now });
  return { kind: 'created', contractId, caseId: created.caseId, caseKind: 'letting_mandate' };
}

/** 申請不存在、格式錯誤或不屬於呼叫者時的拒絕。格式錯誤的 ID 不進資料庫，回應與不存在相同。 */
export const sourceRequestInvalid = (): DraftCreateResult => ({ kind: 'refused', status: 409, message: SOURCE_REQUEST_INVALID_MESSAGE, code: SOURCE_REQUEST_INVALID_CODE });
