import { currentDocument, hasDocumentInSigning, isDocumentSending } from '@/lib/case-documents/repository';
import { NextRequest } from 'next/server';
import { authorize, authorizeIgnoringState } from '@/lib/authorize';
import { attachContract, caseHasContracts, dispatch, getCase, getCaseSourceRequestId } from '@/lib/case-store';
import { lockCase } from '@/lib/case-store/case-lock';
import { draftToPromote } from '@/lib/case-store/current-contract';
import {
  getContractCaseId,
  getContract,
  getContractRelations,
  lockCaseDrafts,
  saveDraft,
  setDraftSigningMethod,
} from '@/lib/contracts';
import { resolveAnnexInput } from '@/lib/contracts/equipment-annex';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { ownerNameOf, refreshOwnerName } from '@/lib/contracts/owner-name';
import { RENEWAL_SOURCE_UNAVAILABLE_CODE, RENEWAL_SOURCE_UNAVAILABLE_MESSAGE, renewalSourceLookup } from '@/lib/case-store/renewal';
import { lockedRenewalStart } from '@/lib/contracts/renewal-draft';
import { selfManagedLessorEmailOf } from '@/lib/contracts/self-managed-lessor';
import { keepBoundTemplate } from '@/lib/contracts/template-lock';
import { withCorrectedTenantEmail } from '@/lib/contracts/tenant-email';
import { withPlatformParties } from '@/lib/contracts/platform-parties';
import { lockedPartyRolesOf } from '@/lib/contract-locked-parties';
import { partyOf, withParty } from '@/lib/contract-types';
import { keepStoredSignatory } from '@/lib/contract-types/signatory';
import { loadContractRoutingFacts } from '@/lib/signature-routing/repository';
import { contractSubject, signing } from '@/lib/signing-module';
import { jsonOk, jsonError } from '@/lib/http';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { LETTING_CONTACT_ITEMS, mergeLettingDraft } from '@/lib/letting-mandate/draft';
import { mergeManagementDraft } from '@/lib/management-draft';
import { deleteDraftReleasingDiagram, discardLayoutDiagramFile, layoutDiagramIdOf } from '@/lib/lease-premises/layout-diagram';
import { getFileStore } from '@/lib/file-store';
import { parsePremisesMark } from '@/lib/premises-mark';
import { settlePremisesKey } from '@/lib/premises-mark/contract-draft';
import { premisesMarkInvalid } from '@/lib/premises-mark/invalid';
import { keepManagerIdentity, leaseFamilyContactInputError, normalizeLeaseFamilyContacts, settleSublesseeContact } from '@/lib/lease-party-contact/lease-family';
import { BROKER_CONTACT_IGNORED, contactIgnored, MANAGEMENT_MANAGER_CONTACT_IGNORED, type ManagerContactIgnored } from '@/lib/lease-party-contact/practitioner-contact';
import { MANAGEMENT_MANAGER_CONTACT_ITEMS } from '@/lib/management-notice-fields';
import { LESSEE_EMAIL_BLANK_KEYS, normalizePartyContact, partyContactInputError, partyContactProfileOf, settleLesseeContact } from '@/lib/lease-party-contact/terms';
import { buildingNoInputError, normalizeBuildingNo, normalizePremisesTerms, premisesProfileOf, premisesTermsInputError } from '@/lib/lease-premises/terms';
import { refreshManagementPlatformFields, withProxyMandatorContact } from '@/lib/management-platform';
import { inOrgTxAs, readInOrgTx, readJson } from '@/lib/org-route';
import { refreshPracticeFields, withAssignedPractitioner } from '@/lib/practice-platform-fields';
import { REVIEW_DELIVERY_FIELD_KEYS } from '@/lib/review-period';
import { evaluateRouting, routingInputError } from '@/lib/signature-routing';
import { changedSignatureFields, knownSignatureFieldKeys, signatureFieldsError } from '@/lib/signature-fields-check';
import { contractPdfRenderer } from '@/lib/contract-pdf';
import type { MandateItem } from '@/lib/mandate-schedule';
import type { OrgTx } from '@/lib/pg/with-tx';
import { contractPreviewPageCount, previewLayoutKey } from '@/lib/contracts/preview-pdf';
import { annexInputError } from '@/lib/master-lease-annex/input';
import { operatorRepairAnnexInputError } from '@/lib/master-lease-annex/operator-repair';
import { statusAnnexInputError, statusAnnexNoteMax } from '@/lib/status-annex';
import { tenantRepairAnnexInputError } from '@/lib/lease-notice/repair-annex';
import { usesAgreedTerms } from '@/lib/lease-notice/agreed-terms';
import { leaseNoticeTermsInputError, noticeTermsProfileOf } from '@/lib/lease-notice/terms';
import { rentDepositInputError } from '@/lib/lease-payment-terms/rent-deposit';
import { paymentTermsInputError, paymentTermsProfileOf } from '@/lib/lease-payment-terms/terms';
import { planPayeeAccount, withPayeeAccount } from '@/lib/contracts/payee-account';
import type { Contract, ContractFields, LeaseContractFields, LeaseFamilyTerms, SignatureField, SubleaseContractFields } from '@/lib/types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// 詳情頁一次取回合約本體、衍生鏈鄰居（前身／後繼）與簽署進度，關聯合約分頁不必再發一次請求。
// 簽署進度是 null 代表沒有簽署任務：草稿，或沒有回填的舊合約。
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const read = await readInOrgTx(async (tx) => {
    await authorize(tx, 'contract.read', { type: 'contract', id });
    const found = await getContract(tx, id);
    // 代辦申請的屋主填的三項（MIL-265）：草稿讀取時帶入，業者請屋主補填之後不必先存檔就看得到
    // 乙方在案件更正過 email 時也帶入更正後的（#1268），編輯畫面才和預覽、送簽的相同
    const contract =
      found && found.status === 'draft' && found.contract_type === 'management'
        ? await withPlatformParties(tx, { ...found, fields: await withProxyMandatorContact(tx, id, found.fields) })
        : found && (await withPlatformParties(tx, found));
    // 收款帳號（#1336）：讀得到完整帳號的身分（主辦組織與案件的當事人）才放回欄位，其他身分只有遮罩
    return contract ? { contract: await withPayeeAccount(tx, contract), relations: await getContractRelations(tx, contract) } : null;
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  // 簽署進度走簽署模組自己的交易，所以在 inOrgTx 外讀
  return jsonOk({
    data: read.value.contract,
    relations: read.value.relations,
    signing_progress: await signing.getProgress(contractSubject(id)),
  });
}

/** 存簽名框時要查頁碼的排版內容：和編輯器看的預覽同一份 PDF 的輸入。 */
interface PreviewLayout {
  draft: Contract;
  items: MandateItem[];
}

/** 交易外量好的頁數，key 是量的時候的排版內容。 */
interface MeasuredPages {
  key: string;
  pageCount: number | null;
}

/**
 * 最多量幾次頁數。正常只量一次；量的途中排版內容被改了才會再量。
 * 同一頁的一次欄位存檔最多改兩次排版內容（委託管理分欄位與委託範圍兩個請求），所以要三次才不會擋下自己這一頁的簽名框（#1536）。
 */
const MAX_MEASURE_ATTEMPTS = 3;

// 存檔（PUT）：回 200 `{ data: { id, start_date_reverted_to } }`。start_date_reverted_to 是續約草稿在到期前存檔、請求帶的起日被改回上一份迄日的次日時，
// 改回的那一天（YYYY-MM-DD）；沒被改回、請求沒帶起日、不是續約草稿時是 null（#1475）。
// 管理人員或經紀人已經改派、請求帶前一位的聯絡資料時不採用，data 多 manager_contact_ignored（lease-party-contact/practitioner-contact.ts），其他欄位照常存（#1492、#1665）。
// 請求帶的範本代號或版本和草稿現在綁的不同時不採用，data 多 template_binding_ignored（template-lock.ts），其他欄位照常存（#1492）。
export async function PUT(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const body = await readJson(request);
  // 簽名框的頁碼要對照 PDF 的頁數（#1521）。產 PDF 是 CPU 密集的工作，不得在鎖住這一列的交易內做（ADR-0012 決議 10）：
  // 交易內發現要查頁碼而還沒量過時，丟出例外讓交易回滾（什麼都不寫）；在交易外量頁數，再開一次交易從頭做，
  // 會影響頁數的內容（previewLayoutKey）和量的時候相同才用量到的頁數。簽名框、更新時間這類不影響頁數的改動不算。
  // 比對值含完整的收款帳號（#1336），只留在這次請求的記憶體，不得寫進紀錄、回應或錯誤訊息。
  // 中間被別人改過就重量；量了 MAX_MEASURE_ATTEMPTS 次仍對不上回 409
  let measured: MeasuredPages | null = null;
  for (let attempt = 0; ; attempt++) {
    const known = measured;
    try {
      return await inOrgTxAs((tx) =>
        saveDraftInTx(tx, id, body, (layout) => {
          if (known && known.key === previewLayoutKey(layout.draft, layout.items)) return known.pageCount;
          throw new PageCountNeeded(layout);
        }),
      );
    } catch (error) {
      // 交易已回滾，帳號表也還原
      if (error instanceof DraftNotWritten) return contractNotFound();
      if (!(error instanceof PageCountNeeded)) throw error;
      if (attempt >= MAX_MEASURE_ATTEMPTS) return jsonError(409, '合約內容剛被改動，請重新整理後再存一次', 'contract_changed');
      // 產不出來時（欄位還不足以排版）不查頁碼，其他檢查照做：編輯器那時也讀不到預覽，不會有人在上面放框
      const { draft, items } = error.layout;
      measured = { key: previewLayoutKey(draft, items), pageCount: await contractPreviewPageCount(draft, items).catch(() => null) };
    }
  }
}

/** 交易內要查頁碼、但這份排版內容還沒量過。丟出來讓交易回滾（什麼都不寫），由 PUT 在交易外量。 */
class PageCountNeeded extends Error {
  constructor(readonly layout: PreviewLayout) {
    super('需要先在交易外算出合約的頁數');
  }
}

/**
 * 收款帳號寫入之後，合約沒有寫到。丟出來讓整個交易回滾，由 PUT 回 404：
 * 只回傳 404 時交易照樣提交，會留下只改了帳號的資料（#1567）。合約已鎖住而且是草稿，正常不會發生。
 */
class DraftNotWritten extends Error {
  constructor() {
    super('草稿沒有寫入');
  }
}

/** 要查頁碼時呼叫：回這份排版內容量好的頁數（算不出來是 null）；還沒量過時丟出 PageCountNeeded。 */
type PageCountOf = (layout: PreviewLayout) => number | null;

async function saveDraftInTx(tx: OrgTx, id: string, body: unknown, pageCountOf: PageCountOf): Promise<Response> {
  await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
  // 鎖住這一列再讀：狀態檢查和寫入之間，送簽不能插進來
  const contract = await getContract(tx, id, 'update');
  if (!contract) return contractNotFound();
  if (contract.status !== 'draft') {
    return jsonError(409, '僅草稿可編輯；已送簽的合約請先撤回');
  }

  if (!isRecord(body)) return jsonError(400, '請求內容格式有誤');
  if (body.fields !== undefined && !isRecord(body.fields)) return jsonError(400, '合約欄位格式有誤');
  if (body.signature_fields !== undefined && !Array.isArray(body.signature_fields)) {
    return jsonError(400, '簽署區域格式有誤');
  }
  // 簽署方式（#785）：草稿的偏好，存在自己的欄位，不動 fields，所以不會清空交付日
  if (body.signing_method !== undefined && body.signing_method !== 'online' && body.signing_method !== 'paper') {
    return jsonError(400, '簽署方式格式有誤');
  }
  const routingError = routingInputError(isRecord(body.fields) ? body.fields.routing : undefined, contract.contract_type);
  if (routingError) return jsonError(400, routingError);
  // 現況確認附件隨草稿保存（MIL-71）。只檢查形狀，填沒填完由送簽前的必填檢核擋
  // 備註字數上限依合約綁定的範本：委託管理 v5 起 200 字（#1313），其餘 30 字
  const annexError = statusAnnexInputError(
    isRecord(body.fields) ? body.fields.statusAnnex : undefined,
    statusAnnexNoteMax(contract.contract_type, contract.fields as never),
  );
  if (annexError) return jsonError(400, annexError);
  // 包租契約書的附件一與附件三（#862）隨草稿保存。同樣只檢查形狀與長度，填沒填完由送簽前的檢核擋
  const conditionAnnexError = annexInputError('condition', isRecord(body.fields) ? body.fields.conditionAnnex : undefined);
  if (conditionAnnexError) return jsonError(400, conditionAnnexError);
  const repairAnnexError = annexInputError('repair', isRecord(body.fields) ? body.fields.repairAnnex : undefined);
  if (repairAnnexError) return jsonError(400, repairAnnexError);
  // 住宅轉租契約書 v5 的附件三（#1319）隨草稿保存。同樣只檢查形狀與長度，填沒填完由送簽前的檢查擋
  const operatorRepairError = contract.contract_type === 'sublease' ? operatorRepairAnnexInputError(isRecord(body.fields) ? body.fields.operatorRepairAnnex : undefined) : null;
  if (operatorRepairError) return jsonError(400, operatorRepairError);
  // 住宅租賃契約書 v7 的附件三（#1338）隨草稿保存。同樣只檢查形狀與長度，填沒填完由送簽前的檢查擋
  const tenantRepairError = contract.contract_type === 'lease' ? tenantRepairAnnexInputError(isRecord(body.fields) ? body.fields.tenantRepairAnnex : undefined) : null;
  if (tenantRepairError) return jsonError(400, tenantRepairError);
  // 包租 v5 以下與轉租 v4 以下的草稿存檔行為不變（#1316）：下面兩組欄位都不檢查，paymentTerms 丟掉，leaseTerms 原樣存但沒有用處。住宅租賃各版本都檢查
  const takesAgreedTerms = contract.contract_type === 'lease' || usesAgreedTerms(contract.contract_type, contract.fields);
  // 雙方約定事項（#1335、#1316）隨草稿保存。只檢查形狀與選項，選沒選完由送簽前的檢查擋
  const noticeProfile = takesAgreedTerms ? noticeTermsProfileOf(contract.contract_type) : null;
  const leaseTermsError = noticeProfile ? leaseNoticeTermsInputError(isRecord(body.fields) ? body.fields.leaseTerms : undefined, noticeProfile) : null;
  if (leaseTermsError) return jsonError(400, leaseTermsError);
  // 租金支付、費用與稅費（#1336、#1316）隨草稿保存。只檢查形狀、選項與長度，選沒選完由送簽前的檢查擋
  const paymentProfile = takesAgreedTerms ? paymentTermsProfileOf(contract.contract_type) : null;
  const paymentTermsError = paymentProfile ? paymentTermsInputError(isRecord(body.fields) ? body.fields.paymentTerms : undefined, paymentProfile) : null;
  if (paymentTermsError) return jsonError(400, paymentTermsError);
  // 租賃標的的契約項目與當事人的聯絡資料（#1337）隨草稿保存。只檢查形狀、選項與長度，填沒填完由送簽前的檢查擋
  const premisesProfile = premisesProfileOf(contract.contract_type, contract.fields);
  const partyProfile = partyContactProfileOf(contract.contract_type, contract.fields);
  const sent = isRecord(body.fields) ? body.fields : {};
  // 租金與押金（#1492）：由雙方約定的版本才檢查，更早的版本照舊存
  const agreed = usesAgreedTerms(contract.contract_type, contract.fields);
  const rentDepositError = agreed ? rentDepositInputError(sent) : null;
  if (rentDepositError) return jsonError(400, rentDepositError);
  // 面積最多兩位小數（#1492）：住宅租賃 v6 以下的存檔照舊，不限
  const areaRule = { anyDecimals: !agreed };
  const premisesError = premisesProfile ? (premisesTermsInputError(sent.premisesTerms, areaRule) ?? buildingNoInputError(sent.propertyBuildingNo)) : null;
  if (premisesError) return jsonError(400, premisesError);
  // 住宅租賃的聯絡資料在最上層；包租 v6、轉租 v5 起在 terms，另有包租業與管理人員的（#1317）
  const familyType = partyProfile?.at === 'terms' && (contract.contract_type === 'master_lease' || contract.contract_type === 'sublease') ? contract.contract_type : null;
  const contactError =
    partyProfile?.at === 'fields'
      ? (partyContactInputError(sent.partyA, 'party_a') ?? partyContactInputError(sent.partyB, 'party_b'))
      : familyType
        ? leaseFamilyContactInputError(familyType, sent.terms)
        : null;
  if (contactError) return jsonError(400, contactError);

  // 委託管理合約（MIL-212）：委託人由申請帶入、範本綁定由建立時決定、平台帶入的欄位只由伺服器端寫入，所以不是請求直接蓋在草稿上，
  // 而是經 mergeManagementDraft 只收白名單內的鍵，再由伺服器端重新帶入平台資料
  let fields: ContractFields;
  // 這次存檔因為換了承租人而清掉前一位的聯絡資料：回應告訴前端，前端必須重讀草稿，不得用舊內容再存（#1337）
  let lesseeContactCleared = false;
  // 管理人員或經紀人已經改派，請求帶的是前一位的聯絡資料，沒有採用（#1492、#1665）。前端同樣必須重讀草稿
  let managerContactIgnored: ManagerContactIgnored | null = null;
  if (contract.contract_type === 'management') {
    const items = await getMandateItems(tx, id);
    const base = (await withAssignedPractitioner(tx, contract)).fields;
    const merged = mergeManagementDraft(base, isRecord(body.fields) ? body.fields : {}, items.map((item) => item.propertyId));
    fields = await refreshManagementPlatformFields(tx, id, merged, items);
    if (contactIgnored(base.manager, sent.manager, MANAGEMENT_MANAGER_CONTACT_ITEMS)) managerContactIgnored = MANAGEMENT_MANAGER_CONTACT_IGNORED;
  } else if (contract.contract_type === 'letting_mandate') {
    const base = (await withAssignedPractitioner(tx, contract)).fields;
    fields = mergeLettingDraft(base, isRecord(body.fields) ? body.fields : {});
    if (contactIgnored(base.broker, sent.broker, LETTING_CONTACT_ITEMS)) managerContactIgnored = BROKER_CONTACT_IGNORED;
  } else {
    fields = { ...contract.fields, ...((body.fields as Partial<ContractFields> | undefined) ?? {}) } as ContractFields;
    // 位置格局示意圖的編號只由 POST、DELETE /api/contracts/[id]/layout-diagram 寫（#1337）：請求帶的值一律丟掉，保留存著的
    const storedDiagram = layoutDiagramIdOf(contract.fields);
    if (storedDiagram === undefined) delete (fields as unknown as Record<string, unknown>).layoutDiagramId;
    else (fields as unknown as Record<string, unknown>).layoutDiagramId = storedDiagram;
    // 承租人 Email 空白期間的記錄（原本的 Email、新填了哪幾項）只由伺服器寫：請求帶的值一律丟掉，保留存著的（#1337、#1492）
    for (const key of LESSEE_EMAIL_BLANK_KEYS) {
      const kept = (contract.fields as unknown as Record<string, unknown>)[key];
      if (kept === undefined) delete (fields as unknown as Record<string, unknown>)[key];
      else (fields as unknown as Record<string, unknown>)[key] = kept;
    }
    // 不收租金支付、費用與稅費的草稿（包租 v5 以下、轉租 v4 以下）：請求帶了也丟掉，完整帳號不得進合約欄位（#1336、#1316）
    if (!paymentProfile) delete (fields as unknown as Record<string, unknown>).paymentTerms;
    // 租賃標的的契約項目：不收的合約（包租 v5 以下、轉租 v4 以下）請求帶了也丟掉（#1317）
    if (!premisesProfile) {
      delete (fields as unknown as Record<string, unknown>).premisesTerms;
      delete (fields as unknown as Record<string, unknown>).propertyBuildingNo;
    }
    if (partyProfile?.at !== 'fields') {
      delete (fields as unknown as Record<string, unknown>).partyA;
      // 最上層的 partyB 是住宅租賃契約的承租人聯絡資料，沒有檢查就不能收：請求帶了丟掉，保留存著的值（包租與轉租的在 terms.partyB，#1317）
      const storedPartyB = (contract.fields as { partyB?: unknown }).partyB;
      if (storedPartyB === undefined) delete (fields as unknown as Record<string, unknown>).partyB;
      else (fields as unknown as Record<string, unknown>).partyB = storedPartyB;
    }
    if (premisesProfile) fields = withPremisesFields(fields, sent);
    if (familyType && 'terms' in sent) {
      // 底稿的管理人員和讀到的相同（#1670）：存著前一位時，照畫面填的資料才不會被當成改派前的舊內容
      const base = (await withAssignedPractitioner(tx, contract)).fields as SubleaseContractFields;
      const kept = keepManagerIdentity(base.terms, normalizeLeaseFamilyContacts(sent.terms as LeaseFamilyTerms | null));
      putGroup(fields as unknown as Record<string, unknown>, 'terms', kept.terms ?? null);
      managerContactIgnored = kept.ignored;
    }
    if (partyProfile?.at === 'fields' || familyType === 'sublease') {
      // 承租人的 Email 換成另一個才算換人。案件更正過 Email 不算換人（#1277）：存著的那一份和請求的都先帶入更正後的 Email 再比（#1337）
      const storedNow = (await withCorrectedTenantEmail(tx, contract)).fields;
      const requestedNow = (await withCorrectedTenantEmail(tx, { ...contract, fields } as Contract)).fields;
      // 轉租的在 terms.partyB（#1317）。包租契約的出租人由申請決定、乙方是業者自己，不會換人
      const settled =
        familyType === 'sublease'
          ? settleSublesseeContact(storedNow as SubleaseContractFields, requestedNow as SubleaseContractFields)
          : withLesseeContact(requestedNow as LeaseContractFields, sent, storedNow as LeaseContractFields);
      fields = settled.fields;
      lesseeContactCleared = settled.cleared;
    }
    // 業者那一方的簽署人姓名由平台依所選的簽署人帶入（#1287），請求裡的值一律丟掉
    fields = keepStoredSignatory(contract, fields);
    // 設備附件（#516、#517）：每一列必須是草稿原本就有的，或這個租賃單位現在能挑的動產。項目與提供者由伺服端決定
    if (isRecord(body.fields) && 'equipmentAnnex' in body.fields) {
      const annex = await resolveAnnexInput(tx, contract, body.fields.equipmentAnnex);
      if (!annex.ok) return jsonError(400, annex.error, annex.code);
      fields = { ...fields, equipmentAnnex: annex.rows } as ContractFields;
    }
    // 登記標示（#1481）：草稿上得修改，值經過和物件相同的形狀檢查，不認得的鍵丟掉。null 代表這份契約不記登記標示。
    // 沒傳這個鍵時保留草稿原本的值（改版前的草稿仍然沒有這個鍵）。存檔不動物件的登記標示。
    // 不帶登記標示的契約（包租 v5 以下、轉租 v4 以下）不收這個鍵
    if (isRecord(body.fields) && 'premises' in body.fields) {
      const record = fields as unknown as Record<string, unknown>;
      if (!premisesProfile || body.fields.premises === null) {
        delete record.premises;
      } else {
        const parsed = parsePremisesMark(body.fields.premises, areaRule);
        if (!parsed.ok) return premisesMarkInvalid(parsed);
        record.premises = parsed.value;
      }
    }
    // 空物件與沒有這個鍵視為同一件事（#1337）：兩種寫法互換不算內容改動
    if (premisesProfile) fields = settlePremisesKey(fields, contract.fields);
  }
  // 範本的代號與版本在建立草稿時定，所有合約類型都一樣（#1492）：請求帶的值一律丟掉，保留現在綁的；帶了不同的值時回應寫明原因
  const bound = keepBoundTemplate(contract.fields, fields, sent);
  fields = bound.fields;
  // 交付日只由 POST /api/contracts/[id]/review-delivery 寫在合約欄位（MIL-242），fields 裡帶同名的值一律丟掉
  for (const key of REVIEW_DELIVERY_FIELD_KEYS) delete (fields as unknown as Record<string, unknown>)[key];
  // 居間由平台依委託租賃案件判定（ADR-0106 決議 8），使用者傳的值一律丟掉
  const platformRouting = (contract.fields as { routing?: { brokerMediated: boolean } }).routing;
  const sentRouting = (fields as { routing?: { brokerMediated: boolean } }).routing;
  if (platformRouting && sentRouting) (fields as { routing?: { brokerMediated: boolean } }).routing = { ...sentRouting, brokerMediated: platformRouting.brokerMediated };
  // 權利範圍只由伺服器端在建立合約時帶入（MIL-226、#1317）：使用者傳的值一律丟掉，保留建立時算出的值
  if (premisesProfile) {
    const stored = (contract.fields as { rightsScope?: unknown }).rightsScope;
    if (stored === undefined) delete (fields as { rightsScope?: unknown }).rightsScope;
    else (fields as { rightsScope?: unknown }).rightsScope = stored;
  }
  // 由伺服器端帶入、不讓使用者改的欄位（MIL-211、MIL-212 畫面段甲）。使用者傳的值一律丟掉，保留建立時帶入的值：
  // - 出租人或委託人（甲方）：委託管理合約、來自申請的包租合約、租賃代管合約。判斷在 lockedPartyRolesOf，畫面端共用同一份。
  //   包租合約的出租人姓名與 email 是申請的委託人（屋主），簽署連結寄給這個 email，案件成員也是這個人，兩者必須一致。
  // - 轉租合約：包租合約的租期。轉租期間不得逾包租期間，使用者不能把它改寬
  const caseId = await getContractCaseId(tx, id);
  const routing = await loadContractRoutingFacts(tx, id);
  const hasSourceRequest = contract.contract_type === 'master_lease' && caseId ? (await getCaseSourceRequestId(tx, caseId)) !== null : false;
  const lockedRoles = lockedPartyRolesOf({ contractType: contract.contract_type, routing: routing.ok ? routing.facts : null, hasSourceRequest });
  for (const role of lockedRoles) {
    fields = withParty({ contract_type: contract.contract_type, fields }, role, partyOf(contract, role));
  }
  // 屋主自營租賃的出租人 Email（#1125）：建立時已帶入。Email 空白的既有草稿在存檔時補帶入，使用者已填的值不蓋掉
  if (contract.contract_type === 'lease' && caseId !== null && routing.ok && routing.facts.documentType === 'lease' && routing.facts.caseKind === 'lease' && routing.facts.businessType === 'self_managed') {
    const lessor = partyOf({ contract_type: contract.contract_type, fields }, 'party_a');
    if (!lessor.email.trim()) {
      const email = await selfManagedLessorEmailOf(tx, caseId);
      if (email) fields = withParty({ contract_type: contract.contract_type, fields }, 'party_a', { name: lessor.name, email });
    }
  }
  // 屋主那一方的姓名（#1286）：每次存檔重新帶入核對過的姓名，請求裡的值一律丟掉（取代 #1125「使用者已填的姓名不蓋掉」）。
  // 沒有可用的姓名時保留原本存的姓名，送簽前檢查會擋下
  fields = await refreshOwnerName(tx, contract, fields, ownerNameOf(contract));
  if (contract.contract_type === 'sublease') {
    const locked = fields as unknown as Record<string, unknown>;
    const stored = contract.fields as unknown as Record<string, unknown>;
    if (stored.masterLeaseStart && stored.masterLeaseEnd) {
      locked.masterLeaseStart = stored.masterLeaseStart;
      locked.masterLeaseEnd = stored.masterLeaseEnd;
    }
  }
  // 續約草稿在存檔當天（台灣日期）不晚於來源案件的租期迄日時，起日固定是迄日的次日（#1474）：請求裡的起日一律改回。存檔當天已超過迄日時起日得改
  // 回應的 start_date_reverted_to：請求的起日被改回時是改回的日期，給畫面提示屋主；沒被改回是 null（#1475）
  let startDateRevertedTo: string | null = null;
  if (contract.contract_type === 'lease' && caseId !== null) {
    // 續約草稿的上一件案件現在讀不到（它不再由這個組織經手，#1594）：起日的鎖沒有依據，整個存檔擋下，不當成一般新約
    const source = await renewalSourceLookup(tx, caseId);
    if (source.kind === 'unavailable') return jsonError(409, RENEWAL_SOURCE_UNAVAILABLE_MESSAGE, RENEWAL_SOURCE_UNAVAILABLE_CODE);
    const lockedStart = await lockedRenewalStart(tx, caseId);
    // 只在請求帶了起日（非空字串）、而且和鎖定的不同時才算「改回」。沒帶、空字串或 null 都是沒有填起日，存的是鎖定的起日，不提示
    const requested = isRecord(body.fields) ? body.fields.startDate : undefined;
    if (lockedStart && typeof requested === 'string' && requested !== '' && requested !== lockedStart) startDateRevertedTo = lockedStart;
    if (lockedStart) (fields as { startDate?: string }).startDate = lockedStart;
  }
  // 業者與執業人員的登記資料一律取自登錄，請求裡的值被覆蓋。委託管理合約在上面已帶入
  if (contract.contract_type !== 'management') fields = await refreshPracticeFields(tx, contract, fields);
  // 乙方在案件更正過 email 時帶入更正後的（#1268）
  fields = (await withCorrectedTenantEmail(tx, { ...contract, fields } as Contract)).fields;
  // 仲介成交：不動產說明書由這兩位當事人簽（經紀業條例第 23 條第 2 項、第 24 條第 1 項），送簽之後契約不能換成別人。
  // 更正 email 與帶入核對過的姓名是同一個人，所以存著的那一份也先帶入再比
  if (contract.contract_type === 'lease' && caseId !== null && disclosurePartiesChanged(contract.fields, fields as LeaseContractFields)) {
    const changed = disclosurePartiesChanged((await withPlatformParties(tx, contract)).fields, fields as LeaseContractFields);
    const disclosure = await currentDocument(tx, caseId, 'property_disclosure');
    // 不動產說明書送簽處理中，而且只是帶入：這四個欄位先保留存著的，下次存檔再帶入。寫進去會被資料庫當成換人擋下（0526），其他欄位就存不了（#1654）
    if (!changed && disclosure && (await isDocumentSending(tx, disclosure))) fields = { ...fields, ...disclosurePartiesOf(contract.fields) } as ContractFields;
    if (changed && disclosure?.status === 'signing') return jsonError(409, '不動產說明書還在簽署中，不能改出租人與承租人。請先撤回不動產說明書', 'disclosure_locked');
    if (changed && disclosure?.status === 'completed') return jsonError(409, '出租人與承租人已簽署不動產說明書，不能換人。要換人時請放棄案件，再重新擬約', 'disclosure_locked');
  }
  // 收款帳號（#1336）：完整帳號存進帳號表，合約欄位只留遮罩與版本號。先拿計畫（不寫東西），檢查都過了才 commit。
  // 量頁數的那份內容印完整帳號，和主辦組織讀 GET .../pdf 看到的相同
  const payee = paymentProfile ? await planPayeeAccount(tx, id, fields, contract.fields, isRecord(body.fields) && 'paymentTerms' in body.fields) : null;
  // 簽名框（#1521，ADR-0121 決議 4）：存檔的 API 自己檢查，不靠編輯器擋。沒帶時沿用存著的，不因舊框擋下欄位的存檔。
  // 帶了時只完整檢查這次新增或改過的框：和存著的完全相同的舊框落在已不存在的頁或席位上，由送簽前檢查列出（signature-fields-check.ts）
  if (Array.isArray(body.signature_fields)) {
    const sent = body.signature_fields as unknown[];
    const routed = evaluateRouting((fields as { routing?: unknown }).routing, contract.contract_type);
    const context = { seats: routed.ok ? routed.seats : null, contractType: contract.contract_type, stored: contract.signature_fields };
    // 先做不必知道頁數的檢查：不合格就不必產 PDF
    const invalid = signatureFieldsError(sent, { ...context, pageCount: null });
    if (invalid) return jsonError(400, invalid.message, invalid.code);
    // 頁數要照這次存檔之後的內容產出 PDF 才知道（和編輯器看的預覽同一份）。沒有新增或改過的框、或這種合約沒有預覽時不產
    if (changedSignatureFields(sent as SignatureField[], contract.signature_fields).length > 0 && contractPdfRenderer(contract.contract_type)) {
      const method = body.signing_method === 'online' || body.signing_method === 'paper' ? body.signing_method : contract.signing_method;
      const draft = await withPlatformParties(tx, { ...contract, fields: payee?.printed ?? fields, signing_method: method } as Contract);
      const pageCount = pageCountOf({ draft, items: await getMandateItems(tx, id) });
      const offPage = signatureFieldsError(sent, { ...context, pageCount });
      if (offPage) return jsonError(400, offPage.message, offPage.code);
    }
  }
  // 從這裡開始寫入：之後的失敗一律丟例外，不得回傳錯誤的回應，交易才會回滾
  await payee?.commit();
  // 只寫已知的欄位：請求多帶的鍵不進資料庫，沒動過的框也一樣（#1536）
  const signatureFields = Array.isArray(body.signature_fields) ? knownSignatureFieldKeys(body.signature_fields as SignatureField[]) : contract.signature_fields;
  if (!(await saveDraft(tx, id, { fields: payee?.stored ?? fields, signature_fields: signatureFields }))) throw new DraftNotWritten();
  if ((body.signing_method === 'online' || body.signing_method === 'paper') && body.signing_method !== contract.signing_method) {
    if (!(await setDraftSigningMethod(tx, id, body.signing_method))) throw new DraftNotWritten();
  }
  // lessee_contact_cleared 只在清過時帶（true）：伺服器分不出「舊內容再存一次」和「新承租人剛好同一個地址」，所以由前端重讀草稿，不在這裡猜（#1337）
  return jsonOk({ data: { id, start_date_reverted_to: startDateRevertedTo, ...(lesseeContactCleared ? { lessee_contact_cleared: true } : {}), ...(managerContactIgnored ? { manager_contact_ignored: managerContactIgnored } : {}), ...(bound.ignored ? { template_binding_ignored: bound.ignored } : {}) } });
}

/** 放進一組整理過的欄位。整理後是空的（沒有任何一項有值）就拿掉那個鍵，不存成空物件：空物件也會讓合約內容改動、清空審閱期的交付日（#1337）。 */
function putGroup(record: Record<string, unknown>, key: string, value: object | null): void {
  if (value === null || Object.keys(value).length === 0) delete record[key];
  else record[key] = value;
}

/** 草稿存檔時的租賃標的（#1337、#1317）：請求帶的契約項目與專有部分建號整理過（去掉 null 與空字串）再收。格式已先檢查過。 */
function withPremisesFields(fields: ContractFields, sent: Record<string, unknown>): ContractFields {
  const record = { ...fields } as unknown as Record<string, unknown>;
  if ('premisesTerms' in sent) putGroup(record, 'premisesTerms', isRecord(sent.premisesTerms) ? normalizePremisesTerms(sent.premisesTerms) : null);
  if ('propertyBuildingNo' in sent) {
    const buildingNo = normalizeBuildingNo(sent.propertyBuildingNo);
    if (buildingNo === undefined) delete record.propertyBuildingNo;
    else record.propertyBuildingNo = buildingNo;
  }
  return record as unknown as ContractFields;
}

/**
 * 住宅租賃契約草稿存檔時的當事人聯絡資料（#1337）：請求帶的值整理過（去掉 null 與空字串）再收；
 * 承租人聯絡資料跟著是不是同一位承租人處理（settleLesseeContact：Email 變空白記下原本的 Email、換成另一位時逐項清掉前一位的資料）。格式已先檢查過。
 * `cleared` 是這次有沒有因為換人清掉前一位的資料。
 */
function withLesseeContact(fields: LeaseContractFields, sent: Record<string, unknown>, stored: LeaseContractFields): { fields: LeaseContractFields; cleared: boolean } {
  const next: LeaseContractFields = { ...fields };
  for (const key of ['partyA', 'partyB'] as const) {
    if (key in sent) putGroup(next as unknown as Record<string, unknown>, key, isRecord(sent[key]) ? normalizePartyContact(sent[key]) : null);
  }
  return settleLesseeContact(stored, next);
}

/** 簽說明書的兩位當事人有沒有換。 */
function disclosurePartiesChanged(before: LeaseContractFields, after: LeaseContractFields): boolean {
  return JSON.stringify(disclosurePartiesOf(before)) !== JSON.stringify(disclosurePartiesOf(after));
}

/**
 * 簽不動產說明書的兩位當事人。這四個欄位寫在三處，改一處必須改另外兩處：這裡、送簽的 readSigners（src/lib/case-documents/property-disclosure.ts）、
 * 資料庫的 org.contracts_disclosure_sending_guard（migration 0526）。
 */
const disclosurePartiesOf = ({ landlordName, landlordEmail, tenantName, tenantEmail }: LeaseContractFields) => ({ landlordName, landlordEmail, tenantName, tenantEmail });

export async function DELETE(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  // 位置格局示意圖（#1337）：刪草稿之後沒有別的契約引用才刪圖的資料列，檔案在提交之後刪
  const released: { objectKey: string | null } = { objectKey: null };
  // 歷程隨合約保存，草稿刪除時一併移除；合約、歷程、稽核事件同交易
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    const caseId = await getContractCaseId(tx, id);
    // 先鎖住契約再看文件的狀態：不動產說明書正在寫回送簽的結果時等它提交，才看得到它已在簽署中（#1654）
    // 同一件案件的草稿一起鎖：刪掉目前的那一份之後要改指向另一份草稿，那一份不能同時被刪掉或送簽（#1276）
    await lockCaseDrafts(tx, id);
    // 在寫任何東西之前鎖住案件（合約、案件、稽核鏈的順序）：放棄案件同時進行時依序執行，不互等。等到鎖時案件已放棄，回應和沒有權限相同
    if (caseId) {
      await lockCase(tx, caseId);
      if ((await getCase(tx, caseId))?.state === 'aborted') return contractNotFound();
    }
    // 其他文件還在簽署中時，刪掉契約草稿會讓它們沒有人能撤回
    if (caseId && (await hasDocumentInSigning(tx, caseId))) return jsonError(409, '還有文件在簽署中，請先撤回，再刪除草稿', 'document_in_signing');
    // 鎖住契約、讀圖的編號、刪草稿、釋放圖：和換圖並行測試共用同一個函式（deleteDraftReleasingDiagram）
    const { result, releasedObjectKey } = await deleteDraftReleasingDiagram(tx, id);
    if (result === 'not_found') return contractNotFound();
    if (result === 'not_draft') return jsonError(409, '僅草稿可刪除');
    if (result === 'has_co_owner_consent') return jsonError(409, '這份合約已上傳共有人同意書，不能刪除', 'has_co_owner_consent');
    released.objectKey = releasedObjectKey;
    // 草稿刪除後，案件下已經沒有任何合約（沒有撤回或拒簽留下的舊合約）時，放棄這個 draft 案件，不留下空的草稿案件。
    // 還有舊合約的案件保留：使用者可以再複製舊合約為新草稿
    if (caseId && !(await caseHasContracts(tx, caseId))) {
      await dispatch(tx, caseId, { type: 'abandon' }, { actor: { partyId: rc.partyId } });
    } else if (caseId) {
      const next = await draftToPromote(tx, caseId);
      if (next) await attachContract(tx, caseId, next, { actor: { partyId: rc.partyId }, derivedFrom: (await getContract(tx, next))?.derived_from ?? null });
    }
    return jsonOk({ data: { id } });
  });
  if (response.status === 200) await discardLayoutDiagramFile(getFileStore('general'), released.objectKey);
  return response;
}
