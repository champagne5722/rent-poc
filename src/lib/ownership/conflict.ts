import type { FileStore } from '../file-store';
import { dispatchNotificationEmail, type NotifyReceipt } from '../notifications';
import { establishedBody, loadEstablishFacts, notifyEstablished, type PendingRequestHint } from '../mandate-requests/establish-notice';
import { newUlid } from '../pg/ulid';
import { deskTicket } from '../practice-entities/ticket';
import type { OwnershipConflictBasis, OwnershipConflictDecision, OwnershipConflictDecisionPreview, OwnershipConflictView } from '../types';
import type { ConflictBlockCode } from './conflict-decision';
import { decideConflict, getConflict, insertContact, previewDecision, type ConflictLapsedNotice, type ConflictNotice } from './conflict-repository';
import {
  CONFLICT_DECISIONS,
  matchesOfBasis,
  validateConflictDecisionForm,
  validateContactForm,
  type ConflictDecisionField,
  type ContactFormField,
} from './conflict-forms';
import { getReviewHeader, type OperatorRuns } from './desk';
import { readTranscriptBytes, type OpenFileResult } from './flows';
import {
  FAILED_NOTIFICATION_KIND,
  FAILED_NOTIFICATION_TITLE,
  LAPSED_NOTIFICATION,
  VERIFIED_NOTIFICATION,
  failedNotificationBody,
} from './messages';
import { ROSTER_MAX_ROWS } from './roster';
import { getSubmissionById, openTranscript } from './repository';

// 兩方都通過核對時，營運者處理衝突的流程（MIL-208，ADR-0028 決議 4，ADR-0025 決議 11）。
// route 只負責認證與解析請求，這裡把資料庫函式和「交易外的事」接起來。
//
// 與後來的一方有關的規則：
// - 讀衝突個案（getConflictFlow）只讀平台的 registry 表和先前的一方的組織。不進後來的一方的組織，
//   所以後來的一方的鏈不會因為營運者看了衝突而多事件。後來的一方的取得時間在項目詳情（GET /api/desk/ownership/[id]）。
// - 聯絡紀錄（recordContactFlow）只在平台脈絡，不進任何一方的組織。
// - 決定（decideConflictFlow）在後來的一方的 operator 脈絡，工單號與一般判定相同（desk:decide:<項目編號>）。
//   先前的一方的存取事件、失效與通知由資料庫函式在同一個交易處理。

export type GetConflictResult = { status: 'ok'; conflict: OwnershipConflictView } | { status: 'not_found' };

/** 衝突個案的並列內容。先前的一方的取得時間要讀它的組織（寫一筆營運者存取事件到它的鏈，工單號只含它自己的節點 ID）。 */
export async function getConflictFlow(runs: OperatorRuns, itemId: string): Promise<GetConflictResult> {
  const conflict = await runs.platform(deskTicket('ownership', itemId), (tx) => getConflict(tx, itemId));
  if (!conflict) return { status: 'not_found' };
  const earlier = conflict.earlier;
  if (earlier.submissionId) {
    const submissionId = earlier.submissionId;
    const submission = await runs.inOrg(earlier.orgId, deskTicket('ownership', earlier.nodeId), (tx) => getSubmissionById(tx, submissionId));
    if (submission) earlier.acquiredAt = submission.acquired_at;
  }
  return { status: 'ok', conflict };
}

export type RecordContactResult =
  | { status: 'recorded'; contactId: string }
  | { status: 'invalid'; field: ContactFormField; message: string }
  | { status: 'not_found' }
  /** 個案已決定，不能再記聯絡（#1521）。什麼都沒寫。 */
  | { status: 'decided' };

/** 記一筆聯絡。記錄人由資料庫從交易脈絡取。 */
export async function recordContactFlow(runs: OperatorRuns, itemId: string, raw: Record<string, unknown>, now: Date = new Date()): Promise<RecordContactResult> {
  const form = validateContactForm(raw, now);
  if (!form.ok) return { status: 'invalid', field: form.field, message: form.message };
  const contactId = newUlid();
  const result = await runs.platform(deskTicket('contact', itemId), (tx) => insertContact(tx, itemId, contactId, form.value));
  if (result === 'recorded') return { status: 'recorded', contactId };
  return { status: result };
}

export type DecideConflictResult =
  | { status: 'decided'; decision: OwnershipConflictDecision; affectedCaseCount: number; lapsedCount: number }
  | { status: 'invalid'; field: ConflictDecisionField; message: string }
  | { status: 'not_found' }
  | { status: 'already_decided' }
  /** 後來的成立沒帶第二道確認（confirm_ownership_change）。什麼都沒寫。 */
  | { status: 'unconfirmed' }
  /** 這個決定現在不能做，什麼都沒寫。code 是 409 的錯誤碼。 */
  | { status: 'blocked'; code: ConflictBlockCode }
  /** 資料庫拒絕：個案或節點的狀態已變。 */
  | { status: 'rejected'; message: string };

/** 後來的成立失效通知的內容。通知編號先產生 ROSTER_MAX_ROWS 個（資料庫沒有 ULID 產生器），函式依序取用，用多少是多少。 */
function lapsedNotice(): ConflictLapsedNotice {
  return { ...LAPSED_NOTIFICATION, ids: Array.from({ length: ROSTER_MAX_ROWS }, () => newUlid()) };
}

/** 三種決定各自要寄的站內通知。後來的一方的內容和一般判定完全相同；先前的一方只有後來的成立時有，每個失效的節點一則。 */
export function noticesFor(
  decision: OwnershipConflictDecision,
  basis: OwnershipConflictBasis | null,
  /** 後來的一方有一份還沒送出的申請時，成立通知多一段提示（MIL-224）。連結仍是物件頁，資料庫函式寫通知時固定。 */
  hint: PendingRequestHint | null = null,
): { later: ConflictNotice; earlier: ConflictLapsedNotice | null } {
  if (decision === 'later_rejected') {
    return {
      later: { id: newUlid(), kind: FAILED_NOTIFICATION_KIND, title: FAILED_NOTIFICATION_TITLE, body: failedNotificationBody(matchesOfBasis(basis!)) },
      earlier: null,
    };
  }
  return {
    later: { id: newUlid(), ...VERIFIED_NOTIFICATION, body: establishedBody(VERIFIED_NOTIFICATION.body, hint) },
    earlier: decision === 'later_prevails' ? lapsedNotice() : null,
  };
}

/**
 * 營運者決定（MIL-225 資料段三）。先前的一方既有的案件與合約不自動取消，回傳進行中的案件數給營運者看。
 * 後來的成立必須帶第二道確認（options.confirmOwnershipChange），沒帶時什麼都不寫，回 unconfirmed。
 * 資料庫在鎖內算出決定會做什麼：不能做時回 blocked 與 409 的錯誤碼（draft_older_than_roster、coexist_roster_mismatch、conflict_needs_reopen），什麼都不寫。
 */
export async function decideConflictFlow(
  runs: OperatorRuns,
  itemId: string,
  raw: Record<string, unknown>,
  options: {
    confirmOwnershipChange?: boolean;
    /** 後來的一方成立（後來的成立、並存）、決定的交易提交之後呼叫，參數是後來的一方的組織 ID（MIL-261：代辦申請立刻補送）。呼叫端必須保證它不丟例外。 */
    onEstablished?: (claimantOrgId: string) => Promise<void>;
  } = {},
): Promise<DecideConflictResult> {
  const form = validateConflictDecisionForm(raw);
  if (!form.ok) return { status: 'invalid', field: form.field, message: form.message };
  const { decision, reason, basis } = form.value;
  const confirm = options.confirmOwnershipChange === true;
  // 先在平台脈絡預覽（和讀標頭同一個交易）。決定不能做、或後來的成立沒帶確認時，直接回，不進後來的一方的組織，
  // 所以它的鏈不會因為被擋下的嘗試多一筆營運者存取事件。資料庫在鎖內會再算一次，以那一次為準
  const first = await runs.platform(deskTicket('ownership', itemId), async (tx) => {
    const h = await getReviewHeader(tx, itemId);
    if (!h || h.type !== 'leasing_authority' || !h.conflictId || h.conflictStatus === 'decided') return { header: h, preview: null };
    return { header: h, preview: await previewDecision(tx, itemId, decision) };
  });
  const header = first.header;
  if (!header || header.type !== 'leasing_authority' || !header.conflictId) return { status: 'not_found' };
  if (header.conflictStatus === 'decided' || first.preview?.status === 'decided') return { status: 'already_decided' };
  if (first.preview && !first.preview.allowed && first.preview.blockCode) return { status: 'blocked', code: first.preview.blockCode };
  if (decision === 'later_prevails' && !confirm) return { status: 'unconfirmed' };

  // 後來的一方成立時（後來的成立、並存），加寄 email 給屋主自己（MIL-224）。提交之後才寄
  const emails: NotifyReceipt[] = [];
  try {
    const row = await runs.inOrg(header.claimantOrgId, deskTicket('decide', itemId), async (tx) => {
      // 站內通知由資料庫函式寫（連結固定指向物件頁），這裡先查提示，放進通知本文；email 在決定成功之後由這裡寫
      const facts = decision === 'later_rejected' ? null : await loadEstablishFacts(tx, header.subjectId, new Date());
      const decided = await decideConflict(tx, itemId, { decision, reason, basis }, newUlid(), noticesFor(decision, basis, facts?.hint ?? null), confirm);
      if (facts && (decided.outcome === 'later_prevails' || decided.outcome === 'coexist')) {
        emails.push(
          ...(await notifyEstablished(
            tx,
            { kind: VERIFIED_NOTIFICATION.kind, title: VERIFIED_NOTIFICATION.title, body: establishedBody(VERIFIED_NOTIFICATION.body, facts.hint), inApp: false },
            facts,
          )),
        );
      }
      return decided;
    });
    for (const receipt of emails) await dispatchNotificationEmail(header.claimantOrgId, receipt.outboxId).catch(() => undefined);
    switch (row.outcome) {
      case 'not_found':
        return { status: 'not_found' };
      case 'already_decided':
        return { status: 'already_decided' };
      case 'needs_confirmation':
        return { status: 'unconfirmed' };
      case 'draft_older_than_roster':
      case 'coexist_roster_mismatch':
      case 'conflict_needs_reopen':
        return { status: 'blocked', code: row.outcome };
    }
    if ((row.outcome === 'later_prevails' || row.outcome === 'coexist') && options.onEstablished) {
      await options.onEstablished(header.claimantOrgId).catch((e: unknown) => console.error('[ownership] 物件成立後的收尾失敗', e instanceof Error ? e.message : e));
    }
    return { status: 'decided', decision: row.outcome, affectedCaseCount: row.affectedCaseCount, lapsedCount: row.lapsedCount };
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string };
    if (code === '55000' || code === '0A000') return { status: 'rejected', message: message ?? '無法決定' };
    throw error;
  }
}

export type PreviewConflictResult =
  | { status: 'ok'; preview: OwnershipConflictDecisionPreview }
  | { status: 'invalid'; field: 'decision'; message: string }
  | { status: 'not_found' };

/**
 * 預覽一種決定會做什麼（MIL-225 資料段三）。平台脈絡，唯讀：不進登錄方的組織，所以登錄方的鏈沒有存取事件，也不寫任何表。
 * 回這個決定能不能做、不能做的錯誤碼、需不需要第二道確認、會失效的節點數與這些組織進行中的案件總數。結果只代表現在。
 */
export async function previewConflictFlow(runs: OperatorRuns, itemId: string, raw: { decision?: unknown }): Promise<PreviewConflictResult> {
  const decision = CONFLICT_DECISIONS.find((d) => d === raw.decision);
  if (!decision) return { status: 'invalid', field: 'decision', message: '請選擇三種決定之一' };
  const preview = await runs.platform(deskTicket('ownership', itemId), (tx) => previewDecision(tx, itemId, decision));
  return preview ? { status: 'ok', preview } : { status: 'not_found' };
}

/** 營運者開啟先前的一方的謄本原檔。資料庫函式在先前的一方的鏈寫稽核事件（vault.read，行為者是營運者），再讀檔。 */
export async function openConflictPeerFile(runs: OperatorRuns, itemId: string, store: FileStore): Promise<OpenFileResult> {
  const conflict = await runs.platform(deskTicket('ownership', itemId), (tx) => getConflict(tx, itemId));
  const earlier = conflict?.earlier;
  if (!earlier?.submissionId) return { status: 'not_found' };
  const submissionId = earlier.submissionId;
  const opened = await runs.inOrg(earlier.orgId, deskTicket('file', earlier.nodeId), (tx) => openTranscript(tx, submissionId));
  if (!opened) return { status: 'not_found' };
  return readTranscriptBytes(store, opened);
}
