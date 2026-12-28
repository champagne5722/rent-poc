import { currentDocument } from '../case-documents/repository';
import { readConsentProgress, subleaseConsentSendBlock, type ConsentProgress } from '../case-documents/sublease-consent';
import { caseTermOverlap, isBrokeredCase } from '../case-store';
import { sendContractConflict, type SendContractConflict, type SendContractConflictCode } from '../case-store/current-contract';
import { termOverlapRefusal, type CaseTermOverlap } from '../case-term-overlap';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { extraTermsNotice, type ExtraTermsNotice } from '../lease-notice/prohibited-points';
import { contractPdfRenderer } from '../contract-pdf';
import { contractTypeDefinition, missingFieldsForSendOf } from '../contract-types';
import { SIGNING_METHOD_TEXT } from '../labels/paper-signing-labels';
import { MANDATOR_PENDING_LABELS, mandatorPendingMessage } from '../management-notice-fields';
import { recordedMandatorChoice, withoutUnrecordedMandatorTicks } from '../mandator-notice-choice';
import type { MandateItem } from '../mandate-schedule';
import { getMandateItems } from '../mandate-schedule/repository';
import { usesConditionAnnex } from '../master-lease-clauses';
import { HOST_REFUSALS } from '../paper-signing/host';
import { paperHostRoleOf, paperHostRoleOfFacts } from '../paper-signing/host-role';
import type { PdfPageMap } from '../pdf-layout';
import type { OrgTx } from '../pg/with-tx';
import { refreshPracticeFields } from '../practice-platform-fields';
import { getPracticeRegistry } from '../practice-registry';
import { loadSendInputs, prepareContractSend, type PreparedContractSend, type SendInputs } from '../practitioner-assignment/send';
import {
  renewalLesseeCheck,
  renewalSourceLesseeUnclearMessage,
  renewalSourceLookup,
  RENEWAL_SOURCE_UNAVAILABLE_CODE,
  RENEWAL_SOURCE_UNAVAILABLE_MESSAGE,
  RENEWAL_LESSEE_CHANGED_CODE,
  RENEWAL_LESSEE_CHANGED_MESSAGE,
  RENEWAL_SOURCE_LESSEE_UNCLEAR_CODE,
  type RenewalLesseeCheck,
} from '../case-store/renewal';
import { dbNow } from '../pg/clock';
import { isCalendarDate, taipeiDateOf } from '../review-period';
import type { SendBlockCode, SendBlockReason, SendNotice } from '../send-preconditions';
import type { SigningMethod } from '../signing-module/provider';
import { needsStatusAnnexPages } from '../status-annex/server';
import type { Contract, ContractFields, LeasePremisesFields, ManagementContractFields } from '../types';
import { evaluateRouting, routeSignatures } from '../signature-routing';
import { seatsOffSignaturePage } from '../signing';
import { storedSignatureFieldProblems } from '../signature-fields-check';
import { refreshOwnerName, resolveContractOwnerName, type OwnerNameCode, type OwnerNameResolution } from './owner-name';
import { RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE } from '../lease-premises/terms';
import { PAYMENT_TERM_LABELS } from '../lease-payment-terms/terms';
import { payeeAccountMissing, withPayeeAccount } from './payee-account';
import { contractPreviewPageMap } from './preview-pdf';
import { RENEWAL_START_RULES, renewalStartIssue, type RenewalStartIssue, type RenewalStartIssueCode } from './renewal-draft';
import { getContractCaseId } from './repository';
import { withCorrectedTenantEmail } from './tenant-email';

// 送簽前檢查（#1116）：送簽 API（POST /api/contracts/[id]/send）與唯讀的檢查 API（GET /api/contracts/[id]/send-check）
// 共用的同一份判斷。擋下送簽的條件只寫在這裡（與這裡呼叫的檢查函式），送簽不另寫一份。
//
// 分兩步，讓交易內只做資料庫讀取（ADR-0012 決議 10）：
// 1. `loadSendFacts(tx, contract)` 在交易內讀判斷要的事實。
// 2. `evaluateContractSend(facts, requested, now)` 在交易外判斷：產 PDF 算附件頁頁碼、查執業人員登錄。
//
// 結果是「擋下」的清單，順序就是送簽 API 回應的優先順序（沿用送簽原本的檢查順序）：
// 送簽 API 回第一個擋下的狀態碼與訊息（回應形狀不變）；檢查 API 把全部擋下攤平成原因清單，不在第一項就停。
// 只有兩種情況提早結束：不是草稿、合約類型不支援送簽。這兩種之後的檢查沒有意義。
//
// 簽署方式還沒選時（#1137）一律擋下：第一項是「選簽署方式」，其他只列線上與紙本都有的項目。

/** 送簽前檢查的原因碼。送簽前檢查（send-preconditions）的碼原樣沿用，另加合約層的檢查。 */
export type SendCheckCode =
  | SendBlockCode
  | 'not_draft'
  // 不是案件目前的那一份，或同一件案件另有合約在簽署中或已簽完（#1276）
  | SendContractConflictCode
  | 'type_not_supported'
  | 'signing_method_required'
  | 'disclosure_required'
  | 'fields_missing'
  | 'mandator_contact_required'
  | 'term_overlap'
  | 'routing_invalid'
  | 'signers_invalid'
  | 'paper_not_supported'
  | 'paper_no_counterparty'
  | 'consent_not_sendable'
  | RenewalStartIssueCode
  | typeof RENEWAL_LESSEE_CHANGED_CODE
  | typeof RENEWAL_SOURCE_UNAVAILABLE_CODE
  | typeof RENEWAL_SOURCE_LESSEE_UNCLEAR_CODE
  // 存著的簽名框落在不存在的頁上、或簽署人不是這份合約的席位（#1521）。只有線上擋
  | 'signature_field_off_page'
  | 'signature_field_unknown_seat'
  // 席位有簽名框，但簽名頁上沒有（#1492）。只有由雙方約定的範本版本、線上簽署才擋
  | 'signature_page_field_missing'
  | OwnerNameCode;

/** 一項擋下送簽的原因。`code` 穩定，畫面依它決定連到哪裡；`message` 是給使用者看的說明。 */
export interface SendCheckReason extends Omit<SendBlockReason, 'code'> {
  code: SendCheckCode;
  /** 缺漏的欄位名稱，只在 `fields_missing` 與 `mandator_contact_required` 出現。 */
  field?: string;
  /** 要去看的另一份合約，只在 `not_current_contract` 與 `other_contract_open` 出現（#1276）。 */
  contractId?: string;
}

/** 送簽 API 擋下時的回應（形狀沿用 #1116 之前的送簽 route）。 */
export type SendBlockResponse =
  | { kind: 'refused'; status: number; message: string; extra?: Record<string, string | number | boolean> }
  | { kind: 'reasons'; status: number; error: string; reasons: unknown };

/** 一個擋下：送簽 API 的回應與檢查 API 的原因清單。兩者出自同一個判斷。 */
export interface SendBlock {
  response: SendBlockResponse;
  reasons: SendCheckReason[];
}

/** 判斷要讀的事實，在同一個交易內取得。 */
export interface SendFacts {
  contract: Contract;
  inputs: SendInputs;
  mandateItems?: MandateItem[];
  caseId: string | null;
  /** 不能送簽這一份、要看同一件案件另一份合約的原因（#1276）。沒有案件或能送時是 null。 */
  contractConflict: SendContractConflict | null;
  /** 仲介成交的租約，不動產說明書還沒完成。 */
  disclosurePending: boolean;
  /** 和已經佔著期間的案件重疊的那一段（#1605）。沒有重疊、沒有期間或沒有案件時是 null。 */
  termOverlap: CaseTermOverlap | null;
  /** 案件的附件二有沒有在簽或正在送（包租用）。不是包租或沒有案件時是 null。 */
  consentProgress: ConsentProgress | null;
  /** 契約上屋主那一方的姓名（#1286）。甲方不是屋主（轉租）時是 null，不檢查。 */
  ownerName: OwnerNameResolution | null;
  /**
   * 租金收款帳號放回完整帳號之後的合約（#1336）。送簽時印進 PDF 的就是它（send.ts），產 PDF 算頁數與附件頁位置、帳號缺列的檢查（payeeAccountMissing）也讀它，三者是同一份。
   * 不帶時用 `contract`。只讀用，不得寫回草稿。
   */
  previewContract?: Contract;
  /** 續約契約的事實（#1475）。不是續約案件的租賃契約、其他合約類型是 null 或不帶。 */
  renewal?: RenewalSendFacts | null;
}

/**
 * 續約契約送簽前要比對的事實。
 * `sourceUnavailable`：這件案件是續約案件，但上一件案件現在讀不到（它不再由這個組織經手，#1594）。沒有東西能比對，送簽一律擋下。
 */
export type RenewalSendFacts =
  | { sourceUnavailable: true }
  | {
      /** 來源案件的租期迄日。沒有時是 null，不判起日。 */
      sourceTermEnd: string | null;
      /** 送簽當天：資料庫的現在換成台灣日期，和起日鎖的「存檔當天」同一個來源（lockedRenewalStart）。 */
      sendDay: string;
      /** 承租人和來源案件相同嗎：same、changed（人數或身分不同），或 source_unclear（來源案件的有效承租人不是剛好一位）。 */
      lessee: RenewalLesseeCheck;
    };

export type SendEvaluation =
  | { ok: true; method: SigningMethod; prepared: Extract<PreparedContractSend, { ok: true }>; facts: SendFacts }
  | { ok: false; blocks: SendBlock[] };

const NOT_DRAFT_MESSAGE = '僅草稿可送簽';

/** 不是草稿的擋下。送簽在鎖定草稿時也用它（讀取之後被別人送出的最後防線）。 */
export const NOT_DRAFT_BLOCK: SendBlock = {
  response: { kind: 'refused', status: 409, message: NOT_DRAFT_MESSAGE, extra: { code: 'not_draft' } },
  reasons: [{ code: 'not_draft', message: NOT_DRAFT_MESSAGE }],
};

/**
 * 簽署方式還沒選的擋下（#1137）。送簽在鎖定草稿時也用它，所以這時送簽不寫任何東西。
 * 畫面的本機判斷（contract-draft/send-blockers.ts）用同一項原因。
 */
export const SIGNING_METHOD_REQUIRED_BLOCK: SendBlock = {
  response: { kind: 'refused', status: 400, message: '請先選簽署方式', extra: { code: 'signing_method_required' } },
  reasons: [{ code: 'signing_method_required', message: SIGNING_METHOD_TEXT.required }],
};

const refusedBlock = (status: number, message: string, code: SendCheckCode, reasons?: SendCheckReason[]): SendBlock => ({
  response: { kind: 'refused', status, message, extra: { code } },
  reasons: reasons ?? [{ code, message }],
});

function termOf(contract: Contract): [unknown, unknown] | null {
  switch (contract.contract_type) {
    case 'master_lease':
    case 'lease':
    case 'sublease':
      return [contract.fields.startDate, contract.fields.endDate];
    case 'management':
    case 'letting_mandate':
      return [contract.fields.termStart, contract.fields.termEnd];
    default:
      return null;
  }
}

/** 交易內讀判斷要的事實。只讀，不寫資料。 */
export async function loadSendFacts(tx: OrgTx, contract: Contract): Promise<SendFacts> {
  const caseId = await getContractCaseId(tx, contract.id);
  const mandateItems = contract.contract_type === 'management' ? await getMandateItems(tx, contract.id) : undefined;
  // 仲介成交的租約：不動產說明書完成之後，契約書才得送簽（ADR-0112 決議 6，經紀業條例第 24 條第 1 項）
  const disclosurePending =
    contract.contract_type === 'lease' && caseId !== null && (await isBrokeredCase(tx, caseId)) && (await currentDocument(tx, caseId, 'property_disclosure'))?.status !== 'completed';
  // 期間不得和已經佔著期間的案件重疊，跨組織也算：同一種委託或包租、租約與包租、兩份租約、兩份轉租（含整戶與分租單位）。規則在 migration 0514
  const term = termOf(contract);
  // 迄日早於起日時不查（期間組不出來，資料庫會報錯）：缺漏檢查已擋下（#1475）
  const termOverlap = term && caseId !== null && isCalendarDate(term[0]) && isCalendarDate(term[1]) && (term[0] as string) <= (term[1] as string) ? await caseTermOverlap(tx, caseId, { start: term[0] as string, end: term[1] as string }) : null;
  const consentProgress = contract.contract_type === 'master_lease' && caseId !== null ? await readConsentProgress(tx, caseId) : null;
  const contractConflict = caseId === null ? null : await sendContractConflict(tx, caseId, contract.id);
  const ownerName = await resolveContractOwnerName(tx, contract);
  const renewal = contract.contract_type === 'lease' && caseId !== null ? await loadRenewalSendFacts(tx, caseId, contract.fields.tenantEmail) : null;
  return { contract, inputs: await loadSendInputs(tx, contract.id), mandateItems, caseId, contractConflict, disclosurePending, termOverlap, consentProgress, ownerName, renewal, previewContract: await withPayeeAccount(tx, contract) };
}

/** 續約案件的租賃契約才有：來源案件的迄日、送簽當天、承租人比對的結果。不是續約案件回 null。 */
async function loadRenewalSendFacts(tx: OrgTx, caseId: string, tenantEmail: string): Promise<RenewalSendFacts | null> {
  const found = await renewalSourceLookup(tx, caseId);
  if (found.kind === 'not_renewal') return null;
  // 上一件案件現在讀不到（它不再由這個組織經手，#1594）：起日與承租人都無從核對，送簽擋下，不當成一般新約
  if (found.kind === 'unavailable') return { sourceUnavailable: true };
  const source = found.source;
  return {
    sourceTermEnd: source.termEnd,
    sendDay: taipeiDateOf(await dbNow(tx)),
    lessee: await renewalLesseeCheck(tx, { caseId, sourceCaseId: source.sourceCaseId, tenantEmail }),
  };
}

/** 續約起日擋下時的說明。允許的範圍由 renewalStartIssue 算，這裡只組句子。 */
const RENEWAL_START_MESSAGE: Record<RenewalStartIssueCode, (issue: RenewalStartIssue, termEnd: string) => string> = {
  renewal_term_overlaps: (i, end) => `續約的租期起日必須晚於上一份的租期迄日 ${end}，最早是 ${i.earliest}`,
  renewal_term_gap: (i) => `上一份租期屆滿前送簽的續約，租期起日必須是 ${i.earliest}（上一份迄日的次日）`,
  renewal_start_too_late: (i) => `上一份租期屆滿後才送簽的續約，租期起日得選 ${i.earliest} 到 ${i.latest}（送簽後 ${RENEWAL_START_RULES.lateStartMaxDaysAfterSend} 日內）`,
};

/** 不是案件目前的那一份，或另有合約在簽署中或已簽完（#1276）。送簽的最後防線（send-content.ts）用同一份判斷。 */
function contractConflictBlock({ code, message, contractId }: SendContractConflict): SendBlock {
  return {
    response: { kind: 'refused', status: 409, message, extra: { code, ...(contractId ? { contract_id: contractId } : {}) } },
    reasons: [{ code, message, ...(contractId ? { contractId } : {}) }],
  };
}

/** 續約契約的擋下（#1475）：起日和上一份的租期、承租人和上一份相同。 */
function renewalBlocks(contract: Contract, renewal: RenewalSendFacts): SendBlock[] {
  if ('sourceUnavailable' in renewal) return [refusedBlock(409, RENEWAL_SOURCE_UNAVAILABLE_MESSAGE, RENEWAL_SOURCE_UNAVAILABLE_CODE)];
  const blocks: SendBlock[] = [];
  const startDate = contract.contract_type === 'lease' ? contract.fields.startDate : '';
  const issue = renewalStartIssue({ startDate, sourceTermEnd: renewal.sourceTermEnd, sendDay: renewal.sendDay });
  if (issue) blocks.push(refusedBlock(409, RENEWAL_START_MESSAGE[issue.code](issue, renewal.sourceTermEnd ?? ''), issue.code));
  if (renewal.lessee.kind === 'changed') blocks.push(refusedBlock(409, RENEWAL_LESSEE_CHANGED_MESSAGE, RENEWAL_LESSEE_CHANGED_CODE));
  if (renewal.lessee.kind === 'source_unclear') blocks.push(refusedBlock(409, renewalSourceLesseeUnclearMessage(renewal.lessee.count), RENEWAL_SOURCE_LESSEE_UNCLEAR_CODE));
  return blocks;
}

/**
 * 送簽前重新帶入的欄位：平台的欄位（業者與執業人員的登記資料）、乙方在案件更正過的 email（#1268），
 * 與屋主那一方核對過的姓名（#1286，既有草稿也因此更正）。送簽 API 與唯讀的檢查共用。
 */
export async function refreshFieldsForSend(tx: OrgTx, contract: Contract): Promise<ContractFields> {
  const fields = await refreshOwnerName(tx, contract, await refreshPracticeFields(tx, contract, (await withCorrectedTenantEmail(tx, contract)).fields));
  if (contract.contract_type !== 'management') return fields;
  // 舊草稿裡業者代勾的委託人電子通知同意不印進契約（#1321）。拿掉後內容有變，交付日照現在的規則清空
  return withoutStaleMandatorChoice(tx, contract.id, withoutUnrecordedMandatorTicks(fields as ManagementContractFields));
}

/**
 * 選擇紀錄的人已不是案件目前有效的委託人時拿掉，當作還沒選（#1321）。正常路徑由 case_members 的觸發器清掉（migration 0462），
 * 這裡是送簽前的第二道防線。資料庫放行拿掉這種紀錄。
 */
async function withoutStaleMandatorChoice(tx: OrgTx, contractId: string, fields: ManagementContractFields): Promise<ContractFields> {
  const choice = recordedMandatorChoice(fields);
  if (!choice) return fields;
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM org.contracts c JOIN org.case_members m ON m.org_id = c.org_id AND m.case_id = c.case_id
                     WHERE c.id = $1 AND m.party_id = $2 AND m.relation = 'mandator' AND m.valid_period @> now()) AS ok`,
    [contractId, choice.partyId],
  );
  if (rows[0]?.ok) return fields;
  const { mandator: _stale, ...notice } = fields.managementTerms?.electronicNotice ?? {};
  void _stale;
  return { ...fields, managementTerms: { ...fields.managementTerms, electronicNotice: notice } };
}

/**
 * 唯讀的檢查要看「送簽當下」的合約：送簽前會重新帶入欄位（refreshFieldsForSend），內容有變時資料庫清空審閱期的交付日（MIL-242）。
 * 這裡只在記憶體套用同樣的改動，不寫資料庫。送簽 API 則真的寫入後再讀（send.ts）。
 */
export async function contractAsSent(tx: OrgTx, contract: Contract): Promise<Contract> {
  if (contract.status !== 'draft') return contract;
  const fields = await refreshFieldsForSend(tx, contract);
  if (JSON.stringify(fields) === JSON.stringify(contract.fields)) return contract;
  return { ...contract, fields, review_delivered_on: null } as Contract;
}

/**
 * 欄位缺漏：一個欄位一項原因。委託人的聯絡資料只由委託人自己填，另給原因碼，畫面提示「請委託人填寫」（MIL-212 資料段二）。
 * 電子通知的同意也只由委託人本人選，同一個原因碼，說明寫「正在等委託人選擇」（#1321）。
 */
function fieldsBlock(contract: Contract, missing: string[]): SendBlock {
  const mandator = (label: string) => contract.contract_type === 'management' && MANDATOR_PENDING_LABELS.includes(label);
  const needsMandator = missing.some(mandator);
  return refusedBlock(
    400,
    `請先完成欄位：${missing.join('、')}`,
    needsMandator ? 'mandator_contact_required' : 'fields_missing',
    missing.map((label) =>
      mandator(label) ? { code: 'mandator_contact_required', message: mandatorPendingMessage(label), field: label } : { code: 'fields_missing', message: `${label}還沒填`, field: label },
    ),
  );
}

/**
 * 這一次送簽用哪一種方式。草稿還沒選時是 null，請求帶了方式也一樣：要先在草稿選（#1137）。
 * 選過之後，請求有指定時用指定的，沒有時用草稿的選擇（#951）。
 */
export const effectiveSendMethod = (contract: Pick<Contract, 'signing_method'>, requested: SigningMethod | null): SigningMethod | null =>
  contract.signing_method ? (requested ?? contract.signing_method) : null;

/**
 * 判斷這份合約能不能送簽，列出全部擋下。
 * @param requested 請求指定的簽署方式，沒有指定是 null。實際用哪一種見 effectiveSendMethod。
 * @param now 判定時點（審閱期、證書效期）。呼叫端傳入，送簽是送簽當下，不在這裡讀時鐘。
 */
export async function evaluateContractSend(facts: SendFacts, requested: SigningMethod | null, now: Date): Promise<SendEvaluation> {
  const { contract } = facts;
  if (contract.status !== 'draft') return { ok: false, blocks: [NOT_DRAFT_BLOCK] };
  // PDF 與必填欄位都依合約類型
  if (!contractPdfRenderer(contract.contract_type) || !contractTypeDefinition(contract.contract_type).sendSupported) {
    const message = '這個合約類型尚未支援送簽';
    return { ok: false, blocks: [refusedBlock(400, message, 'type_not_supported')] };
  }
  // 必填欄位依簽署方式：包租契約書範本 v5 起，立約日只有紙本要填（#1315）
  // 收款帳號（#1336）：欄位有遮罩而帳號表沒有那一列時，和沒填帳號一樣擋下。送簽前檢查的呼叫端都在主辦組織的交易內讀事實（loadSendFacts），讀得到帳號列
  const accountMissing = payeeAccountMissing(facts.previewContract ?? contract);
  const missingFor = (signingMethod: SigningMethod | undefined) => {
    const missing = missingFieldsForSendOf(contract, { ...(facts.mandateItems ? { mandateItems: facts.mandateItems } : {}), signingMethod });
    return accountMissing && !missing.includes(PAYMENT_TERM_LABELS.transferAccount) ? [...missing, PAYMENT_TERM_LABELS.transferAccount] : missing;
  };
  const method = effectiveSendMethod(contract, requested);
  const pages = await pdfPagesOf(facts, method, missingFor(method ?? 'online'));
  if (method) return evaluateWithMethod(facts, method, now, missingFor(method), pages);

  // 還沒選：兩種方式各判斷一次，只留兩邊都有的原因。哪些項目只屬於一種方式由判斷本身決定，這裡不另列清單
  const online = await evaluateWithMethod(facts, 'online', now, missingFor('online'), pages);
  const paper = await evaluateWithMethod(facts, 'paper', now, missingFor('paper'), pages);
  return { ok: false, blocks: [SIGNING_METHOD_REQUIRED_BLOCK, ...commonBlocks(online, paper)] };
}

/** 兩個結果都有的原因，順序與回應照第一個結果。擋下的原因全部只屬於其中一種時，整個擋下不列。 */
function commonBlocks(first: SendEvaluation, second: SendEvaluation): SendBlock[] {
  if (first.ok || second.ok) return [];
  const keyOf = (r: SendCheckReason) => JSON.stringify([r.code, r.message, r.field, r.seatRuleId]);
  const others = new Set(second.blocks.flatMap((b) => b.reasons).map(keyOf));
  return first.blocks.map((b) => ({ ...b, reasons: b.reasons.filter((r) => others.has(keyOf(r))) })).filter((b) => b.reasons.length > 0);
}

/** 兩項檢查要從 PDF 知道的事。不必檢查或算不出來時是 undefined 與 null。 */
interface PdfPages {
  /** 現況確認附件頁在哪一頁（MIL-71）。 */
  annex: PdfPageMap | undefined;
  /** 線上簽署的 PDF 有幾頁，用來找落在不存在的頁上的簽名框（#1521）。 */
  fieldPages: number | null;
  /** 線上簽署的 PDF 的簽名頁在哪一頁，從 0 起（#1492）。和 fieldPages 同時有值。 */
  signaturePage: number | null;
}

/**
 * 附件頁的檢查與簽名框頁碼的檢查看同一份 PDF，所以只產一次（#1536）。兩項都不必檢查時不產。
 * 印完整的收款帳號（previewContract，#1336），和送簽的 PDF 相同，頁數與附件頁的位置才對得上。
 * 簽名框只給線上簽署用，紙本不查頁碼。還沒選簽署方式時用線上的版面，和簽署區域編輯器看的預覽相同。
 * 欄位還沒填完時 PDF 可能產不出來，那時跳過這兩項檢查（缺漏已列出）；欄位填完還產不出來是程式錯誤，照常丟出。
 */
async function pdfPagesOf({ contract, previewContract, mandateItems }: SendFacts, method: SigningMethod | null, missing: string[]): Promise<PdfPages> {
  const checksAnnex = needsStatusAnnexPages(contract);
  const checksFields = method !== 'paper' && (contract.signature_fields ?? []).length > 0;
  const unknown: PdfPages = { annex: undefined, fieldPages: null, signaturePage: null };
  if (!checksAnnex && !checksFields) return unknown;
  try {
    const pages = await contractPreviewPageMap({ ...(previewContract ?? contract), signing_method: method ?? 'online' }, mandateItems ?? []);
    if (!pages) return unknown;
    return { annex: checksAnnex ? pages : undefined, fieldPages: checksFields ? pages.pageCount : null, signaturePage: checksFields ? pages.signaturePage : null };
  } catch (e) {
    if (missing.length === 0) throw e;
    return unknown;
  }
}

/**
 * 存著的簽名框落在不存在的頁上、或簽署人不是這份合約的席位（#1521）。存檔不擋原樣送回的舊框（signature-fields-check.ts），
 * 編輯器會列出這種框，由使用者按下才刪（#1536），沒刪的在送簽前列出並擋下，每個框一項。分流條件有問題時由分流的檢查擋，這裡不列席位。
 */
function staleSignatureFieldsBlock(contract: Contract, pageCount: number | null): SendBlock | null {
  const routed = evaluateRouting((contract.fields as { routing?: unknown }).routing, contract.contract_type);
  const reasons: SendCheckReason[] = storedSignatureFieldProblems(contract.signature_fields ?? [], {
    pageCount,
    seats: routed.ok ? routed.seats : null,
    contractType: contract.contract_type,
  });
  if (reasons.length === 0) return null;
  return refusedBlock(400, reasons.map((r) => r.message).join('。'), reasons[0].code, reasons);
}

/**
 * 每個席位在簽名頁至少要有一個簽名框（#1492）。放好框之後改內容，簽名頁會往前或往後移，框留在原來的頁碼。
 * 只對由雙方約定的範本版本檢查，更早的版本照舊。平台不搬框：放在哪裡由使用者決定。
 */
function signaturePageBlock({ contract, inputs }: SendFacts, signaturePage: number | null): SendBlock | null {
  if (signaturePage === null || !inputs.routing.ok || !usesAgreedTerms(contract.contract_type, contract.fields)) return null;
  const route = routeSignatures(inputs.routing.facts);
  if (route.kind !== 'sequence') return null;
  const reasons: SendCheckReason[] = seatsOffSignaturePage(contract, route.plan, signaturePage).map((r) => ({ code: 'signature_page_field_missing', ...r }));
  return reasons.length > 0 ? refusedBlock(400, reasons.map((r) => r.message).join('。'), 'signature_page_field_missing', reasons) : null;
}

/** 用一種確定的簽署方式判斷。 */
async function evaluateWithMethod(facts: SendFacts, method: SigningMethod, now: Date, missing: string[], { annex, fieldPages, signaturePage }: PdfPages): Promise<SendEvaluation> {
  const { contract, inputs } = facts;
  const blocks: SendBlock[] = [];
  // 要改送別份時，這一份的其他缺項不必先補，所以放在最前面
  if (facts.contractConflict) blocks.push(contractConflictBlock(facts.contractConflict));
  if (facts.disclosurePending) blocks.push(refusedBlock(409, '這份租約是仲介成交。請先完成不動產說明書的簽署，再送簽租賃契約書', 'disclosure_required'));

  // 屋主那一方的姓名（#1286）：沒有核對過的姓名、含遮罩字元、委託標的的姓名不同時擋下，不用其他名稱代替。線上與紙本相同
  if (facts.ownerName && !facts.ownerName.ok) blocks.push(refusedBlock(409, facts.ownerName.message, facts.ownerName.code));

  if (missing.length > 0) blocks.push(fieldsBlock(contract, missing));

  // 續約：起日接在上一份之後、承租人和上一份相同（#1475）。線上與紙本相同
  if (facts.renewal) blocks.push(...renewalBlocks(contract, facts.renewal));

  // 期間重疊：說明與資料庫擋下時是同一句（case-term-overlap.ts）
  // 續約的承租人和上一份對不上時，上一份會被當成別人的、還沒歸還的租約（#1705）。這時只留續約那一項：先更正 Email 才對，
  // 不該叫屋主去做退租點交。更正之後會重新檢查，資料庫也照樣擋。包租還沒歸還（#1710）和承租人是誰無關，照樣列出
  const lesseeMismatch = facts.renewal != null && ('sourceUnavailable' in facts.renewal || facts.renewal.lessee.kind !== 'same');
  if (facts.termOverlap && !(lesseeMismatch && facts.termOverlap.holdover && facts.termOverlap.rule !== 'lease_master')) {
    const { message, extra } = termOverlapRefusal(facts.termOverlap);
    blocks.push({ response: { kind: 'refused', status: 409, message, extra }, reasons: [{ code: extra.code, message }] });
  }

  // 簽署序列由簽章分流規則表產生（ADR-0018）。送簽前檢查（ADR-0018 決議 10）：分流、執業人員指派與資格、出租權源、
  // 共有人同意、轉租的包租效期、範本審閱、附件頁簽署區域、審閱期、代辦帳號
  // 欄位還沒填完時，下面的檢查可能讀到沒有值的欄位而失敗：那時只列已知的原因（欄位缺漏已列出），填完再檢查。填完還失敗是程式錯誤，照常丟出
  let prepared: PreparedContractSend | null;
  try {
    prepared = await prepareContractSend(contract, inputs, getPracticeRegistry(), now.toISOString(), { pages: annex, method });
  } catch (e) {
    if (missing.length === 0) throw e;
    prepared = null;
  }
  if (prepared && !prepared.ok) {
    const code: SendCheckCode = inputs.routing.ok ? 'signers_invalid' : 'routing_invalid';
    blocks.push({
      response: { kind: 'reasons', status: prepared.status, error: prepared.error, reasons: prepared.reasons },
      reasons: prepared.reasons.length > 0 ? prepared.reasons : [{ code, message: prepared.error }],
    });
  }

  // 簽名框只給線上簽署用（#785），紙本不擋
  if (method === 'online') {
    const stale = staleSignatureFieldsBlock(contract, fieldPages);
    if (stale) blocks.push(stale);
    const offPage = signaturePageBlock(facts, signaturePage);
    if (offPage) blocks.push(offPage);
  }

  // 紙本：規則表必須有這個合約的主辦席位，簽署人中至少有一位對方，否則上傳之後沒有人能確認，任務會停在簽署中
  if (method === 'paper') {
    // 主辦席位照案件今天的經手規則算（inputs.routing），不看合約的欄位快照：屋主接手的代管租賃案件，屋主是出租人（#1594）
    const host = inputs.routing.ok ? paperHostRoleOfFacts(inputs.routing.facts) : paperHostRoleOf(contract.contract_type, contract.fields);
    if (!host.ok) blocks.push(hostBlock('paper_not_supported'));
    else if (prepared?.ok && !prepared.signers.some((s) => (s.role === 'party_a' || s.role === 'party_b') && s.role !== host.hostRole)) blocks.push(hostBlock('paper_no_counterparty'));
  }

  // 包租契約書和附件二同一個動作送出（ADR-0112 決議 5）。附件二送不出去時兩份都不送
  if (contract.contract_type === 'master_lease' && facts.consentProgress !== null && usesConditionAnnex(contract.fields)) {
    const blocked = subleaseConsentSendBlock(contract, facts.consentProgress, method);
    if (blocked) blocks.push(refusedBlock(409, blocked, 'consent_not_sendable'));
  }

  if (blocks.length > 0 || !prepared?.ok) return { ok: false, blocks };
  return { ok: true, method, prepared, facts };
}

function hostBlock(code: 'paper_not_supported' | 'paper_no_counterparty'): SendBlock {
  const { status, message } = HOST_REFUSALS[code];
  return refusedBlock(status, message, code);
}

/** 檢查 API 的原因清單：全部擋下攤平。 */
export function sendCheckReasons(evaluation: SendEvaluation): SendCheckReason[] {
  return evaluation.ok ? [] : evaluation.blocks.flatMap((b) => b.reasons);
}

/** 檢查的結果（檢查 API 與畫面共用）。 */
export interface ContractSendCheck {
  sendable: boolean;
  /** 檢查用的簽署方式。null 是還沒選（#1137），這時一定不能送簽。 */
  method: SigningMethod | null;
  reasons: SendCheckReason[];
  /** 提醒：換證窗口內、專有部分權利範圍是空的、其他約定事項有填文字。仍得送簽。 */
  notices: ContractSendNotice[];
  /** 合約所在的案件。畫面把不動產說明書的缺項連到案件頁。 */
  caseId: string | null;
}

/** 草稿內容的提醒（#1337、#1317）：專有部分權利範圍是空的。不擋送簽。 */
export interface RightsScopeEmptyNotice {
  code: 'rights_scope_empty';
  message: string;
}

/** 送簽前檢查的提醒：執業人員的換證窗口（send-preconditions），加上草稿內容的提醒。 */
export type ContractSendNotice = SendNotice | RightsScopeEmptyNotice | ExtraTermsNotice;

/**
 * 草稿內容的提醒（#1337、#1317）：住宅租賃 v7、包租 v6、轉租 v5 起印專有部分權利範圍這一格，值是空的時提醒業者。業者改不了這一格，所以不擋送簽。
 * 草稿內容的提醒和送簽擋不擋無關，所以檢查列出缺漏、送不出去時也照樣提醒。
 */
function premisesNotices(contract: Contract): RightsScopeEmptyNotice[] {
  if (!usesAgreedTerms(contract.contract_type, contract.fields) || (contract.fields as LeasePremisesFields).rightsScope) return [];
  return [{ code: 'rights_scope_empty', message: RIGHTS_SCOPE_EMPTY_NOTICE_MESSAGE }];
}

/** 其他約定事項有填文字的提醒（#1492）。和送簽擋不擋無關，所以送不出去時也照樣提醒。 */
function extraNotices(contract: Contract): ExtraTermsNotice[] {
  const notice = extraTermsNotice(contract.contract_type, contract.fields);
  return notice ? [notice] : [];
}

/** 唯讀的送簽前檢查。facts 由呼叫端在交易內用 loadSendFacts 讀好，這裡在交易外判斷。requested 沒有指定（null）時用草稿的選擇。 */
export async function checkContractSend(facts: SendFacts, requested: SigningMethod | null, now: Date): Promise<ContractSendCheck> {
  const evaluation = await evaluateContractSend(facts, requested, now);
  return {
    sendable: evaluation.ok,
    method: effectiveSendMethod(facts.contract, requested),
    reasons: sendCheckReasons(evaluation),
    notices: [...(evaluation.ok ? evaluation.prepared.notices : []), ...premisesNotices(facts.contract), ...extraNotices(facts.contract)],
    caseId: facts.caseId,
  };
}

/**
 * 畫面用的送簽前檢查：判斷失敗（PDF 版面、登錄查詢等例外）時回 null，不讓整頁壞掉。
 * 回 null 時畫面不給送簽按鈕也不列缺項；送簽 API 在送出時照常檢查。
 */
export async function checkContractSendForView(facts: SendFacts, requested: SigningMethod | null, now: Date): Promise<ContractSendCheck | null> {
  try {
    return await checkContractSend(facts, requested, now);
  } catch (e) {
    console.error(`[send-check] 合約 ${facts.contract.id} 的送簽前檢查失敗：${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
