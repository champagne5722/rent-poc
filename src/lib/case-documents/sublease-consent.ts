import { isDeepStrictEqual } from 'node:util';
import { getCase } from '../case-store';
import { SUBLEASE_CONSENT_TEMPLATE } from '../clause-library';
import { getContract } from '../contracts';
import { getFileStore } from '../file-store';
import { layoutDiagramToPrint, loadLayoutDiagramPrint, type LayoutDiagramFile } from '../lease-premises/layout-diagram';
import { AUDIT_EVENT_TABLES, keepTxWrites, type OrgTx } from '../pg/with-tx';
import { stampFieldRect } from '../signature-layout';
import { signing, documentSubject } from '../signing-module';
import type { SigningModule } from '../signing-module/module';
import type { Signer, SigningMethod } from '../signing-module/provider';
import { SendInProgressRefusal, SigningRefusal } from '../signing-module/subscriber';
import { lockCase } from '../case-store/case-lock';
import { subleaseConsentIssues, subleaseConsentOfMasterLease, type SubleaseConsent } from '../sublease-consent';
import { generateSubleaseConsentPdf } from '../sublease-consent/pdf';
import { PDF_PAGE_SIZE } from '../pdf';
import { templateReviewBlockOf } from '../template-review';
import { signingMethodOf } from '../contracts/signing-method';
import { CONTRACT_DATE_REQUIRED_MESSAGE } from '../master-lease-annex/contract-date';
import { CONSENT_ALREADY_SENT_MESSAGE, type ConsentFailureCode } from '../labels/sublease-consent-send-labels';
import { isSigningStatus, type MasterLeaseContract } from '../types';
import { consentsInSigning, currentDocument, getDocument, isDocumentSending, saveDocumentDraft } from './repository';

// 附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」（#855，ADR-0112 決議 5）。
// 內容由包租契約書帶出，使用者不另外填。它是獨立的簽署標的，只有出租人簽，和包租契約書同一個動作送出。

export type PreparedConsent =
  | { ok: true; /** 出租人已簽過內容相同的一份，不必重簽。 */ done: boolean; caseId: string; documentId: string; /** 內容由哪一份包租契約書帶出。 */ sourceContractId: string; consent: SubleaseConsent; /** 要附的位置格局示意圖的資料列（layoutDiagramToPrint）；不附時是 undefined。 */ diagram: LayoutDiagramFile | null | undefined; signer: Pick<Signer, 'name' | 'email'> }
  | { ok: false; message: string; /** 沒有時是一般的不能送（consent_not_sendable）。 */ code?: ConsentFailureCode };

export type ReadyConsent = Extract<PreparedConsent, { ok: true }>;

/**
 * 附件二現在不能送的原因；能送是 null。只讀，不寫資料。
 * 送簽（prepareSubleaseConsent）與案件詳情的按鈕停用原因（#1047）用同一份，畫面不會讓人按了才被擋下。
 */
export function subleaseConsentBlockReason(
  contract: MasterLeaseContract,
  signingMethod: SigningMethod | null = signingMethodOf(contract),
  env: Partial<Record<string, string | undefined>> = process.env,
): string | null {
  // 範本 v5 起，線上與還沒選簽署方式不要求立約日（#1315）
  const consent = subleaseConsentOfMasterLease(contract.fields, signingMethod);
  if (!consent) return CONTRACT_DATE_REQUIRED_MESSAGE;
  const issues = subleaseConsentIssues(consent);
  if (issues.length > 0) return `附件二：${issues.join('、')}`;
  return templateReviewBlockOf(SUBLEASE_CONSENT_TEMPLATE, env)?.message ?? null;
}

export const CONSENT_IN_SIGNING_MESSAGE = '上一份附件二還在簽署中，請先撤回';
export const CONSENT_SENDING_NOW_MESSAGE = '附件二正在送簽，請稍後重新整理再試';

/** 案件的附件二現在有沒有在簽或正在送。inSigning 不只看案件目前的那一份。 */
export interface ConsentProgress {
  inSigning: boolean;
  sending: boolean;
}

export async function readConsentProgress(tx: OrgTx, caseId: string): Promise<ConsentProgress> {
  const current = await currentDocument(tx, caseId, 'sublease_consent');
  return { inSigning: (await consentsInSigning(tx, caseId)).length > 0, sending: current?.status === 'draft' && (await isDocumentSending(tx, current)) };
}

/**
 * 包租契約書送簽時，附件二擋下的原因；能送是 null。只讀，不寫資料。
 * 送簽前檢查（lib/contracts/send-check.ts，#1116）與 prepareSubleaseConsent 用同一份：內容的缺漏，加上另一份還在簽署中或正在送簽。
 */
export function subleaseConsentSendBlock(
  contract: MasterLeaseContract,
  progress: ConsentProgress,
  signingMethod: SigningMethod | null = signingMethodOf(contract),
  env: Partial<Record<string, string | undefined>> = process.env,
): string | null {
  const blocked = subleaseConsentBlockReason(contract, signingMethod, env);
  if (blocked) return blocked;
  if (progress.inSigning) return CONSENT_IN_SIGNING_MESSAGE;
  // 正在送的那一份印的是現在的草稿，這時不得改寫草稿的內容（#1672）
  return progress.sending ? CONSENT_SENDING_NOW_MESSAGE : null;
}

/** 備好內容、還沒寫草稿的附件二（planSubleaseConsent）。done 為真時沿用已簽完的那一份，不必再寫。 */
export type PlannedConsent =
  | (Omit<ReadyConsent, 'documentId' | 'done'> & { done: false })
  | (ReadyConsent & { done: true })
  | Extract<PreparedConsent, { ok: false }>;

/** 要另寫草稿的那一種。 */
export type ConsentToDraft = Extract<PlannedConsent, { ok: true; done: false }>;

interface PrepareOptions {
  now?: Date;
  env?: Partial<Record<string, string | undefined>>;
  /** 這一次送簽的簽署方式。沒給時用合約上記的：送簽之後重送時，舊版留下的空值當線上（signingMethodOf）。 */
  method?: SigningMethod | null;
}

/**
 * 由包租契約書算出附件二的內容，判斷能不能送。只讀，不寫資料（#1720）。
 * 上一份已完成而內容沒有變時沿用（`done`）：契約書被拒簽後重送，出租人不必重簽。內容變了就要另建一份重簽，由 draftPlannedConsent 寫入。
 * 分成兩步的原因：另建一份會讓已簽完的那一份不再算數，這個寫入不能復原，必須等契約書的簽署任務成立才做。
 */
export async function planSubleaseConsent(tx: OrgTx, caseId: string, contract: MasterLeaseContract, options: PrepareOptions = {}): Promise<PlannedConsent> {
  const current = await currentDocument(tx, caseId, 'sublease_consent');
  const method = options.method === undefined ? signingMethodOf(contract) : options.method;
  const blocked = subleaseConsentSendBlock(contract, await readConsentProgress(tx, caseId), method, options.env ?? process.env);
  if (blocked) return { ok: false, message: blocked };
  // blocked 為 null 代表需要的立約日已填，內容一定產得出來
  const consent = subleaseConsentOfMasterLease(contract.fields, method)!;
  const signer = { name: contract.fields.landlordName, email: contract.fields.landlordEmail };
  const diagram = await layoutDiagramToPrint(tx, 'master_lease', contract.fields);
  const prepared = { ok: true as const, caseId, sourceContractId: contract.id, consent, diagram, signer };
  if (current?.status === 'completed' && sameContent(current.fieldValues, consent)) return { ...prepared, done: true, documentId: current.id };
  return { ...prepared, done: false };
}

/**
 * 把備好的附件二寫成草稿（還沒送簽的改內容，已結束的另建一份）。已簽完的那一份從這裡開始不再算數。
 * 呼叫端必須確定這份附件二會跟著送出：契約書送簽時，在簽署任務成立的同一個交易呼叫（contracts/send.ts）。
 */
export async function draftPlannedConsent(tx: OrgTx, plan: ConsentToDraft, options: { now?: Date } = {}): Promise<PreparedConsent> {
  // 備好之後狀態被改動時的最後防線：另一份已經在簽或正在送
  const progress = await readConsentProgress(tx, plan.caseId);
  if (progress.inSigning) return { ok: false, message: CONSENT_IN_SIGNING_MESSAGE };
  if (progress.sending) return { ok: false, message: CONSENT_SENDING_NOW_MESSAGE };
  const saved = await saveDocumentDraft(tx, plan.caseId, 'sublease_consent', { sourceContractId: plan.sourceContractId, fieldValues: plan.consent }, { now: options.now, replaceCompleted: true });
  if (!saved.ok) return { ok: false, message: CONSENT_IN_SIGNING_MESSAGE };
  return { ...plan, done: false, documentId: saved.id };
}

/**
 * 由包租契約書產生附件二的草稿：planSubleaseConsent 加 draftPlannedConsent，同一個交易。
 * 單獨重送附件二用（prepareConsentOfCase）：那時契約書已經送出，目前的那一份不是已完成，寫草稿不會動到已簽完的文件。
 */
export async function prepareSubleaseConsent(tx: OrgTx, caseId: string, contract: MasterLeaseContract, options: PrepareOptions = {}): Promise<PreparedConsent> {
  const plan = await planSubleaseConsent(tx, caseId, contract, options);
  if (!plan.ok || plan.done) return plan;
  return draftPlannedConsent(tx, plan, options);
}

/** 資料庫存的內容（jsonb）和要印的內容相同。 */
const sameContent = (stored: Record<string, unknown>, consent: SubleaseConsent): boolean => isDeepStrictEqual(stored, JSON.parse(JSON.stringify(consent)));

const REFUSED_MESSAGE: Readonly<Record<Exclude<ConsentFailureCode, 'consent_unsent'>, string>> = {
  case_abandoned: '案件剛被放棄，附件二沒有送出',
  consent_source_changed: '包租契約書已撤回、被拒簽或換成新的一份，附件二沒有送出。附件二會和新的契約書一起送出',
  consent_already_sent: CONSENT_ALREADY_SENT_MESSAGE,
};

/** 附件二的這次送簽不成立，和原因代碼。 */
export class ConsentSendRefused extends SigningRefusal {
  constructor(readonly code: keyof typeof REFUSED_MESSAGE) {
    super(409, REFUSED_MESSAGE[code]);
  }
}

/** 備好的附件二現在還能不能成立；能是 null。只看已提交的資料，要保證不變時由呼叫端先鎖案件。 */
async function consentRefusal(tx: OrgTx, prepared: ReadyConsent): Promise<keyof typeof REFUSED_MESSAGE | null> {
  const record = await getCase(tx, prepared.caseId);
  if (record?.state === 'aborted') return 'case_abandoned';
  // 來源的契約書必須還是案件目前的那一份，而且在簽或已簽完：附件二印的是它的租期（#1672）
  const source = record?.currentContractId === prepared.sourceContractId ? await getContract(tx, prepared.sourceContractId) : null;
  if (!source || !(isSigningStatus(source.status) || source.status === 'completed')) return 'consent_source_changed';
  // 同一件案件至多一份附件二在簽（#1673）
  const document = await getDocument(tx, prepared.documentId);
  if (document?.status !== 'draft' || (await consentsInSigning(tx, prepared.caseId)).length > 0) return 'consent_already_sent';
  // 來源沒有變時內容不會變。這是最後防線：系統存的內容必須和 PDF 印的相同
  return document.sourceContractId === prepared.sourceContractId && sameContent(document.fieldValues, prepared.consent) ? null : 'consent_source_changed';
}

/**
 * 簽署模組的 verifyInTx：案件沒有被放棄（#1667），來源的契約書沒有被撤回或換掉（#1672），而且沒有別人先送出（#1673）。不成立時丟 ConsentSendRefused，這次送簽不成立。
 * 先鎖案件，再看狀態，不看等鎖之前的狀態。鎖在交易結束才放開，所以檢查之後、提交之前沒有人能放棄案件或換掉契約書；提交之後由資料庫擋下放棄（migration 0528）。
 * 鎖的順序是合約、案件、附件二，簽署結果與撤回相反（先鎖附件二，再寫案件）。它們只碰已經離開草稿的附件二，
 * 所以這裡讀附件二時不鎖它，已離開草稿就立刻結束，不握著案件等附件二，兩邊才不會互等。
 * 看到草稿之後，別的送簽要等案件的鎖，它就一直是草稿。
 */
async function verifyConsentForSigning(tx: OrgTx, prepared: ReadyConsent): Promise<void> {
  await lockCase(tx, prepared.caseId);
  const refused = await consentRefusal(tx, prepared);
  if (refused) throw new ConsentSendRefused(refused);
}

/**
 * 附件二送簽失敗之後，對照案件現在的情況找出原因。找不出來（例如簽署服務商拒絕）是 null，能照原本的方式重送。
 * 兩個人同時送出時，後到的一位常在簽署模組就被擋下（SendInProgressRefusal）。這個錯誤本身就代表有人先送出，不能只靠重讀：
 * 前一位在兩次查詢之間寫回結果時，兩次都查不到（#1686）。案件已放棄或契約書已換掉時，仍先說明那個原因。
 */
export async function explainConsentFailure(tx: OrgTx, prepared: ReadyConsent, error: unknown): Promise<ConsentSendRefused | null> {
  const refused = await consentRefusal(tx, prepared);
  if (refused) return new ConsentSendRefused(refused);
  const othersSent = error instanceof SendInProgressRefusal || (await readConsentProgress(tx, prepared.caseId)).sending;
  return othersSent ? new ConsentSendRefused('consent_already_sent') : null;
}

/**
 * 產生 PDF 並線上送簽。建立簽署任務之前與寫回結果之前，各確認一次這份附件二還能成立（verifyConsentForSigning）。讀圖與外部呼叫，不得在交易內。圖讀不到或內容不符時丟 LayoutDiagramUnreadableError，不送出沒有圖的一頁。紙本的附件二隨契約書走（paper.ts）。
 * deps.signing 與 deps.at 給種子與測試：換簽署模組、指定送簽時間。route 不傳，用預設的簽署模組與系統時鐘。
 */
export async function sendSubleaseConsent(prepared: ReadyConsent, deps: { signing?: Pick<SigningModule, 'send'>; at?: Date } = {}): Promise<void> {
  const { pdf, pages } = await generateSubleaseConsentPdf(prepared.consent, 'online', await loadLayoutDiagramPrint(getFileStore('general'), prepared.diagram));
  const signer: Signer = {
    role: 'party_a',
    ...prepared.signer,
    signatureFields: [{ id: 'consent-lessor', signer: 'party_a', page: pages.signaturePage, ...stampFieldRect(pages.stampBaseline) }],
  };
  await (deps.signing ?? signing).send(documentSubject('sublease_consent', prepared.documentId), { fileName: SUBLEASE_CONSENT_TEMPLATE.name, pdf, pageSize: PDF_PAGE_SIZE }, [signer], {
    verifyInTx: (tx) => verifyConsentForSigning(tx, prepared),
    ...(deps.at ? { at: deps.at } : {}),
  });
}

/**
 * 單獨重送附件二：契約書已送簽或已完成，上一份附件二被拒簽、撤回或沒送出去時用。
 * 先鎖案件：兩個人同時重送時，後到的一位看得到前一位備好的草稿，不會另建一份（#1673）。在寫任何東西之前就鎖，順序見 lockCase。
 */
export async function prepareConsentOfCase(tx: OrgTx, caseId: string, now: Date): Promise<PreparedConsent> {
  await lockCase(tx, caseId);
  const record = await getCase(tx, caseId);
  if (record?.state === 'aborted') return { ok: false, message: REFUSED_MESSAGE.case_abandoned, code: 'case_abandoned' };
  if (!record || record.caseKind !== 'master_lease' || record.state !== 'signing' || record.currentContractId === null) return { ok: false, message: '包租契約書送簽之後，才能單獨重送附件二' };
  const contract = await getContract(tx, record.currentContractId);
  if (contract?.contract_type !== 'master_lease' || contract.status === 'draft') return { ok: false, message: '包租契約書送簽之後，才能單獨重送附件二' };
  const current = await currentDocument(tx, caseId, 'sublease_consent');
  if (current?.status === 'completed') return { ok: false, message: '附件二已完成' };
  // 目前的那一份在簽或正在送時，畫面不給重送：按得到代表頁面過期
  if (current?.status === 'signing' || (await readConsentProgress(tx, caseId)).sending) return { ok: false, message: CONSENT_ALREADY_SENT_MESSAGE, code: 'consent_already_sent' };
  // 保留寫入（#1720）：這裡寫下的草稿在送簽沒有成立時留著
  keepTxWrites(
    '單獨重送附件二：簽署標的就是這份文件，草稿必須先存在才能建立簽署任務。送簽沒有成立（服務商失敗、別人先送出）時草稿留著，下一次重送沿用。' +
      '走到這裡時目前的那一份一定不是已完成（上面已擋下），所以不會動到已簽完的文件',
    ['org.documents', 'org.case_documents', 'org.case_events', 'org.case_record_versions', ...AUDIT_EVENT_TABLES],
  );
  return prepareSubleaseConsent(tx, caseId, contract, { now });
}
