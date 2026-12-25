import { isDeepStrictEqual } from 'node:util';
import { getCase } from '../case-store';
import { SUBLEASE_CONSENT_TEMPLATE } from '../clause-library';
import { getContract } from '../contracts';
import { getFileStore } from '../file-store';
import { layoutDiagramToPrint, loadLayoutDiagramPrint, type LayoutDiagramFile } from '../lease-premises/layout-diagram';
import type { OrgTx } from '../pg/with-tx';
import { stampFieldRect } from '../signature-layout';
import { signing, documentSubject } from '../signing-module';
import type { SigningModule } from '../signing-module/module';
import type { Signer, SigningMethod } from '../signing-module/provider';
import { subleaseConsentIssues, subleaseConsentOfMasterLease, type SubleaseConsent } from '../sublease-consent';
import { generateSubleaseConsentPdf } from '../sublease-consent/pdf';
import { PDF_PAGE_SIZE } from '../pdf';
import { templateReviewBlockOf } from '../template-review';
import { signingMethodOf } from '../contracts/signing-method';
import { CONTRACT_DATE_REQUIRED_MESSAGE } from '../master-lease-annex/contract-date';
import type { MasterLeaseContract } from '../types';
import { currentDocument, saveDocumentDraft } from './repository';

// 附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」（#855，ADR-0112 決議 5）。
// 內容由包租契約書帶出，使用者不另外填。它是獨立的簽署標的，只有出租人簽，和包租契約書同一個動作送出。

export type PreparedConsent =
  | { ok: true; /** 出租人已簽過內容相同的一份，不必重簽。 */ done: boolean; documentId: string; consent: SubleaseConsent; /** 要附的位置格局示意圖的資料列（layoutDiagramToPrint）；不附時是 undefined。 */ diagram: LayoutDiagramFile | null | undefined; signer: Pick<Signer, 'name' | 'email'> }
  | { ok: false; message: string };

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

/**
 * 由包租契約書產生附件二的草稿（還沒送簽的改內容，已結束的另建一份）。
 * 上一份已完成而內容沒有變時沿用（`done`）：契約書被拒簽後重送，出租人不必重簽。內容變了就另建一份，要重簽。
 */
export const CONSENT_IN_SIGNING_MESSAGE = '上一份附件二還在簽署中，請先撤回';

/**
 * 包租契約書送簽時，附件二擋下的原因；能送是 null。只讀，不寫資料。
 * 送簽前檢查（lib/contracts/send-check.ts，#1116）與 prepareSubleaseConsent 用同一份：內容的缺漏，加上上一份還在簽署中。
 */
export function subleaseConsentSendBlock(
  contract: MasterLeaseContract,
  current: { status: string } | null,
  signingMethod: SigningMethod | null = signingMethodOf(contract),
  env: Partial<Record<string, string | undefined>> = process.env,
): string | null {
  const blocked = subleaseConsentBlockReason(contract, signingMethod, env);
  if (blocked) return blocked;
  return current?.status === 'signing' ? CONSENT_IN_SIGNING_MESSAGE : null;
}

export async function prepareSubleaseConsent(tx: OrgTx, caseId: string, contract: MasterLeaseContract, options: { now?: Date; env?: Partial<Record<string, string | undefined>> } = {}): Promise<PreparedConsent> {
  const current = await currentDocument(tx, caseId, 'sublease_consent');
  // 送簽時合約的簽署方式已是這一次的方式（send.ts 先寫入再讀）；送簽之後重送時，舊版留下的空值當線上（signingMethodOf）
  const method = signingMethodOf(contract);
  const blocked = subleaseConsentSendBlock(contract, current, method, options.env ?? process.env);
  if (blocked) return { ok: false, message: blocked };
  // blocked 為 null 代表需要的立約日已填，內容一定產得出來
  const consent = subleaseConsentOfMasterLease(contract.fields, method)!;
  const signer = { name: contract.fields.landlordName, email: contract.fields.landlordEmail };
  const diagram = await layoutDiagramToPrint(tx, 'master_lease', contract.fields);
  if (current?.status === 'completed' && isDeepStrictEqual(current.fieldValues, JSON.parse(JSON.stringify(consent)))) return { ok: true, done: true, documentId: current.id, consent, diagram, signer };
  const saved = await saveDocumentDraft(tx, caseId, 'sublease_consent', { sourceContractId: contract.id, fieldValues: consent }, { now: options.now, replaceCompleted: true });
  // 讀取之後狀態被改動時的最後防線，原因同上
  if (!saved.ok) return { ok: false, message: CONSENT_IN_SIGNING_MESSAGE };
  return { ok: true, done: false, documentId: saved.id, consent, diagram, signer };
}

/**
 * 產生 PDF 並線上送簽。讀圖與外部呼叫，不得在交易內。圖讀不到或內容不符時丟 LayoutDiagramUnreadableError，不送出沒有圖的一頁。紙本的附件二隨契約書走（paper.ts）。
 * deps.signing 與 deps.at 給種子與測試：換簽署模組、指定送簽時間。route 不傳，用預設的簽署模組與系統時鐘。
 */
export async function sendSubleaseConsent(prepared: Extract<PreparedConsent, { ok: true }>, deps: { signing?: Pick<SigningModule, 'send'>; at?: Date } = {}): Promise<void> {
  const { pdf, pages } = await generateSubleaseConsentPdf(prepared.consent, 'online', await loadLayoutDiagramPrint(getFileStore('general'), prepared.diagram));
  const signer: Signer = {
    role: 'party_a',
    ...prepared.signer,
    signatureFields: [{ id: 'consent-lessor', signer: 'party_a', page: pages.signaturePage, ...stampFieldRect(pages.stampBaseline) }],
  };
  await (deps.signing ?? signing).send(documentSubject('sublease_consent', prepared.documentId), { fileName: SUBLEASE_CONSENT_TEMPLATE.name, pdf, pageSize: PDF_PAGE_SIZE }, [signer], deps.at ? { at: deps.at } : {});
}

/** 單獨重送附件二：契約書已送簽或已完成，上一份附件二被拒簽、撤回或沒送出去時用。 */
export async function prepareConsentOfCase(tx: OrgTx, caseId: string, now: Date): Promise<PreparedConsent> {
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'master_lease' || record.state !== 'signing' || record.currentContractId === null) return { ok: false, message: '包租契約書送簽之後，才能單獨重送附件二' };
  const contract = await getContract(tx, record.currentContractId);
  if (contract?.contract_type !== 'master_lease' || contract.status === 'draft') return { ok: false, message: '包租契約書送簽之後，才能單獨重送附件二' };
  const current = await currentDocument(tx, caseId, 'sublease_consent');
  if (current?.status === 'completed') return { ok: false, message: '附件二已完成' };
  return prepareSubleaseConsent(tx, caseId, contract, { now });
}
