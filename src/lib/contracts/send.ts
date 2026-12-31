import { withAnnexFields } from '../annex-signature-fields';
import { sendConsentOnPaper } from '../case-documents/paper';
import { ConsentSendRefused, explainConsentFailure, prepareSubleaseConsent, sendSubleaseConsent, type PreparedConsent, type ReadyConsent } from '../case-documents/sublease-consent';
import { contractPdfRenderer } from '../contract-pdf';
import { getFileStore } from '../file-store';
import { layoutDiagramToPrint, LayoutDiagramUnreadableError, loadLayoutDiagramPrint } from '../lease-premises/layout-diagram';
import { CONSENT_FAILURE_TEXT, type ConsentFailureCode } from '../labels/sublease-consent-send-labels';
import type { LayoutDiagramPrint } from '../lease-premises/layout-diagram-page';
import { ReviewPeriodRefusal } from '../contract-signing';
import { usesConditionAnnex } from '../master-lease-clauses';
import type { OrgTx } from '../pg/with-tx';
import { ProxyOwnerSignRefusal } from '../send-preconditions/proxy-owner';
import { contractDocumentFileName } from '../signing';
import { appendPdf } from '../pdf-append';
import type { SigningModule } from '../signing-module/module';
import type { SigningMethod } from '../signing-module/provider';
import { contractSubject } from '../signing-module';
import { generateSubleaseConsentPdf } from '../sublease-consent/pdf';
import { statusAnnexOf } from '../status-annex';
import { assertClock, dbNow } from '../pg/clock';
import { getContract, getContractCaseId, saveDraft, setDraftSigningMethod } from './repository';
import { compareDraftContent, ContractContentChanged, readContentKey, SendingCaseAbandoned, SendingContractConflict, SendingRenewalLessorLeft, verifyDraftForSigning } from './send-content';
import { evaluateContractSend, loadSendFacts, NOT_DRAFT_BLOCK, refreshFieldsForSend, SIGNING_METHOD_REQUIRED_BLOCK, type SendEvaluation } from './send-check';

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
      data: { id: string; mock: boolean; method?: 'paper'; notices: unknown; consent_failure?: string; consent_failure_code?: ConsentFailureCode };
    }
  | { kind: 'not_found' }
  | { kind: 'refused'; status: number; message: string; extra?: Record<string, string | number | boolean> }
  | { kind: 'reasons'; status: number; error: string; reasons: unknown }
  /** 簽署服務商或簽署模組拒絕。route 用 signingErrorResponse 轉成回應。 */
  | { kind: 'signing_failed'; error: unknown };

/**
 * @param requested 這一次指定的簽署方式。null 是沒有指定，用草稿的選擇。
 * 草稿還沒選簽署方式時一律擋下，指定了也一樣，而且不寫任何東西：簽署方式只能在草稿選（#1137）。
 */
export async function sendContractForSigning(deps: ContractSendDeps, id: string, requested: SigningMethod | null): Promise<ContractSendResult> {
  const { inOrg } = deps;
  // 合約在第一個交易讀。產 PDF 與呼叫簽署服務商都在交易外
  const read = await inOrg(async (tx) => {
    await deps.authorize?.(tx, id);
    const stamp = deps.now ?? (await dbNow(tx));
    await assertClock(tx, 'contract.send', stamp);
    const found = await getContract(tx, id);
    return found ? { stamp, contract: found } : null;
  });
  if (!read) return { kind: 'not_found' };
  const { stamp: now } = read;
  // 不是草稿時不寫任何東西
  if (read.contract.status !== 'draft') return NOT_DRAFT_BLOCK.response;
  // 平台帶入的欄位（業者與執業人員的登記資料，委託管理與委託租賃另有建號與權利範圍）送簽前重新帶入（MIL-212、#855）：
  // 草稿存檔之後所有權部或登錄有變時以最新的為準。使用者填的值不會被蓋掉。
  // 乙方在案件更正過 email 時也在這裡帶入，簽署邀請才不會寄到失效的地址（#1268）。
  // 重新帶入改動了內容時，資料庫的觸發器會清空交付日（MIL-242）。送簽前檢查要看清空後的合約，所以寫入後重讀，再讀判斷要的事實
  const facts = await inOrg(async (tx) => {
    const locked = await getContract(tx, id, 'update');
    if (!locked || locked.status !== 'draft') return NOT_DRAFT_BLOCK;
    if (!locked.signing_method) return SIGNING_METHOD_REQUIRED_BLOCK;
    // 這一次指定的簽署方式記在合約上，之後列印的 PDF 才和送出的相同
    if (requested && requested !== locked.signing_method) await setDraftSigningMethod(tx, id, requested, now);
    const fields = await refreshFieldsForSend(tx, locked);
    if (JSON.stringify(fields) !== JSON.stringify(locked.fields)) await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields }, now);
    const contract = await getContract(tx, id);
    if (!contract) return NOT_DRAFT_BLOCK;
    // 印進 PDF 的內容（#1589）。建立簽署任務之前與寫回結果之前，各和資料庫現在的內容比對一次。合約在這個交易鎖住，和下面讀的事實是同一份內容
    const printedContent = await readContentKey(tx, contract);
    return { ...(await loadSendFacts(tx, contract)), printedContent };
  });
  if ('response' in facts) return facts.response;

  // 擋下送簽的條件全部在送簽前檢查（send-check.ts，#1116），唯讀的檢查 API 用同一份
  const evaluation = await evaluateContractSend(facts, requested, now);
  if (!evaluation.ok) return blockedResult(evaluation);
  const { method, prepared } = evaluation;
  const { contract, mandateItems, printedContent } = facts;
  const renderer = contractPdfRenderer(contract.contract_type)!;
  // 送簽的 PDF 印完整的收款帳號（#1336）。用檢查那一刻讀到的（facts.previewContract），不另開交易重讀，帳號和欄位才是同一個時間點
  const printed = facts.previewContract ?? contract;
  // 位置格局示意圖（#1337）：出租一部分而且有圖時，PDF 最後一頁要印這張圖。查資料列在交易內，讀檔與核對 SHA-256 在交易外。
  // 讀不到或內容不符時在這裡停止：還沒寫任何東西，也不呼叫簽署服務商，不送出沒有圖的一頁
  let layoutDiagram: LayoutDiagramPrint | undefined;
  try {
    const row = await inOrg((tx) => layoutDiagramToPrint(tx, printed.contract_type, printed.fields));
    layoutDiagram = await loadLayoutDiagramPrint(getFileStore('general'), row);
  } catch (error) {
    if (error instanceof LayoutDiagramUnreadableError) return { kind: 'refused', status: 409, message: error.message, extra: { code: 'layout_diagram_unreadable' } };
    throw error;
  }

  // 包租契約書和附件二同一個動作送出（ADR-0112 決議 5）。附件二的內容先備好（檢查已通過，這裡寫入附件二的草稿）
  let consent: ReadyConsent | null = null;
  if (contract.contract_type === 'master_lease' && facts.caseId !== null && usesConditionAnnex(contract.fields)) {
    const master = contract;
    const caseId = facts.caseId;
    // 先鎖住合約並比對（#1589）：兩個人同時送簽時，讀到舊內容的那一次不得覆寫另一次備好的附件二
    let drafted: PreparedConsent | null;
    try {
      drafted = await inOrg(async (tx) => ((await compareDraftContent(tx, id, printedContent)) === 'not_draft' ? null : prepareSubleaseConsent(tx, caseId, master, { now })));
    } catch (e) {
      if (e instanceof ContractContentChanged) return changedDuringSendResult(e);
      throw e;
    }
    if (!drafted) return NOT_DRAFT_BLOCK.response;
    // 檢查之後附件二被別人送出時的最後防線，原因與檢查相同
    if (!drafted.ok) return { kind: 'refused', status: 409, message: drafted.message, extra: { code: 'consent_not_sendable' } };
    consent = drafted.done ? null : drafted;
  }

  const statusAnnex = statusAnnexOf(contract.status, contract.contract_type, contract.fields);
  const { pdf: contractPdf, pages: printedPages } = await renderer.renderWithPages(printed.fields, prepared.printed, { statusAnnex, reviewDeliveredOn: contract.review_delivered_on, signingMethod: method, ...(layoutDiagram ? { layoutDiagram } : {}), ...(mandateItems ? { mandateItems } : {}) });
  // 紙本：附件二接在契約書後面一起列印、一起簽，不另建簽署任務
  const paperConsent = method === 'paper' ? consent : null;
  const pdf = paperConsent ? await appendPdf(contractPdf, (await generateSubleaseConsentPdf(paperConsent.consent, 'paper', layoutDiagram)).pdf) : contractPdf;
  try {
    const task = await deps.signing.send(
      contractSubject(contract.id),
      { fileName: contractDocumentFileName(contract), pdf, pageSize: renderer.pageSize },
      method === 'paper' ? prepared.signers : withAnnexFields(prepared.signers, prepared.plan, printedPages),
      // 簽章紀錄在送簽交易內寫入（MIL-70），送簽失敗時不留紀錄
      {
        context: prepared.sendContext,
        method,
        verifyInTx: (tx) => verifyDraftForSigning(tx, id, printedContent),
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
    let consentFailure: ConsentFailureCode | null = null;
    if (consent && !paperConsent) {
      const unsent = consent;
      try {
        await sendSubleaseConsent(unsent, { signing: deps.signing, ...(deps.now ? { at: deps.now } : {}) });
      } catch (e) {
        // 契約書已送出，不能因為附件二失敗就回報整個送簽失敗。說明照案件現在的情況：契約書已撤回或案件已放棄時，不叫人到案件頁重送（#1672）
        console.error(`[signing] 合約 ${contract.id} 已送簽，但附件二送簽失敗：${e instanceof Error ? e.message : String(e)}`);
        // 讀不到現在的情況時用一般的說明，不得讓整個送簽變成失敗
        const refused = e instanceof ConsentSendRefused ? e : await inOrg((tx) => explainConsentFailure(tx, unsent, e)).catch(() => null);
        consentFailure = refused?.code ?? 'consent_unsent';
      }
    }
    // 簽署模組不對外提供服務商任務編號（ADR-0010），結果不帶 task_id
    return { kind: 'sent', data: { id: contract.id, mock: task.mode === 'mock', ...(method === 'paper' ? { method } : {}), notices: prepared.notices, ...(consentFailure ? { consent_failure: CONSENT_FAILURE_TEXT[consentFailure], consent_failure_code: consentFailure } : {}) } };
  } catch (e) {
    // 產生 PDF 之後內容有改動（#1589）、案件被放棄（#1664）、案件改用另一份合約（#1276），或續約的出租人離開組織（#1783）：這次送簽不成立，合約還是草稿
    if (e instanceof ContractContentChanged || e instanceof SendingCaseAbandoned || e instanceof SendingContractConflict || e instanceof SendingRenewalLessorLeft) return changedDuringSendResult(e);
    // 審閱期閘門（MIL-242）：prepareContractSend 已先擋，這裡是交易內的最後防線（例如讀取之後內容被改動、交付日被清空）
    // 代辦帳號的線上簽署擋（MIL-258 資料段二）：prepareContractSend 已先擋，這裡是交易內的最後防線
    if (e instanceof ProxyOwnerSignRefusal) return { kind: 'refused', status: e.status, message: e.message, extra: { code: e.code } };
    if (e instanceof ReviewPeriodRefusal) {
      return { kind: 'refused', status: e.status, message: e.message, extra: { code: e.code, ...(e.signableOn ? { signable_on: e.signableOn } : {}) } };
    }
    return { kind: 'signing_failed', error: e };
  }
}

const changedDuringSendResult = (e: ContractContentChanged | SendingCaseAbandoned | SendingContractConflict | SendingRenewalLessorLeft): ContractSendResult => ({
  kind: 'refused',
  status: e.status,
  message: e.message,
  extra: { code: e.code, ...(e instanceof SendingContractConflict && e.contractId ? { contract_id: e.contractId } : {}) },
});

/** 送簽前檢查擋下時，回第一個擋下的回應（順序沿用 #1116 之前的送簽）。 */
function blockedResult(evaluation: SendEvaluation): ContractSendResult {
  if (evaluation.ok) throw new Error('送簽前檢查已通過，沒有擋下的回應');
  return evaluation.blocks[0].response;
}
