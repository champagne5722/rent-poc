import { withAnnexFields } from '../annex-signature-fields';
import { sendConsentOnPaper } from '../case-documents/paper';
import { currentDocument } from '../case-documents/repository';
import { prepareSubleaseConsent, sendSubleaseConsent, type PreparedConsent } from '../case-documents/sublease-consent';
import { caseTermAvailable, isBrokeredCase } from '../case-store';
import { contractPdfRenderer } from '../contract-pdf';
import { ReviewPeriodRefusal } from '../contract-signing';
import { contractTypeDefinition, missingFieldsForSendOf } from '../contract-types';
import { MANDATOR_CONTACT_LABELS } from '../management-notice-fields';
import { usesConditionAnnex } from '../master-lease-clauses';
import { getMandateItems } from '../mandate-schedule/repository';
import { HOST_REFUSALS } from '../paper-signing/host';
import { paperHostRoleOf } from '../paper-signing/host-role';
import type { OrgTx } from '../pg/with-tx';
import { refreshPracticeFields } from '../practice-platform-fields';
import { getPracticeRegistry } from '../practice-registry';
import { loadSendInputs, prepareContractSend } from '../practitioner-assignment/send';
import { isCalendarDate } from '../review-period';
import { ProxyOwnerSignRefusal } from '../send-preconditions/proxy-owner';
import { contractDocumentFileName } from '../signing';
import { appendPdf } from '../pdf-append';
import type { SigningModule } from '../signing-module/module';
import type { SigningMethod } from '../signing-module/provider';
import { contractSubject } from '../signing-module';
import { generateSubleaseConsentPdf } from '../sublease-consent/pdf';
import { statusAnnexOf } from '../status-annex';
import { statusAnnexPageMap } from '../status-annex/server';
import type { Contract } from '../types';
import { assertClock, dbNow } from '../pg/clock';
import { getContract, getContractCaseId, saveDraft, setDraftSigningMethod } from './repository';

// 合約送簽的核心（route 與種子共用）。驗證欄位 → 審閱期等送簽前檢查 → 產出 PDF → 交給簽署模組
// （建立簽署任務，合約進入「待乙方簽」）。紙本送出與線上送簽用同一組檢查（MIL-249）。
//
// 時間：route 不傳 deps.now，由資料庫在寫入當下取。簽署任務與送簽歷程在「產出 PDF、呼叫簽署服務商」之後才寫入，
// 這段可能超過 5 分鐘，所以不能用請求一開始的時間（會被時間規則擋下，留下孤兒任務）。只有種子傳 deps.now（回溯的時間）。
// 資料庫只對種子的身分收過去的時間，網站的請求傳過去的時間會被擋下（#856，db/migrations/0001 的 control.clock_ok）。
// 時間不得來自請求內容。
//
// 這個檔案不產生 HTTP 回應。route 把結果對應成回應，種子直接看結果。

export interface ContractSendDeps {
  /**
   * 在組織交易內讀寫。route 傳請求脈絡的交易（權限不通過時丟出，由 route 轉成回應），種子傳自己的組織脈絡。
   * 每次呼叫是一個交易，callback 內不得有外部 API 呼叫。
   */
  inOrg: <R>(fn: (tx: OrgTx) => Promise<R>) => Promise<R>;
  /** 簽署模組。route 傳 `signing`，種子傳自己用假時鐘建的模組。 */
  signing: Pick<SigningModule, 'send'>;
  /** 回溯的時間，只有種子傳。沒傳時，每一筆寫入由資料庫在寫入當下取時間。 */
  now?: Date;
  /** 權限檢查，在第一個交易內呼叫。route 傳 authorizeIgnoringState，種子不傳。 */
  authorize?: (tx: OrgTx, contractId: string) => Promise<unknown>;
}

/** 對呼叫端的結果。status 與 message 就是 route 要回的狀態碼與訊息。 */
export type ContractSendResult =
  | {
      kind: 'sent';
      data: { id: string; mock: boolean; method?: 'paper'; notices: unknown; consent_failure?: string };
    }
  | { kind: 'not_found' }
  | { kind: 'refused'; status: number; message: string; extra?: Record<string, string | number | boolean> }
  | { kind: 'reasons'; status: number; error: string; reasons: unknown }
  /** 簽署服務商或簽署模組拒絕。route 用 signingErrorResponse 轉成回應。 */
  | { kind: 'signing_failed'; error: unknown };

const refused = (status: number, message: string, code?: string): ContractSendResult => ({ kind: 'refused', status, message, ...(code ? { extra: { code } } : {}) });

export async function sendContractForSigning(deps: ContractSendDeps, id: string, method: SigningMethod): Promise<ContractSendResult> {
  const { inOrg } = deps;
  // 合約與分流條件在同一個交易讀。產 PDF 與呼叫簽署服務商都在交易外
  const read = await inOrg(async (tx) => {
    await deps.authorize?.(tx, id);
    const stamp = deps.now ?? (await dbNow(tx));
    await assertClock(tx, 'contract.send', stamp);
    const found = await getContract(tx, id);
    return found ? { stamp, contract: found, inputs: await loadSendInputs(tx, id), mandateItems: found.contract_type === 'management' ? await getMandateItems(tx, id) : undefined } : null;
  });
  if (!read) return { kind: 'not_found' };
  let { contract }: { contract: Contract } = read;
  const { inputs, mandateItems, stamp: now } = read;
  if (contract.status !== 'draft') return refused(409, '僅草稿可送簽');
  // 平台帶入的欄位（業者與執業人員的登記資料，委託管理與委託租賃另有建號與權利範圍）送簽前重新帶入（MIL-212、#855）：
  // 草稿存檔之後所有權部或登錄有變時以最新的為準。使用者填的值不會被蓋掉
  {
    const refreshed = await inOrg(async (tx) => {
      const locked = await getContract(tx, id, 'update');
      if (!locked || locked.status !== 'draft') return null;
      // 這一次選的簽署方式記在合約上，之後列印的 PDF 才和送出的相同
      if (method !== (locked.signing_method ?? 'online')) await setDraftSigningMethod(tx, id, method, now);
      const fields = await refreshPracticeFields(tx, locked, locked.fields);
      if (JSON.stringify(fields) === JSON.stringify(locked.fields)) return locked;
      await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields }, now);
      // 重新帶入改動了內容時，資料庫的觸發器會清空交付日（MIL-242）。送簽前檢查要看清空後的合約，所以重讀
      return getContract(tx, id);
    });
    if (!refreshed) return refused(409, '僅草稿可送簽');
    contract = refreshed;
  }

  // 仲介成交的租約：不動產說明書完成之後，契約書才得送簽（ADR-0112 決議 6，經紀業條例第 24 條第 1 項）
  if (contract.contract_type === 'lease') {
    const blocked = await inOrg(async (tx) => {
      const caseId = await getContractCaseId(tx, id);
      return caseId !== null && (await isBrokeredCase(tx, caseId)) && (await currentDocument(tx, caseId, 'property_disclosure'))?.status !== 'completed';
    });
    if (blocked) return refused(409, '這份租約是仲介成交。請先完成不動產說明書的簽署，再送簽租賃契約書', 'disclosure_required');
  }

  // PDF 與必填欄位都依合約類型。委託管理合約有草稿與 PDF 預覽，送簽屬 MIL-77，在那之前不能送簽。
  const renderer = contractPdfRenderer(contract.contract_type);
  if (!renderer || !contractTypeDefinition(contract.contract_type).sendSupported) return refused(400, '這個合約類型尚未支援送簽');
  const missing = missingFieldsForSendOf(contract, mandateItems ? { mandateItems } : undefined);
  if (missing.length) {
    // 委託人的戶籍地址、通訊地址與聯絡電話只由委託人自己填，業者填不了。原因碼讓畫面提示「請委託人填寫」（MIL-212 資料段二）
    const needsMandator = contract.contract_type === 'management' && missing.some((label) => MANDATOR_CONTACT_LABELS.includes(label));
    return refused(400, `請先完成欄位：${missing.join('、')}`, needsMandator ? 'mandator_contact_required' : undefined);
  }
  // 同一個租賃單位同時只能有一件同種的委託或包租，期間不得重疊，跨組織也算。租約與包租的期間也不得並存（0326）
  const term = contract.contract_type === 'master_lease' || contract.contract_type === 'lease' ? [contract.fields.startDate, contract.fields.endDate] : contract.contract_type === 'management' || contract.contract_type === 'letting_mandate' ? [contract.fields.termStart, contract.fields.termEnd] : null;
  if (term && isCalendarDate(term[0]) && isCalendarDate(term[1])) {
    const [start, end] = term as [string, string];
    const available = await inOrg(async (tx) => {
      const caseId = await getContractCaseId(tx, id);
      return caseId === null || caseTermAvailable(tx, caseId, { start, end });
    });
    if (!available) {
      return refused(
        409,
        contract.contract_type === 'lease'
          ? '這個租賃單位在這段期間已經有包租，租約與包租的期間不得並存，請調整期間'
          : '這個租賃單位在這段期間已經有同一種委託或包租，或有租約與包租並存，請調整期間',
        'term_overlap',
      );
    }
  }
  // 簽署序列由簽章分流規則表產生（ADR-0018）
  // 送簽前檢查（ADR-0018 決議 10）：分流、執業人員指派與資格。不符時列出全部原因，簽署人與簽章紀錄資料通過才產生
  // 現況確認附件頁要有執業人員的簽署區域（MIL-71）：附件頁的頁碼由 PDF 版面算出，缺少時併入原因清單
  const pages = await statusAnnexPageMap(contract, mandateItems);
  const prepared = await prepareContractSend(contract, inputs, getPracticeRegistry(), now.toISOString(), { pages, method });
  if (!prepared.ok) return { kind: 'reasons', status: prepared.status, error: prepared.error, reasons: prepared.reasons };

  // 紙本：規則表必須有這個合約的主辦席位，簽署人中至少有一位對方，否則上傳之後沒有人能確認，任務會停在簽署中
  if (method === 'paper') {
    const host = paperHostRoleOf(contract.contract_type, contract.fields);
    if (!host.ok) return hostRefused('paper_not_supported');
    const hasCounterparty = prepared.signers.some((s) => (s.role === 'party_a' || s.role === 'party_b') && s.role !== host.hostRole);
    if (!hasCounterparty) return hostRefused('paper_no_counterparty');
  }

  // 包租契約書和附件二同一個動作送出（ADR-0112 決議 5）。附件二的內容先備好，缺漏時兩份都不送
  let consent: Extract<PreparedConsent, { ok: true }> | null = null;
  if (contract.contract_type === 'master_lease' && usesConditionAnnex(contract.fields)) {
    const master = contract;
    const drafted = await inOrg(async (tx) => {
      const caseId = await getContractCaseId(tx, id);
      return caseId === null ? null : prepareSubleaseConsent(tx, caseId, master, { now });
    });
    if (drafted && !drafted.ok) return refused(409, drafted.message, 'consent_not_sendable');
    consent = drafted?.done ? null : drafted;
  }

  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  const { pdf: contractPdf, pages: printedPages } = await renderer.renderWithPages(contract.fields, prepared.printed, { statusAnnex, reviewDeliveredOn: contract.review_delivered_on, signingMethod: method, ...(mandateItems ? { mandateItems } : {}) });
  // 紙本：附件二接在契約書後面一起列印、一起簽，不另建簽署任務
  const paperConsent = method === 'paper' ? consent : null;
  const pdf = paperConsent ? await appendPdf(contractPdf, (await generateSubleaseConsentPdf(paperConsent.consent, 'paper')).pdf) : contractPdf;
  try {
    const task = await deps.signing.send(
      contractSubject(contract.id),
      { fileName: contractDocumentFileName(contract), pdf, pageSize: renderer.pageSize },
      method === 'paper' ? prepared.signers : withAnnexFields(prepared.signers, prepared.plan, printedPages),
      // 簽章紀錄在送簽交易內寫入（MIL-70），送簽失敗時不留紀錄
      {
        context: prepared.sendContext,
        method,
        ...(deps.now ? { at: deps.now } : {}),
        ...(paperConsent
          ? {
              alsoInTx: async (tx) => {
                const caseId = await getContractCaseId(tx, id);
                if (caseId !== null) await sendConsentOnPaper(tx, caseId, paperConsent.documentId, deps.now ?? (await dbNow(tx)));
              },
            }
          : {}),
      },
    );
    let consentFailure: string | null = null;
    if (consent && !paperConsent) {
      try {
        await sendSubleaseConsent(consent, { signing: deps.signing, ...(deps.now ? { at: deps.now } : {}) });
      } catch (e) {
        // 契約書已送出，不能因為附件二失敗就回報整個送簽失敗。案件頁能單獨重送附件二
        console.error(`[signing] 合約 ${contract.id} 已送簽，但附件二送簽失敗：${e instanceof Error ? e.message : String(e)}`);
        consentFailure = '包租契約書已送出，附件二（轉租同意確認書）沒有送出。請到案件頁重送附件二';
      }
    }
    // 簽署模組不對外提供服務商任務編號（ADR-0010），結果不帶 task_id
    return { kind: 'sent', data: { id: contract.id, mock: task.mode === 'mock', ...(method === 'paper' ? { method } : {}), notices: prepared.notices, ...(consentFailure ? { consent_failure: consentFailure } : {}) } };
  } catch (e) {
    // 審閱期閘門（MIL-242）：prepareContractSend 已先擋，這裡是交易內的最後防線（例如讀取之後內容被改動、交付日被清空）
    // 代辦帳號的線上簽署擋（MIL-258 資料段二）：prepareContractSend 已先擋，這裡是交易內的最後防線
    if (e instanceof ProxyOwnerSignRefusal) return { kind: 'refused', status: e.status, message: e.message, extra: { code: e.code } };
    if (e instanceof ReviewPeriodRefusal) {
      return { kind: 'refused', status: e.status, message: e.message, extra: { code: e.code, ...(e.signableOn ? { signable_on: e.signableOn } : {}) } };
    }
    return { kind: 'signing_failed', error: e };
  }
}

function hostRefused(code: keyof typeof HOST_REFUSALS): ContractSendResult {
  const { status, message } = HOST_REFUSALS[code];
  return { kind: 'refused', status, message, extra: { code } };
}
