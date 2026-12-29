import { listCaseDocuments, getOrgName, isBrokeredCase, listCaseMembers, getCase, loadCaseSnapshot, type CaseRecord } from '../case-store';
import { copyContractConflict, isCopySource } from '../case-store/current-contract';
import { abandonPanelView } from '../case-abandon-view';
import { readCaseEndSource } from '../case-end-source';
import { abandonBlocker, isTenantRelation } from '../cases';
import { BUSINESS_DEFINITIONS, caseModel, SPINE_STEP_LABELS, SPINE_STEPS, type CaseFacts, type CaseKind, type CaseLinkKind, type DocumentFacts, type DocumentSubjectFacts, type SpineStep } from '../case-model';
import { getDocument } from '../case-documents/repository';
import { getContract } from '../contracts';
import { signingMethodOf } from '../contracts/signing-method';
import { loadCaseConditions, loadCoOwnerConsentMet, loadPrerequisites } from '../case-store/gate-facts';
import { getConsentSummary } from '../co-owner-consent/repository';
import { loadBrokeringView, loadCaseDocumentViews } from '../case-documents/view';
import { prepareDisclosure } from '../case-documents/property-disclosure';
import { CONSENT_IN_SIGNING_MESSAGE, subleaseConsentBlockReason } from '../case-documents/sublease-consent';
import { REQUIREMENT_OF } from '../case-documents/repository';
import { findSignTask } from '../signing-module/sign-task-store';
import { documentActionOf } from './document-actions';
import { shortUlid } from '../pg/ulid';
import { checkLeasingAuthorityPreconditions, leasingAuthorityFactsList } from '../leasing-authority/preconditions';
import { loadLeasingAuthorityFacts } from '../ownership/send-facts';
import { getSubleaseOwnerNoticeStatus, type SubleaseOwnerNoticeStatus } from '../sublease-owner-notice/reads';
import { lessorNoticeItemWords, lessorNoticeView } from './lessor-notice';
import { memberFactsOf } from './member-facts';
import { getConsentDeliveryStatus } from '../sublease-consent-delivery/reads';
import { consentDeliveryView } from './consent-delivery';
import { missingFieldsForSendOf } from '../contract-types';
import type { CaseMemberRelation } from '../cases';
import type { Contract, ContractStatus } from '../types';
import { getMandateItems } from '../mandate-schedule/repository';
import type { OrgTx } from '../pg/with-tx';
import { taipeiDateOf } from '../review-period';
import { draftDeadline } from '../my-todo/real-todo';
import { statusPresentation } from '../status-presentation';
import { CO_OWNER_GAP_TEXT, coOwnerGapOf, ownerCaseConsentMode } from './co-owner-consent';
import { caseNameOf, deriveDetailParts } from './derive';
import { mandateEndFact, mandateEndView } from './mandate-end';
import { ownerCaseHref } from '../owner-overview-messages';
import { readRelease } from './release';
import { caseDetailNextStep, memberNextStep } from './next-step';
import { readCaseRenewal, renewalNextStep } from './renewal';
import { CASE_MEMBER_RELATION_LABELS } from '../labels/case-labels';
import { documentNameOfBound } from '../contract-clauses';
import { memberReadsContractDoc } from '../contract-doc/member-view';
import { contractStatusLabel } from '../status-presentation';
import type { ContractType } from '../labels';
import { caseMainActionKeys, primaryDocAction, visibleDocActionKeys } from '../contract-doc/actions';
import { isCopyClosed, type DocPermissions } from '../contract-doc/permissions';
import { checkContractSendForView, contractAsSent, loadSendFacts } from '../contracts/send-check';
import { draftSendPlan } from '../contract-doc/send-plan';
import type { CaseDetailBrokering, CaseDetailCoOwnerConsent, CaseDetailDocumentAction, CaseDetailDeadline, CaseMainAction, CaseDetailItem, CaseDetailMember, CaseDetailMemberDocument, CaseDetailPrerequisite, CaseDetailView } from './view';

// 新版案件詳情的資料庫讀取（#913）。一個交易內讀出案件、標的、當事人、前提與文件項目，換成 case-model 的 CaseFacts，
// 再交給和示範資料同一組推導函式（derive.ts）。看得到什麼由資料庫的 RLS 決定：這裡不另做權限判斷，只在讀不到的地方留空。
//
// 主辦組織的成員看得到全部。別的組織的案件成員（屋主、承租人等）讀不到前提關係與其他組織的文件，推導不出文件項目的狀態，
// 所以只給案件概況，不列文件項目與前提（docs/data-model.md 第 3 節）。

const CONTRACT_SUBJECT = 'contract';

/** 草稿欄位缺的是不是零個。欄位的形狀壞了（不是這份合約類型的欄位）時算沒填完，不讓整頁壞掉。 */
function isSendable(contract: Contract, attachments: Parameters<typeof missingFieldsForSendOf>[1]): boolean {
  try {
    return missingFieldsForSendOf(contract, attachments).length === 0;
  } catch {
    return false;
  }
}

/** 簽署標的的內容是否齊了：合約看送簽前的必填欄位與簽署方式，說明書看檔案，附件二由合約帶出。已送簽之後一律齊了。
 *  草稿還沒選簽署方式時不算齊：送簽前還差「選簽署方式」（#1137），下一步不得寫「可以送簽」。選了線上或紙本之後的判斷不變。 */
async function contractFacts(tx: OrgTx, contractId: string, state: DocumentSubjectFacts['state']): Promise<DocumentSubjectFacts> {
  const contract = await getContract(tx, contractId);
  if (!contract) return { state, contentReady: false, deliveredOn: null };
  if (state !== 'draft') return { state, contentReady: true, deliveredOn: contract.review_delivered_on };
  const attachments = contract.contract_type === 'management' ? { mandateItems: await getMandateItems(tx, contractId) } : undefined;
  return { state, contentReady: signingMethodOf(contract) !== null && isSendable(contract, attachments), deliveredOn: contract.review_delivered_on };
}

async function documentFacts(tx: OrgTx, documentId: string, state: DocumentSubjectFacts['state']): Promise<DocumentSubjectFacts> {
  const document = await getDocument(tx, documentId);
  const contentReady = document !== null && (state !== 'draft' || document.type !== 'property_disclosure' || document.file !== null);
  return { state, contentReady, deliveredOn: null };
}

/** 通知出租人沒有簽署標的：業者或平台已通知（寄出 email，或記錄了系統外的書面通知）就是完成。 */
function lessorNoticeFacts(status: SubleaseOwnerNoticeStatus): DocumentSubjectFacts | null {
  return status.notified ? { state: 'completed', contentReady: true, deliveredOn: null } : null;
}

interface DocumentsRead {
  facts: DocumentFacts[];
  /** 契約項目的合約編號：新版文件頁用它當網址參數。 */
  contractIds: Map<string, string>;
  /** 轉租案件通知出租人的狀態（#1050）。不是轉租案件是 null。 */
  noticeStatus: SubleaseOwnerNoticeStatus | null;
}

async function readDocuments(tx: OrgTx, record: CaseRecord, now: Date): Promise<DocumentsRead> {
  const contractIds = new Map<string, string>();
  const facts: DocumentFacts[] = [];
  for (const row of await listCaseDocuments(tx, record.id)) {
    let subject: DocumentSubjectFacts | null = null;
    if (row.subjectId !== null && row.state !== null) {
      if (row.subjectType === CONTRACT_SUBJECT) {
        contractIds.set(row.requirementKey, row.subjectId);
        subject = await contractFacts(tx, row.subjectId, row.state);
      } else {
        subject = await documentFacts(tx, row.subjectId, row.state);
      }
    }
    facts.push({ requirementKey: row.requirementKey, completionMethod: row.completionMethod, subject });
  }
  const has = (key: string) => facts.some((f) => f.requirementKey === key);
  const noticeKey = 'sublease.lessor_notice';
  // 共有人同意書的簽署狀態沒有以案件為鍵的讀取入口（org.consent_sign_requests 只經要求成員身分的函式），先讀成還沒開始
  const noticeStatus = record.caseKind === 'sublease' ? await getSubleaseOwnerNoticeStatus(tx, record.id, now) : null;
  if (noticeStatus && !has(noticeKey)) {
    const subject = lessorNoticeFacts(noticeStatus);
    if (subject) facts.push({ requirementKey: noticeKey, completionMethod: 'auto', subject });
  }
  return { facts, contractIds, noticeStatus };
}

interface LinkRow {
  kind: CaseLinkKind;
  prerequisite_case_id: string;
  effective: boolean | null;
  own_case_kind: string | null;
  own_state: string | null;
}

/**
 * 前提關係。生不生效由 case-store/gate-facts 的 loadPrerequisites 讀（和案件列表同一個讀取，#484、#1052），
 * 它只回生效與否，不回別家業者的資料；這裡另讀每個連結的前提案件編號，前提案件屬於同一個主辦組織時再讀它的種類與狀態。
 * 別家業者的前提讀不到這些，只有生效與否（ADR-0106 決議 3）。
 */
async function readLinkedPrerequisites(tx: OrgTx, caseId: string): Promise<LinkRow[]> {
  const { rows } = await tx.query<LinkRow>(
    `SELECT l.kind, l.prerequisite_case_id, NULL::boolean AS effective, k.case_kind AS own_case_kind, k.state AS own_state
       FROM org.case_links l
       LEFT JOIN org.cases k ON k.org_id = l.org_id AND k.id = l.prerequisite_case_id
      WHERE l.case_id = $1 AND l.org_id = current_setting('app.org_id', true)
      ORDER BY l.kind`,
    [caseId],
  );
  return rows;
}

/**
 * 出面的人有出租權源：和送簽用同一套判斷（loadLeasingAuthorityFacts 讀事實，checkLeasingAuthorityPreconditions 判斷）。
 * 案件建立之後節點可能失效、申請可能過期、信託的出租權限條款可能沒填齊，所以每次讀都重新判斷，不沿用建立時的核對。
 * 案件還沒有合約時沒有事實可判斷，視為還沒確認。
 */
async function readAuthorityConfirmed(tx: OrgTx, record: CaseRecord): Promise<boolean> {
  if (record.currentContractId === null) return false;
  const contract = await getContract(tx, record.currentContractId);
  if (!contract) return false;
  const facts = leasingAuthorityFactsList(await loadLeasingAuthorityFacts(tx, contract));
  return facts.every((f) => !checkLeasingAuthorityPreconditions(f).blocked);
}

/**
 * 標的所在物件的所有權部有一位以上的共有人。和案件列表同一個讀取（case-store/gate-facts 的 loadCaseConditions，#1378）：
 * 看得到案件的人讀到相同的是或否，主辦的業者讀不到名單也知道是不是共有。
 */
async function readCoOwned(tx: OrgTx, caseId: string): Promise<boolean> {
  return (await loadCaseConditions(tx, [caseId])).get(caseId)?.coOwned === true;
}

/** 案件的來源申請編號。案件成員（屋主）也讀得到案件列。 */
async function readSourceRequestId(tx: OrgTx, caseId: string): Promise<string | null> {
  const { rows } = await tx.query<{ source_request_id: string | null }>('SELECT source_request_id FROM org.cases WHERE id = $1', [caseId]);
  return rows[0]?.source_request_id ?? null;
}

/**
 * 共有人同意區（#1052）。完成了沒有（met）讀 case-store/gate-facts，和案件列表同一個讀取。
 * 主辦組織是屋主（出面的所有權人）而且案件有租賃合約時，屋主在案件詳情處理（manage），畫面自己讀同意書 API 取票數與每位共有人；
 * 其他主辦（業者）只給完成了沒有與原因，這個形狀沒有票數、姓名與列號。出面的屋主不在最新所有權部上，只有屋主端的摘要讀得到。
 */
async function readCoOwnerConsentView(tx: OrgTx, record: CaseRecord, met: boolean | null, canRead: NonNullable<ReadCaseDetailInput['can']>['coOwnerConsentRead']): Promise<CaseDetailCoOwnerConsent | undefined> {
  if (record.caseKind === 'sublease') return undefined;
  const contract = record.caseKind === 'lease' && record.currentContractId !== null ? await getContract(tx, record.currentContractId) : null;
  const propertyId = contract?.property_id ?? null;
  const summary = contract && propertyId && canRead && (await canRead(tx, contract.id)) ? await getConsentSummary(tx, contract.id) : null;
  const mode = ownerCaseConsentMode({ caseKind: record.caseKind, hasContract: contract !== null && propertyId !== null && summary !== null, summaryStatus: summary?.status ?? null, total: summary?.total });
  if (mode === null) return undefined;
  const gap = coOwnerGapOf(met, summary?.status ?? null);
  if (mode === 'manage' && contract && propertyId) return { mode, met, gap, contractId: contract.id, propertyId, draft: contract.status === 'draft' };
  return { mode: 'status', met, gap };
}

/** 屋主在業者主辦的案件看到的共有人同意（#1052）：完成了沒有、原因，與補同意書的申請。 */
async function readOwnerMemberConsent(tx: OrgTx, record: CaseRecord, relations: readonly CaseMemberRelation[]): Promise<CaseDetailCoOwnerConsent | undefined> {
  if (record.caseKind === 'sublease' || !relations.some((r) => r === 'lessor' || r === 'mandator')) return undefined;
  const met = (await loadCoOwnerConsentMet(tx, [record.id])).get(record.id) ?? null;
  if (met !== false && !(await readCoOwned(tx, record.id))) return undefined;
  return { mode: 'owner_member', met, gap: coOwnerGapOf(met, null), requestId: await readSourceRequestId(tx, record.id) };
}

async function targetCount(tx: OrgTx, record: CaseRecord): Promise<number> {
  const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.case_targets WHERE case_id = $1', [record.id]);
  return Math.max(rows[0]?.n ?? 0, record.rentalUnitId === null ? 0 : 1);
}


/** 不是主辦組織時，只靠案件狀態粗分骨幹步驟。 */
const MEMBER_STEP: Record<CaseRecord['state'], SpineStep> = {
  draft: 'documents',
  signing: 'signing',
  active: 'ongoing',
  move_out: 'ended',
  settling: 'ended',
  closed: 'ended',
  terminated: 'ended',
  expired: 'ended',
  aborted: 'ended',
};

/**
 * 草稿案件的待辦期限（#900）：和「我的待辦」同一個函式（draftDeadline）。
 * 送簽之後、進行中與已結案的待辦還沒有資料庫的事實來源（見 lib/my-todo/real-todo.ts 檔頭），所以只有草稿有。
 */
async function readDeadlines(tx: OrgTx, record: CaseRecord, today: string): Promise<CaseDetailDeadline[]> {
  if (record.state !== 'draft' || record.currentContractId === null) return [];
  const contract = await getContract(tx, record.currentContractId);
  const deadline = draftDeadline(record.caseKind as CaseKind, contract?.review_delivered_on ?? null, today);
  return deadline ? [{ dueLabel: deadline.dueLabel, dueDate: deadline.dueDate, dueText: deadline.dueText, basis: deadline.basis }] : [];
}

/**
 * 案件成員的文件區（#952）：得讀縮減檢視的身分（包租與代管租賃的屋主、委託管理與委託租賃的委託人）才有，只列非草稿的合約。
 * 規則與文件頁的成員路徑同一個函式（memberReadsContractDoc）；這裡只決定要不要給連結，文件頁自己再檢查一次。
 */
async function readMemberDocuments(tx: OrgTx, record: CaseRecord): Promise<CaseDetailMemberDocument[]> {
  const { rows: mine } = await tx.query<{ relation: CaseMemberRelation }>(
    `SELECT DISTINCT relation FROM org.case_members WHERE case_id = $1 AND party_id = current_setting('app.party_id', true) AND valid_period @> now()`,
    [record.id],
  );
  if (!memberReadsContractDoc({ caseKind: record.caseKind, businessType: record.businessType }, mine.map((r) => r.relation))) return [];
  const { rows } = await tx.query<{ id: string; contract_type: ContractType; status: ContractStatus; fields: Contract['fields'] }>(
    `SELECT id, contract_type, status, fields FROM org.contracts WHERE case_id = $1 AND status <> 'draft' ORDER BY created_at, id`,
    [record.id],
  );
  return rows.map((r) => ({ contractId: r.id, title: documentNameOfBound(r.contract_type, r.fields), statusLabel: contractStatusLabel(r.status, r.contract_type) }));
}

/**
 * 主要動作（#945）：下一步那一項合約文件的操作，和文件頁用同一個函式（visibleDocActionKeys），再取案件詳情放的三種。
 * 前提沒有生效時（waiting），不放送簽、複製與缺項，只留簽署中合約的撤回：放棄案件要求先撤回送簽（#1668）。
 * 沒有權限、項目不是合約、或沒有動作也沒有缺項可列時回 undefined。
 */
async function readMainAction(tx: OrgTx, caseId: string, item: CaseDetailItem | undefined, waiting: boolean, now: Date, read: NonNullable<ReadCaseDetailInput['can']>['contractActions']): Promise<CaseMainAction | undefined> {
  if (!item?.documentId || !read) return undefined;
  const contract = await getContract(tx, item.documentId);
  if (!contract) return undefined;
  const permissions = await read(tx, contract.id);
  const canWrite = permissions.canWrite && !waiting;
  if (!canWrite && !permissions.canVoid) return undefined;
  const mandateItems = contract.contract_type === 'management' ? await getMandateItems(tx, contract.id) : null;
  // 送簽前檢查（#1116）：和送簽 API、文件頁同一份判斷。案件詳情整頁在一個交易內載入，判斷（產 PDF 算附件頁頁碼）也在這裡做，
  // 和 #951 起算附件頁頁碼的做法相同
  const check = canWrite && contract.status === 'draft' ? await checkContractSendForView(await loadSendFacts(tx, await contractAsSent(tx, contract)), null, now) : null;
  const sendPlan = check ? draftSendPlan({ contract, mandateItems, check }) : null;
  const shown = visibleDocActionKeys(contract.status, {
    canWrite,
    canVoid: permissions.canVoid,
    canSign: permissions.canSign,
    // 重寄、簽署連結與下載不在案件詳情，簽署任務在交易外讀，這裡不判斷
    hasCurrentSigner: false,
    paper: contract.signing_method === 'paper',
    canRefetch: permissions.canRefetch,
    sendable: sendPlan !== null && sendPlan.blockers.length === 0,
    copyable: !isCopySource(contract.status) || (await copyContractConflict(tx, caseId)) === null,
  });
  const keys = caseMainActionKeys(shown);
  const blocked = sendPlan !== null && sendPlan.blockers.length > 0;
  if (keys.length === 0 && !blocked) return undefined;
  return { contractId: contract.id, documentName: documentNameOfBound(contract.contract_type, contract.fields), keys, primary: primaryDocAction(shown), copyClosed: isCopyClosed(permissions), sendPlan };
}

/**
 * 文件項目列上的操作（#1047、#1084）：包租的附件二單獨重送、仲介成交的不動產說明書送簽、已簽檔下載、簽署中的撤回。
 * 判斷用送簽 API 的同一份檢查（prepareDisclosure、subleaseConsentBlockReason），所以按鈕停用的原因就是 API 會擋下的原因。
 * 有沒有權限由呼叫端傳入的合約操作權限決定；沒有時只給下載。
 */
async function readDocumentActions(tx: OrgTx, record: CaseRecord, now: Date, canWrite: boolean, canVoid: boolean): Promise<Record<string, CaseDetailDocumentAction>> {
  const out: Record<string, CaseDetailDocumentAction> = {};
  const inProgress = record.state === 'draft' || record.state === 'signing';
  for (const view of await loadCaseDocumentViews(tx, record)) {
    const key = REQUIREMENT_OF[view.type];
    // 撤回的確認視窗要寫已收到簽署通知的對象，只在簽署中才讀簽署任務
    const task = view.status === 'signing' && view.id !== null ? await findSignTask(tx, { type: view.type, id: view.id }) : null;
    const base = { type: view.type, documentId: view.id, status: view.status, canWrite, canVoid, caseSigning: record.state === 'signing', signers: task?.signers ?? [] };
    if (view.type === 'sublease_consent') {
      const contract = record.currentContractId === null ? null : await getContract(tx, record.currentContractId);
      const older = view.olderInSigning ? { documentId: view.olderInSigning, signers: (await findSignTask(tx, { type: view.type, id: view.olderInSigning }))?.signers ?? [] } : undefined;
      const blocked = view.canSend && contract?.contract_type === 'master_lease' ? (older ? CONSENT_IN_SIGNING_MESSAGE : subleaseConsentBlockReason(contract)) : null;
      const recipients = contract?.contract_type === 'master_lease' ? [{ role: '出租人', name: contract.fields.landlordName }] : [];
      out[key] = documentActionOf({ ...base, shown: view.canSend, blockedReason: blocked, recipients, older });
      continue;
    }
    const open = view.status === 'signing' || view.status === 'completed';
    const shown = inProgress && !open;
    const prepared = shown && canWrite ? await prepareDisclosure(tx, record.id, now) : null;
    out[key] = documentActionOf({
      ...base,
      shown,
      blockedReason: prepared && !prepared.ok ? prepared.message : null,
      recipients: prepared?.ok ? prepared.signers.map((s) => ({ role: s.title, name: s.name })) : [],
    });
  }
  return out;
}

/** 委託租賃案件的仲介成交區（#1048）。只有主辦的委託租賃案件、而且已有成交的租約時才帶。 */
async function readBrokering(tx: OrgTx, record: CaseRecord, now: Date, canEdit: boolean): Promise<{ brokering?: CaseDetailBrokering }> {
  const view = await loadBrokeringView(tx, record, now);
  if (!view) return {};
  return {
    brokering: {
      tasks: view.tasks.map((t) => ({
        leaseCaseId: t.leaseCaseId,
        label: shortUlid(t.leaseCaseId),
        draft: t.state === 'draft',
        brokerEmploymentId: t.brokerEmploymentId,
        brokerName: t.brokerName,
        disclosureStatus: t.disclosureStatus,
        disclosureFileName: t.disclosureFileName,
      })),
      candidates: view.candidates,
      canEdit,
    },
  };
}

/**
 * 放棄案件的入口（#1049）。樣子和舊版同一個函式（abandonPanelView）：還差什麼由 abandonBlocker 從案件的文件狀態算出。
 * 有沒有權限由呼叫端傳入（`case.abandon`）；這裡只決定畫面要不要給入口，真正的檢查在 POST /api/cases/[id]/abandon。
 */
async function readAbandon(tx: OrgTx, record: CaseRecord, canAbandon: boolean): Promise<{ abandon?: NonNullable<ReturnType<typeof abandonPanelView>> }> {
  if (!canAbandon) return {};
  const view = abandonPanelView({
    state: record.state,
    isHost: true,
    readOnly: false,
    canAbandon,
    abandonBlocker: abandonBlocker(await loadCaseSnapshot(tx, record), {}),
  });
  return view ? { abandon: view } : {};
}

/** 登入者能不能送簽這件案件的合約（和送簽 API 的 `contract.draft_send` 同一個身分判斷）。呼叫端沒傳權限函式時視為不能。 */
async function readCanWriteContract(tx: OrgTx, record: CaseRecord, read: NonNullable<ReadCaseDetailInput['can']>['contractActions']): Promise<boolean> {
  if (!read || record.currentContractId === null) return false;
  return (await read(tx, record.currentContractId)).canWrite;
}

export interface ReadCaseDetailInput {
  caseId: string;
  /** 現在。審閱期與契約期間都以它判斷；呼叫端傳入，這裡不讀時鐘。 */
  now: Date;
  /**
   * 呼叫端依身分與環境判定後傳入。不傳視為都不能：畫面不顯示對應的動作。
   * 這裡只決定畫面要不要給入口，真正的檢查在各動作的 route。
   */
  can?: {
    addCoLessee?: boolean;
    /** 指派經紀人與上傳不動產說明書（`mandate.broker_lease`，#1048）。不傳視為不能：仍看得到租約的狀態，沒有按鈕。 */
    brokering?: boolean;
    /** 放棄案件（`case.abandon`，#1049）：主辦組織的管理員與業務人員，案件在草稿或簽署中。不傳視為不能：不帶入口。 */
    abandon?: boolean;
    /** 終止委託（`mandate.terminate`，#1044）：主辦組織的管理員，委託管理或委託租賃案件在生效中。不傳視為不能：不帶終止入口。 */
    terminate?: boolean;
    /** 結束此案件（`case.release`，#1784）：主辦組織的管理員。不傳視為不能：看得到說明，沒有按鈕。 */
    release?: boolean;
    /** 撤回簽署中的附件二與不動產說明書（`contract.void`，#1084）。和送簽權限分開：委託無效時仍能撤回，才放棄得了案件。不傳視為不能：不帶撤回。 */
    voidDocument?: boolean;
    /** 重寄轉租通知（`sublease_owner_notice.send`，#1050）與記錄書面通知（`sublease_owner_notice.record`）。不傳視為不能：看得到狀態，沒有按鈕。 */
    /** 讀通知出租人的收件人、寄送紀錄與書面通知記錄（`sublease_owner_notice.read`）。不傳視為不能：不帶這一區。 */
    readOwnerNotice?: boolean;
    sendOwnerNotice?: boolean;
    recordOwnerNotice?: boolean;
    /**
     * 讀轉租同意確認書的交付狀態（`sublease_consent_delivery.read`，#1051）。不傳視為不能：不帶這一區。
     * 重寄與取得連結（`sublease_consent_delivery.send`）另外判斷。不傳視為不能：看得到狀態，沒有操作。
     */
    readConsentDelivery?: boolean;
    sendConsentDelivery?: boolean;
    /**
     * 登入者對一份合約的操作權限（#945）。和文件頁同一個函式（readDocPermissions），由呼叫端在已綁定身分的交易內傳入。
     * 不傳視為都不能：不帶主要動作。
     */
    contractActions?: (tx: OrgTx, contractId: string) => Promise<DocPermissions>;
    /**
     * 能不能讀這份合約的共有人同意書與摘要（`co_owner_consent.read`，管理員與業務人員，#1052）。唯讀成員不能，資料庫函式會拒絕，所以不能直接讀。
     * 不傳視為不能：這一區只顯示完成了沒有與原因。
     */
    coOwnerConsentRead?: (tx: OrgTx, contractId: string) => Promise<boolean>;
  };
}

/**
 * 讀一件案件的新版詳情。讀不到（不存在，或這個身分看不到）回 null。
 * 呼叫端必須先在同一個交易授權 `case.read_summary`。
 */
export async function readCaseDetail(tx: OrgTx, { caseId, now, can }: ReadCaseDetailInput): Promise<CaseDetailView | null> {
  const record = await getCase(tx, caseId);
  if (!record) return null;
  const today = taipeiDateOf(now);
  const { rows: current } = await tx.query<{ org: string | null }>(`SELECT nullif(current_setting('app.org_id', true), '') AS org`);
  const isHost = current[0]?.org === record.orgId;
  const host = (await getOrgName(tx, record.orgId)) ?? '';

  const allMembers = await listCaseMembers(tx, caseId);
  const members = allMembers.filter((m) => m.validUntil === null);
  // 案件成員區（#966）：關係、姓名、加入日與有效與否。email 只給主辦組織
  const memberRows: CaseDetailMember[] = allMembers.map((m) => ({
    id: m.id,
    relationLabel: CASE_MEMBER_RELATION_LABELS[m.relation],
    name: m.displayName,
    email: isHost ? m.email : null,
    partyId: isHost ? m.partyId : null,
    tenant: isTenantRelation(m.relation),
    joinedOn: taipeiDateOf(new Date(m.validFrom)),
    active: m.validUntil === null,
  }));
  const canAddCoLessee = isHost && record.kind === 'lease' && can?.addCoLessee === true;
  const kind = record.caseKind as CaseKind;
  const definition = BUSINESS_DEFINITIONS[kind];
  const state = statusPresentation('case', record.state);
  const period = record.termStart && record.termEnd ? [{ label: '期間', value: `${record.termStart} 至 ${record.termEnd}` }] : [];
  const created = { label: '建立時間', value: taipeiDateOf(new Date(record.createdAt)) };
  const baseFacts = [
    { label: '狀態', value: state.label },
    { label: '案件種類', value: caseNameOf(kind) },
    { label: '物件', value: record.title },
    { label: '主辦', value: host },
    ...memberFactsOf(kind, members.map((m) => ({ relation: m.relation, name: m.displayName })), isHost),
    ...period,
  ];

  // 不是主辦組織：讀不到前提與別的組織的文件，推導不出文件項目，只給概況
  if (!isHost) {
    const step = MEMBER_STEP[record.state];
    const { rows: mine } = await tx.query<{ relation: CaseMemberRelation }>(
      `SELECT DISTINCT relation FROM org.case_members WHERE case_id = $1 AND party_id = current_setting('app.party_id', true) AND valid_period @> now()`,
      [record.id],
    );
    const ownerConsent = await readOwnerMemberConsent(tx, record, mine.map((r) => r.relation));
    // 屋主的入口（#1784）：退租中與結算中，出租人要取消應收期別、結束此案件或記錄結算
    const ownerActions = record.kind === 'lease' && (record.state === 'move_out' || record.state === 'settling') && mine.some((r) => r.relation === 'lessor');
    return {
      id: record.id,
      title: record.title,
      kind,
      caseName: caseNameOf(kind),
      state: record.state,
      stateLabel: state.label,
      stateTone: state.tone,
      step,
      stepNumber: SPINE_STEPS.indexOf(step) + 1,
      host,
      nextStep: memberNextStep(record.state),
      prerequisites: [],
      progress: { done: 0, total: 0 },
      signingItems: [],
      otherItems: [],
      deadlines: [],
      facts: [...baseFacts, created],
      scope: 'member',
      memberDocuments: await readMemberDocuments(tx, record),
      members: memberRows,
      canAddCoLessee: false,
      canCorrectMemberEmail: false,
      ...(ownerConsent ? { coOwnerConsent: ownerConsent } : {}),
      ...(ownerActions ? { ownerActions: { href: ownerCaseHref(record.id) } } : {}),
    };
  }

  const mandate = mandateEndView({ kind, state: record.state, canTerminate: can?.terminate === true });
  const release = await readRelease(tx, record, can?.release === true);
  const endFact = mandate ? mandateEndFact({ state: record.state, termEnd: record.termEnd, today }) : null;
  // 前提是否生效與共有人同意有沒有完成：和案件列表同一個讀取（case-store/gate-facts，#484、#1052），步驟與下一步才會一致
  // 資料庫函式要求 today 是資料庫的今天，所以沒有連結的案件不呼叫它（沒有連結時它也回空）
  const linked = await readLinkedPrerequisites(tx, caseId);
  const prerequisiteFacts = linked.length === 0 ? [] : ((await loadPrerequisites(tx, [caseId], today)).get(caseId) ?? []);
  const consentMet = (await loadCoOwnerConsentMet(tx, [caseId])).get(caseId) ?? null;
  const links = linked.map((r) => ({ ...r, effective: prerequisiteFacts.find((p) => p.link === r.kind)?.effective ?? null, ended: prerequisiteFacts.some((p) => p.link === r.kind && p.ended) }));
  const documents = await readDocuments(tx, record, now);
  const consentKey = `${kind}.co_owner_consent`;
  const coOwned = kind !== 'sublease' && ((await readCoOwned(tx, caseId)) || documents.facts.some((d) => d.requirementKey === consentKey) || consentMet === false);
  const facts: CaseFacts = {
    caseKind: kind,
    state: record.state,
    conditions: {
      businessType: kind === 'lease' ? record.businessType : null,
      brokered: kind === 'lease' && (await isBrokeredCase(tx, caseId)),
      coOwned,
    },
    targetCount: await targetCount(tx, record),
    filledSeats: members.map((m) => m.relation),
    authorityConfirmed: await readAuthorityConfirmed(tx, record),
    prerequisites: prerequisiteFacts,
    // 共有人同意沒有簽署標的：用讀到的完成狀態換成同一組值（DocumentSubjectFacts 的說明），和案件列表相同
    documents: [
      ...documents.facts.filter((d) => d.requirementKey !== consentKey),
      ...(coOwned && consentMet === true && definition.documents.some((d) => d.key === consentKey)
        ? [{ requirementKey: consentKey, completionMethod: 'auto' as const, subject: { state: 'completed' as const, contentReady: true, deliveredOn: null } }]
        : []),
    ],
  };
  // 沒有答案（null）而且案件有來源申請時也要顯示：來源申請已經無效，畫面寫出原因，不能只是不顯示。
  // 來源申請無效只在送簽前才擋下操作：標的不是多位所有權人時，只有草稿才顯示。已放棄與已結束的案件，申請本來就會無效
  const showConsent = coOwned || (consentMet === null && record.state === 'draft' && (await readSourceRequestId(tx, caseId)) !== null);
  const coOwnerConsent = showConsent ? await readCoOwnerConsentView(tx, record, consentMet, can?.coOwnerConsentRead) : undefined;
  const otherOperator = new Set(links.filter((l) => l.own_case_kind === null).map((l) => l.kind));
  const parts = deriveDetailParts({ facts, now, day: (d) => d, otherOperator });
  const withDocument = (i: CaseDetailItem): CaseDetailItem => ({
    ...i,
    documentId: documents.contractIds.get(i.requirementKey) ?? null,
  });

  const prerequisites: CaseDetailPrerequisite[] = links.map((l) => {
    const effective = l.effective === true;
    if (l.own_case_kind === null) return { own: false, caseName: caseNameOf(caseModel.requirementsOf(kind, facts.conditions).prerequisites.find((p) => p.link === l.kind)?.caseKind ?? '') || '前提案件', effective };
    // 期間已過、排程還沒轉狀態時，不寫「生效中」又寫「已結束」
    const stateLabel = l.ended && l.own_state === 'active' ? '期間已過' : statusPresentation('case', l.own_state as CaseRecord['state']).label;
    return { own: true, caseName: caseNameOf(l.own_case_kind), effective, ...(l.ended ? { ended: true } : {}), stateLabel, caseId: l.prerequisite_case_id };
  });
  // 前提還沒有連結的案件：寫出還缺哪一種
  for (const b of caseModel.deriveBlockers(facts).filter((x) => !x.linked)) {
    prerequisites.push({ own: true, caseName: caseNameOf(b.caseKind), effective: false, stateLabel: '還沒有連結前提案件', caseId: null });
  }

  // 轉租案件的「轉租同意確認書的交付」區（#1051）：送簽之後，每位承租人與共同承租人各一列。先查案件種類，其他案件不讀
  const consentDelivery =
    record.caseKind === 'sublease' && can?.readConsentDelivery === true
      ? consentDeliveryView(await getConsentDeliveryStatus(tx, caseId), { send: can.sendConsentDelivery === true, correctEmail: canAddCoLessee, caseState: record.state })
      : null;
  // 轉租案件的「通知出租人」項目：狀態字、下一步與圖示換成寄送結果（#1050）
  const lessorNotice = documents.noticeStatus && can?.readOwnerNotice === true ? lessorNoticeView(documents.noticeStatus, { send: can?.sendOwnerNotice === true, record: can?.recordOwnerNotice === true }, today) : null;
  const withNotice = (i: CaseDetailItem): CaseDetailItem => (lessorNotice && i.requirementKey === 'sublease.lessor_notice' ? { ...i, ...lessorNoticeItemWords(lessorNotice) } : i);
  // 共有人同意書那一項：還沒完成時，下一步寫出原因（還缺同意、出面的屋主不在所有權部上、來源申請已經無效）
  const withConsentGap = (i: CaseDetailItem): CaseDetailItem => (coOwnerConsent?.gap && i.requirementKey === consentKey && i.status === 'todo' ? { ...i, next: CO_OWNER_GAP_TEXT[coOwnerConsent.gap] } : i);
  const signingItems = parts.signingItems.map(withDocument).map(withNotice).map(withConsentGap);
  // 續約（#1475）：只有主辦組織讀。來源案件有進行中的續約時與續約案件起租日已過時，下一步改寫
  const renewal = await readCaseRenewal(tx, record, today);
  // 主要動作的項目：先挑簽署中的合約，它要能撤回。共有人撤回同意（#1677）或委託結束之後（#1668），共有人同意那一項變成還沒完成，
  // 而且排在合約前面，所以不能只看下一步那一項。沒有合約在簽署中時是下一步那一項，和 nextStepOf 同一個挑法；前提沒有生效時沒有
  const waiting = parts.waiting.length > 0;
  const mainItem = signingItems.find((i) => i.documentId && i.status === 'signing') ?? (waiting ? undefined : signingItems.find((i) => i.status !== 'done' && i.next));
  // 已放棄、生效中與已結束的案件沒有簽約的動作
  const signingOver = record.state === 'aborted' || record.state === 'active' || parts.step === 'ended';
  const mainAction = signingOver ? undefined : await readMainAction(tx, record.id, mainItem, waiting, now, can?.contractActions);
  // 簽署中的文件可能不是案件目前的那一份（#1276 之前的舊資料），所以也看放棄案件的判斷，兩處的說明才一致
  const abandon = await readAbandon(tx, record, can?.abandon === true);
  const ended = parts.ended && { ...parts.ended, inSigning: parts.ended.inSigning || abandon.abandon?.mode === 'withdraw_first' };
  const otherItems = parts.otherItems.map(withDocument).map(withNotice).map(withConsentGap);
  return {
    id: record.id,
    title: record.title,
    kind,
    caseName: caseNameOf(kind),
    state: record.state,
    stateLabel: state.label,
    stateTone: state.tone,
    step: parts.step,
    stepNumber: parts.stepNumber,
    host,
    nextStep: renewalNextStep(record.state, renewal, today) ?? caseDetailNextStep({ kind, state: record.state, step: parts.step, waiting: parts.waiting, items: signingItems, ended }),
    prerequisites,
    progress: parts.progress,
    signingItems,
    otherItems,
    deadlines: await readDeadlines(tx, record, today),
    facts: [
      baseFacts[0],
      { label: '步驟', value: `${SPINE_STEP_LABELS[parts.step]}（第 ${parts.stepNumber}／${SPINE_STEPS.length} 步）` },
      ...baseFacts.slice(1),
      ...(endFact ? [endFact] : []),
      { label: '到簽約的進度', value: parts.progress.total > 0 ? `${parts.progress.done}/${parts.progress.total}` : '沒有要算的項目' },
      created,
    ],
    scope: 'host',
    members: memberRows,
    businessType: record.businessType ?? null,
    canAddCoLessee,
    // 更正 Email 和加入共同承租人是同一個動作（case_member.manage）與同一個案件條件
    canCorrectMemberEmail: canAddCoLessee,
    ...(mandate ? { mandateEnd: mandate } : {}),
    ...(release ? { release } : {}),
    ...(lessorNotice ? { lessorNotice } : {}),
    ...(consentDelivery ? { consentDelivery } : {}),
    ...(coOwnerConsent ? { coOwnerConsent } : {}),
    renewal,
    endSource: await readCaseEndSource(tx, record.id),
    ...(await readBrokering(tx, record, now, can?.brokering === true)),
    ...abandon,
    documentActions: await readDocumentActions(tx, record, now, await readCanWriteContract(tx, record, can?.contractActions), can?.voidDocument === true),
    ...(mainAction ? { mainAction } : {}),
  };
}
