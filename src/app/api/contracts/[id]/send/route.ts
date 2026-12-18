import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { withAnnexFields } from '@/lib/annex-signature-fields';
import { sendConsentOnPaper } from '@/lib/case-documents/paper';
import { appendPdf } from '@/lib/pdf-append';
import { generateSubleaseConsentPdf } from '@/lib/sublease-consent/pdf';
import { currentDocument } from '@/lib/case-documents/repository';
import { caseTermAvailable, isBrokeredCase } from '@/lib/case-store';
import { isCalendarDate } from '@/lib/review-period';
import { prepareSubleaseConsent, sendSubleaseConsent, type PreparedConsent } from '@/lib/case-documents/sublease-consent';
import { getContract, getContractCaseId, saveDraft, setDraftSigningMethod } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { contractPdfRenderer } from '@/lib/contract-pdf';
import { ReviewPeriodRefusal } from '@/lib/contract-signing';
import { ProxyOwnerSignRefusal } from '@/lib/send-preconditions/proxy-owner';
import { contractTypeDefinition, missingFieldsForSendOf } from '@/lib/contract-types';
import { MANDATOR_CONTACT_LABELS } from '@/lib/management-notice-fields';
import { usesConditionAnnex } from '@/lib/master-lease-clauses';
import { getMandateItems } from '@/lib/mandate-schedule/repository';
import { readInOrgTx } from '@/lib/org-route';
import { hostRefusalResponse } from '@/lib/paper-signing/host';
import { paperHostRoleOf } from '@/lib/paper-signing/host-role';
import { refreshPracticeFields } from '@/lib/practice-platform-fields';
import { getPracticeRegistry } from '@/lib/practice-registry';
import { loadSendInputs, prepareContractSend } from '@/lib/practitioner-assignment/send';
import { contractDocumentFileName } from '@/lib/signing';
import { contractSubject, signing, signingErrorResponse } from '@/lib/signing-module';
import { SIGNING_METHODS, type SigningMethod } from '@/lib/signing-module/provider';
import { jsonOk, jsonError } from '@/lib/http';
import { statusAnnexOf } from '@/lib/status-annex';
import { statusAnnexPageMap } from '@/lib/status-annex/server';

/**
 * 送簽方式：本文是選填的 JSON `{ "method": "online" | "paper" }`。沒有本文或沒有 method 是線上（既有的呼叫端不受影響）。
 * 方式不認得回 400。紙本送出與線上送簽共用同一個入口與同一組送簽前檢查，差別只有簽署模組的 method 選項（MIL-249）。
 */
async function readSendMethod(request: NextRequest): Promise<SigningMethod | Response> {
  const text = await request.text();
  if (text.trim() === '') return 'online';
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonError(400, '請求內容格式有誤');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return jsonError(400, '請求內容格式有誤');
  const method = (body as Record<string, unknown>).method;
  if (method === undefined) return 'online';
  if (typeof method !== 'string' || !(SIGNING_METHODS as readonly string[]).includes(method)) {
    return jsonError(400, '不支援的簽署方式', 'invalid_method');
  }
  return method as SigningMethod;
}

// 送簽：驗證欄位 → 審閱期等送簽前檢查 → 產出 PDF → 交給簽署模組（建立簽署任務，合約進入「待乙方簽」）
// 帶 { "method": "paper" } 是紙本送出（MIL-249）：同一組檢查，審閱期的閘門對紙本不擋（MIL-242），簽署模組建立紙本任務，
// 之後由業者上傳掃描檔（POST /api/contracts/[id]/paper-signing）。紙本送出後要列印的 PDF 走 GET /api/contracts/[id]/pdf。
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const method = await readSendMethod(request);
  if (method instanceof Response) return method;
  // 合約與分流條件在同一個交易讀。產 PDF 與呼叫簽署服務商都在交易外
  const read = await readInOrgTx(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    const found = await getContract(tx, id);
    return found ? { contract: found, inputs: await loadSendInputs(tx, id), mandateItems: found.contract_type === 'management' ? await getMandateItems(tx, id) : undefined } : null;
  });
  if (!read.ok) return read.response;
  if (!read.value) return contractNotFound();
  let { contract } = read.value;
  const { inputs, mandateItems } = read.value;
  if (contract.status !== 'draft') {
    return jsonError(409, '僅草稿可送簽');
  }
  // 平台帶入的欄位（業者與執業人員的登記資料，委託管理與委託租賃另有建號與權利範圍）送簽前重新帶入（MIL-212、#855）：
  // 草稿存檔之後所有權部或登錄有變時以最新的為準。使用者填的值不會被蓋掉
  {
    const refreshed = await readInOrgTx(async (tx) => {
      const locked = await getContract(tx, id, 'update');
      if (!locked || locked.status !== 'draft') return null;
      // 這一次選的簽署方式記在合約上，之後列印的 PDF 才和送出的相同
      if (method !== (locked.signing_method ?? 'online')) await setDraftSigningMethod(tx, id, method);
      const fields = await refreshPracticeFields(tx, locked, locked.fields);
      if (JSON.stringify(fields) === JSON.stringify(locked.fields)) return locked;
      await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields });
      // 重新帶入改動了內容時，資料庫的觸發器會清空交付日（MIL-242）。送簽前檢查要看清空後的合約，所以重讀
      return getContract(tx, id);
    });
    if (!refreshed.ok) return refreshed.response;
    if (!refreshed.value) return jsonError(409, '僅草稿可送簽');
    contract = refreshed.value;
  }

  // 仲介成交的租約：不動產說明書完成之後，契約書才得送簽（ADR-0112 決議 6，經紀業條例第 24 條第 1 項）
  if (contract.contract_type === 'lease') {
    const blocked = await readInOrgTx(async (tx) => {
      const caseId = await getContractCaseId(tx, id);
      return caseId !== null && (await isBrokeredCase(tx, caseId)) && (await currentDocument(tx, caseId, 'property_disclosure'))?.status !== 'completed';
    });
    if (!blocked.ok) return blocked.response;
    if (blocked.value) return jsonError(409, '這份租約是仲介成交。請先完成不動產說明書的簽署，再送簽租賃契約書', 'disclosure_required');
  }

  // PDF 與必填欄位都依合約類型。委託管理合約有草稿與 PDF 預覽，送簽屬 MIL-77，在那之前不能送簽。
  const renderer = contractPdfRenderer(contract.contract_type);
  if (!renderer || !contractTypeDefinition(contract.contract_type).sendSupported) {
    return jsonError(400, '這個合約類型尚未支援送簽');
  }
  const missing = missingFieldsForSendOf(contract, mandateItems ? { mandateItems } : undefined);
  if (missing.length) {
    // 委託人的戶籍地址、通訊地址與聯絡電話只由委託人自己填，業者填不了。原因碼讓畫面提示「請委託人填寫」（MIL-212 資料段二）
    const needsMandator = contract.contract_type === 'management' && missing.some((label) => MANDATOR_CONTACT_LABELS.includes(label));
    return jsonError(400, `請先完成欄位：${missing.join('、')}`, needsMandator ? 'mandator_contact_required' : undefined);
  }
  // 同一個租賃單位同時只能有一件同種的委託或包租，期間不得重疊，跨組織也算。租約與包租的期間也不得並存（0326）
  const term = contract.contract_type === 'master_lease' || contract.contract_type === 'lease' ? [contract.fields.startDate, contract.fields.endDate] : contract.contract_type === 'management' || contract.contract_type === 'letting_mandate' ? [contract.fields.termStart, contract.fields.termEnd] : null;
  if (term && isCalendarDate(term[0]) && isCalendarDate(term[1])) {
    const [start, end] = term as [string, string];
    const available = await readInOrgTx(async (tx) => {
      const caseId = await getContractCaseId(tx, id);
      return caseId === null || caseTermAvailable(tx, caseId, { start, end });
    });
    if (!available.ok) return available.response;
    if (!available.value) {
      return jsonError(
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
  const prepared = await prepareContractSend(contract, inputs, getPracticeRegistry(), new Date().toISOString(), { pages, method });
  if (!prepared.ok) {
    return jsonOk({ error: prepared.error, reasons: prepared.reasons }, { status: prepared.status });
  }

  // 紙本：規則表必須有這個合約的主辦席位，簽署人中至少有一位對方，否則上傳之後沒有人能確認，任務會停在簽署中
  if (method === 'paper') {
    const host = paperHostRoleOf(contract.contract_type, contract.fields);
    if (!host.ok) return hostRefusalResponse('paper_not_supported');
    const hasCounterparty = prepared.signers.some((s) => (s.role === 'party_a' || s.role === 'party_b') && s.role !== host.hostRole);
    if (!hasCounterparty) return hostRefusalResponse('paper_no_counterparty');
  }

  // 包租契約書和附件二同一個動作送出（ADR-0112 決議 5）。附件二的內容先備好，缺漏時兩份都不送
  let consent: Extract<PreparedConsent, { ok: true }> | null = null;
  if (contract.contract_type === 'master_lease' && usesConditionAnnex(contract.fields)) {
    const master = contract;
    const drafted = await readInOrgTx(async (tx) => {
      const caseId = await getContractCaseId(tx, id);
      return caseId === null ? null : prepareSubleaseConsent(tx, caseId, master);
    });
    if (!drafted.ok) return drafted.response;
    if (drafted.value && !drafted.value.ok) return jsonError(409, drafted.value.message, 'consent_not_sendable');
    consent = drafted.value?.done ? null : drafted.value;
  }

  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  const { pdf: contractPdf, pages: printedPages } = await renderer.renderWithPages(contract.fields, prepared.printed, { statusAnnex, reviewDeliveredOn: contract.review_delivered_on, signingMethod: method, ...(mandateItems ? { mandateItems } : {}) });
  // 紙本：附件二接在契約書後面一起列印、一起簽，不另建簽署任務
  const paperConsent = method === 'paper' ? consent : null;
  const pdf = paperConsent ? await appendPdf(contractPdf, (await generateSubleaseConsentPdf(paperConsent.consent, 'paper')).pdf) : contractPdf;
  try {
    const task = await signing.send(
      contractSubject(contract.id),
      { fileName: contractDocumentFileName(contract), pdf, pageSize: renderer.pageSize },
      method === 'paper' ? prepared.signers : withAnnexFields(prepared.signers, prepared.plan, printedPages),
      // 簽章紀錄在送簽交易內寫入（MIL-70），送簽失敗時不留紀錄
      {
        context: prepared.sendContext,
        method,
        ...(paperConsent
          ? {
              alsoInTx: async (tx) => {
                const caseId = await getContractCaseId(tx, id);
                if (caseId !== null) await sendConsentOnPaper(tx, caseId, paperConsent.documentId, new Date());
              },
            }
          : {}),
      }
    );
    let consentFailure: string | null = null;
    if (consent && !paperConsent) {
      try {
        await sendSubleaseConsent(consent);
      } catch (e) {
        // 契約書已送出，不能因為附件二失敗就回報整個送簽失敗。案件頁能單獨重送附件二
        console.error(`[signing] 合約 ${contract.id} 已送簽，但附件二送簽失敗：${e instanceof Error ? e.message : String(e)}`);
        consentFailure = '包租契約書已送出，附件二（轉租同意確認書）沒有送出。請到案件頁重送附件二';
      }
    }
    // 簽署模組不對外提供服務商任務編號（ADR-0010），回應不帶 task_id
    // 線上送簽的回應形狀不變（既有的呼叫端與測試依賴它），紙本多帶 method: 'paper'
    return jsonOk({ data: { id: contract.id, mock: task.mode === 'mock', ...(method === 'paper' ? { method } : {}), notices: prepared.notices, ...(consentFailure ? { consent_failure: consentFailure } : {}) } });
  } catch (e) {
    // 審閱期閘門（MIL-242）：prepareContractSend 已先擋，這裡是交易內的最後防線（例如讀取之後內容被改動、交付日被清空）
    // 代辦帳號的線上簽署擋（MIL-258 資料段二）：prepareContractSend 已先擋，這裡是交易內的最後防線
    if (e instanceof ProxyOwnerSignRefusal) return jsonError(e.status, e.message, { extra: { code: e.code } });
    if (e instanceof ReviewPeriodRefusal) {
      return jsonError(e.status, e.message, { extra: { code: e.code, ...(e.signableOn ? { signable_on: e.signableOn } : {}) } });
    }
    return signingErrorResponse(e, '送簽失敗');
  }
}
