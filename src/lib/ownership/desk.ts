import { appendAudit } from '../audit';
import type { FileStore } from '../file-store';
import { dispatchNotificationEmail, notify, type NotifyReceipt } from '../notifications';
import { establishedBody, establishedLinkPath, loadEstablishFacts, notifyEstablished } from '../mandate-requests/establish-notice';
import { newUlid } from '../pg/ulid';
import type { CaseRecordRef, OrgTx } from '../pg/with-tx';
import { deskTicket } from '../practice-entities/ticket';
import type { OwnershipRosterReview, OwnershipSubmissionView } from '../types';
import { businessMsBetween, isReviewOverdue } from './business-days';
import { precheckConflict, previewOutcome } from './conflict-repository';
import { readTranscriptBytes, type OpenFileResult } from './flows';
import { validateCheckForm, type CheckFormErrorField, type CheckFormOptions } from './forms';
import type { OutcomePreviewResult } from './outcome';
import { FAILED_NOTIFICATION_KIND, FAILED_NOTIFICATION_TITLE, LAPSED_NOTIFICATION, VERIFIED_NOTIFICATION, failedNotificationBody } from './messages';
import { ROSTER_MAX_ROWS } from './roster';
import { getNodeById, getSubmissionById, openTranscript, type OwnershipNodeView } from './repository';
import { getRosterForReview } from './roster-repository';
import { outcomeOfCheck } from './status';

// 審核台的出租權源核對（MIL-201，ADR-0026 決議 7，ADR-0028 決議 3）。
//
// 兩種交易：
// - platform：平台組織的 operator 脈絡。讀審核台項目標頭（登錄方組織 ID），資料庫函式先呼叫 assert_operator()。
// - inOrg：登錄方組織的 operator 脈絡（ADR-0026 決議 7）。工單號填審核台動作加項目 ID。
//   withTx 在同交易寫 operator.access 事件。讀送件、開原檔與判定都在這個交易內，稽核事件因此寫在登錄方的鏈，行為者是營運者。
// 判定人由資料庫從交易脈絡取，這裡沒有參數可以傳入。

export interface OperatorRuns {
  platform: <R>(ticketId: string, fn: (tx: OrgTx) => Promise<R>) => Promise<R>;
  /** record 是為了哪一筆案件資料進入。那件案件換過手時，存取紀錄記在現在的經手方（#1593）。不是為了特定案件時不帶。 */
  inOrg: <R>(orgId: string, ticketId: string, fn: (tx: OrgTx) => Promise<R>, record?: CaseRecordRef) => Promise<R>;
}

interface RawHeader {
  id: string;
  type: 'leasing_authority' | 'anchor_rekey';
  status: 'open' | 'resolved';
  resolution: string | null;
  subject_id: string;
  created_at: string;
  resolved_at: string | null;
  claimant_org_id: string;
  claimant_org_name: string | null;
  submission_id: string | null;
  claimed_key: { city_code: string; town_code: string; section_code: string; building_no: string; sub_no: string };
  city_name: string | null;
  town_name: string | null;
  section_name: string | null;
  section_sub_name: string | null;
  held: boolean;
  /** MIL-208：項目的衝突個案。沒有個案是 null。 */
  conflict_id: string | null;
  conflict_status: 'open' | 'decided' | null;
}

export interface OwnershipReviewHeader {
  id: string;
  type: 'leasing_authority' | 'anchor_rekey';
  status: 'open' | 'resolved';
  resolution: string | null;
  subjectId: string;
  createdAt: string;
  resolvedAt: string | null;
  claimantOrgId: string;
  claimantOrgName: string | null;
  submissionId: string | null;
  held: boolean;
  /** 衝突個案編號與狀態（MIL-208）。項目沒有個案時是 null。 */
  conflictId: string | null;
  conflictStatus: 'open' | 'decided' | null;
  claimedKey: { cityCode: string; townCode: string; sectionCode: string; buildingNo: string; subNo: string };
  claimedKeyNames: { cityName: string | null; townName: string | null; sectionName: string | null; sectionSubName: string | null };
}

/** 審核台項目標頭。項目不存在或不是出租權源、修正建號項目回 null。平台組織的 operator 脈絡。 */
export async function getReviewHeader(tx: OrgTx, itemId: string): Promise<OwnershipReviewHeader | null> {
  const { rows } = await tx.query<{ h: RawHeader | null }>('SELECT registry.ownership_review_item($1) AS h', [itemId]);
  const h = rows[0]?.h;
  if (!h) return null;
  return {
    id: h.id,
    type: h.type,
    status: h.status,
    resolution: h.resolution,
    subjectId: h.subject_id,
    createdAt: new Date(h.created_at).toISOString(),
    resolvedAt: h.resolved_at ? new Date(h.resolved_at).toISOString() : null,
    claimantOrgId: h.claimant_org_id,
    claimantOrgName: h.claimant_org_name,
    submissionId: h.submission_id,
    held: h.held,
    conflictId: h.conflict_id ?? null,
    conflictStatus: h.conflict_status ?? null,
    claimedKey: {
      cityCode: h.claimed_key.city_code,
      townCode: h.claimed_key.town_code,
      sectionCode: h.claimed_key.section_code,
      buildingNo: h.claimed_key.building_no,
      subNo: h.claimed_key.sub_no,
    },
    claimedKeyNames: { cityName: h.city_name, townName: h.town_name, sectionName: h.section_name, sectionSubName: h.section_sub_name },
  };
}

export interface OwnershipReviewDetail {
  item: {
    id: string;
    type: 'leasing_authority' | 'anchor_rekey';
    status: 'open' | 'resolved';
    resolution: string | null;
    createdAt: string;
    resolvedAt: string | null;
    /** 等待時間，毫秒，只算臺北時間的週一到週五。已結案的項目算到結案。 */
    waitingBusinessMs: number;
    /** 超過 1 個工作日。 */
    overdue: boolean;
    /** 兩項都相符，但別的組織對同一個鍵已有已驗證的節點，項目停在待處理。只有營運者看得到。 */
    held: boolean;
    /** 衝突個案編號與狀態（MIL-208）。有值時用 GET /api/desk/ownership/[id]/conflict 讀雙方並列的內容。 */
    conflictId: string | null;
    conflictStatus: 'open' | 'decided' | null;
  };
  claimantOrgName: string | null;
  /** 送件當下使用者看到的鍵，與謄本比對用。 */
  claimedKey: OwnershipReviewHeader['claimedKey'];
  claimedKeyNames: OwnershipReviewHeader['claimedKeyNames'];
  /** 修正建號項目沒有節點與送件。 */
  node: OwnershipNodeView | null;
  submission: OwnershipSubmissionView | null;
  /** 開啟原檔的路徑。每次開啟寫稽核事件。 */
  fileUrl: string | null;
  /** 所有權部（MIL-223）：通過核對時已記錄的，或被個案擋住時暫存的草稿。沒有記錄（還沒判定、判定不符、舊資料）是 null。 */
  roster: OwnershipRosterReview | null;
}

/** 審核台項目詳情。項目不存在回 null。 */
export async function getOwnershipReviewDetail(runs: OperatorRuns, itemId: string, now: Date): Promise<OwnershipReviewDetail | null> {
  const read = await runs.platform(deskTicket('ownership', itemId), async (tx) => {
    const h = await getReviewHeader(tx, itemId);
    return h ? { header: h, roster: h.type === 'leasing_authority' ? await getRosterForReview(tx, itemId) : null } : null;
  });
  if (!read) return null;
  const { header, roster } = read;
  const waitingEnd = header.resolvedAt ? new Date(header.resolvedAt) : now;
  const created = new Date(header.createdAt);
  let node: OwnershipNodeView | null = null;
  let submission: OwnershipSubmissionView | null = null;
  if (header.type === 'leasing_authority') {
    const loaded = await runs.inOrg(header.claimantOrgId, deskTicket('ownership', itemId), async (tx) => ({
      node: await getNodeById(tx, header.subjectId),
      submission: header.submissionId ? await getSubmissionById(tx, header.submissionId) : null,
    }));
    node = loaded.node;
    submission = loaded.submission;
  }
  return {
    item: {
      id: header.id,
      type: header.type,
      status: header.status,
      resolution: header.resolution,
      createdAt: header.createdAt,
      resolvedAt: header.resolvedAt,
      waitingBusinessMs: businessMsBetween(created, waitingEnd),
      overdue: isReviewOverdue(created, waitingEnd),
      held: header.held,
      conflictId: header.conflictId,
      conflictStatus: header.conflictStatus,
    },
    claimantOrgName: header.claimantOrgName,
    claimedKey: header.claimedKey,
    claimedKeyNames: header.claimedKeyNames,
    node,
    submission,
    fileUrl: submission ? `/api/desk/ownership/${itemId}/file` : null,
    roster,
  };
}

/** 營運者開啟項目的謄本原檔。資料庫函式在登錄方的鏈寫稽核事件（行為者是營運者），再讀檔。 */
export async function openOwnershipReviewFile(runs: OperatorRuns, itemId: string, store: FileStore): Promise<OpenFileResult> {
  const header = await runs.platform(deskTicket('ownership', itemId), (tx) => getReviewHeader(tx, itemId));
  if (!header || header.type !== 'leasing_authority' || !header.submissionId) return { status: 'not_found' };
  const submissionId = header.submissionId;
  const opened = await runs.inOrg(header.claimantOrgId, deskTicket('file', itemId), (tx) => openTranscript(tx, submissionId));
  if (!opened) return { status: 'not_found' };
  return readTranscriptBytes(store, opened);
}

/** 預覽的理由欄位用固定值。預覽不收理由，用共用的驗證可以保證所有權部與登記名義人的規則和判定相同。 */
const PREVIEW_REASON = '預覽';

export type PreviewFlowResult =
  | { status: 'ok'; preview: OutcomePreviewResult }
  | { status: 'invalid'; field: CheckFormErrorField; message: string; code?: string; rowIndex?: number }
  | { status: 'not_found' }
  | { status: 'already_resolved' };

/**
 * 預覽按下通過會得到的結果（MIL-225）。驗證與判定相同：兩項都相符時必須帶所有權部。
 * 全程在平台脈絡，唯讀，不進登錄方的組織，所以登錄方的鏈不會多一筆營運者存取事件。
 * 結果只代表現在。真正的結果由判定在鎖內重算，以判定為準。
 */
export async function previewOwnershipFlow(
  runs: OperatorRuns,
  itemId: string,
  raw: Record<string, unknown>,
  options: { now?: Date } = {},
): Promise<PreviewFlowResult> {
  const form = validateCheckForm({ ...raw, reason: PREVIEW_REASON }, { requireRoster: true, now: options.now });
  if (!form.ok) return { status: 'invalid', field: form.field, message: form.message, code: form.code, rowIndex: form.rowIndex };
  const { keyMatch, holderMatch, holderMasked, roster } = form.value;
  const preview = await runs.platform(deskTicket('preview', itemId), (tx) => previewOutcome(tx, itemId, { keyMatch, holderMatch, holderMasked, roster }));
  if (preview === null) return { status: 'not_found' };
  if (preview.outcome === 'resolved') return { status: 'already_resolved' };
  return { status: 'ok', preview };
}

export type DecideFlowResult =
  | { status: 'recorded'; outcome: 'verified' | 'failed' }
  /** 兩項都相符，但結果是規則 3 或規則 4：開個案。項目停在待處理，登錄的一方看不到任何變化。 */
  | { status: 'held' }
  /** 結果是規則 3（所有權變更），營運者還沒有第二道確認。什麼都沒寫，登錄的一方的組織也沒有進去過。 */
  | { status: 'unconfirmed' }
  | { status: 'invalid'; field: CheckFormErrorField; message: string; code?: string; rowIndex?: number }
  | { status: 'not_found' }
  | { status: 'already_resolved' };

/**
 * 判定出租權源。兩項比對各自記錄，判定人、時間與理由由資料庫記在判定紀錄。
 * 通過或不通過時，同交易寫稽核事件（rental_right.judge）並通知登錄的一方（站內）。held 不寫事件也不通知。
 * 兩項都相符時，資料庫照四條規則算結果（MIL-225，registry.classify_ownership_outcome）：
 *   規則 1 物件成立，規則 2 加入為共有人（申請人收到與規則 1 相同的通知），回 recorded 與 verified。
 *   規則 3（所有權變更，MIL-225 資料段二）：換成新的所有權部，對應列不存在的組織失效並收到固定文字的站內通知，申請人收到與規則 1 相同的通知，
 *   回 recorded 與 verified。必須有營運者的第二道確認（confirmOwnershipChange），沒有時什麼都不寫，回 unconfirmed。
 *   規則 4 與規則 3 無法分辨的情況建立衝突個案（MIL-208），回 held。
 * 偵測在平台脈絡，判定在鎖內重算一次，兩次結果不同時以判定為準。
 * 沒有第二道確認時，先在平台脈絡預覽一次。結果是所有權變更就直接回 unconfirmed，不進登錄方的組織，所以登錄方的鏈沒有存取事件。
 */
export async function decideOwnershipFlow(
  runs: OperatorRuns,
  itemId: string,
  raw: Record<string, unknown>,
  options: Pick<CheckFormOptions, 'requireRoster'> & {
    now?: Date;
    confirmOwnershipChange?: boolean;
    /** 物件成立（結果是 verified）、決定的交易提交之後呼叫，參數是登錄方的組織 ID（MIL-261：代辦申請立刻補送）。呼叫端必須保證它不丟例外。 */
    onEstablished?: (claimantOrgId: string) => Promise<void>;
  } = {},
): Promise<DecideFlowResult> {
  const form = validateCheckForm(raw, { requireRoster: options.requireRoster, now: options.now });
  if (!form.ok) return { status: 'invalid', field: form.field, message: form.message, code: form.code, rowIndex: form.rowIndex };
  const { keyMatch, holderMatch, holderMasked, reason, roster } = form.value;
  const confirmChange = options.confirmOwnershipChange === true;

  // 衝突偵測在平台脈絡完成，和讀標頭同一個交易（MIL-208）。有衝突時整個判定到此為止，不進登錄方的組織：
  // 進去會在登錄方的鏈多一筆營運者存取事件，登錄方就能分辨「營運者還沒判定」與「判定被停住」。
  const first = await runs.platform(deskTicket('ownership', itemId), async (tx) => {
    const header = await getReviewHeader(tx, itemId);
    if (!header || header.type !== 'leasing_authority') return { header: null, held: false, unconfirmed: false };
    if (header.status !== 'open') return { header, held: false, unconfirmed: false };
    const held = (await precheckConflict(tx, itemId, { keyMatch, holderMatch, holderMasked, reason, roster }, newUlid())) === 'held';
    if (held || confirmChange || outcomeOfCheck({ keyMatch, holderMatch }) === 'failed') return { header, held, unconfirmed: false };
    const preview = await previewOutcome(tx, itemId, { keyMatch, holderMatch, holderMasked, roster });
    return { header, held, unconfirmed: preview?.outcome === 'ownership_change' };
  });
  const header = first.header;
  if (!header) return { status: 'not_found' };
  if (header.status !== 'open') return { status: 'already_resolved' };
  if (first.held) return { status: 'held' };
  if (first.unconfirmed) return { status: 'unconfirmed' };

  // 規則 3 的失效通知：內容固定，通知編號由這裡預先產生（資料庫沒有 ULID 產生器），函式依序取用。其他結果用不到
  const changeNotice = confirmChange
    ? { kind: LAPSED_NOTIFICATION.kind, title: LAPSED_NOTIFICATION.title, body: LAPSED_NOTIFICATION.body, ids: Array.from({ length: ROSTER_MAX_ROWS }, () => newUlid()) }
    : null;

  // 提交之後才寄 email（交易內沒有外部呼叫）。失敗的列留在 outbox，由排程重試
  const emails: NotifyReceipt[] = [];
  const result = await runs.inOrg(header.claimantOrgId, deskTicket('decide', itemId), async (tx): Promise<DecideFlowResult> => {
    const { rows } = await tx.query<{ outcome: string; node_id: string | null; property_id: string | null }>(
      'SELECT outcome, node_id, property_id FROM registry.decide_ownership_check($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb)',
      [itemId, keyMatch, holderMatch, holderMasked, reason, newUlid(), roster ? JSON.stringify(roster) : null, confirmChange, changeNotice ? JSON.stringify(changeNotice) : null],
    );
    const row = rows[0];
    switch (row.outcome) {
      case 'not_found':
        return { status: 'not_found' };
      case 'already_resolved':
        return { status: 'already_resolved' };
      case 'held':
        return { status: 'held' };
      case 'needs_confirmation':
        return { status: 'unconfirmed' };
    }
    const outcome = row.outcome as 'verified' | 'failed';
    await appendAudit(tx, {
      action: 'rental_right.judge',
      object: { type: 'ownership_node', id: row.node_id! },
      payload: { outcome, key_match: keyMatch, holder_match: holderMatch },
    });
    // 通過而且有所有權部時，資料庫已在同一個交易記錄。稽核事件只放類型、列數與列印日期，不放遮罩姓名
    if (outcome === 'verified' && roster) {
      await appendAudit(tx, {
        action: 'ownership.roster.record',
        object: { type: 'ownership_node', id: row.node_id! },
        payload: { ownership_type: roster.ownership_type, row_count: roster.rows.length, printed_on: roster.printed_on },
      });
    }
    const linkPath = row.property_id ? `/properties/${row.property_id}` : undefined;
    if (outcome === 'verified') {
      // 物件成立（MIL-224）：站內通知維持，加寄 email 給屋主自己。屋主有一份還沒送出而且連結還有效的申請時，多一句提示，連結指到申請頁
      const facts = await loadEstablishFacts(tx, row.node_id!, new Date());
      emails.push(
        ...(await notifyEstablished(
          tx,
          {
            kind: VERIFIED_NOTIFICATION.kind,
            title: VERIFIED_NOTIFICATION.title,
            body: establishedBody(VERIFIED_NOTIFICATION.body, facts.hint),
            linkPath: establishedLinkPath(linkPath, facts.hint),
            inApp: true,
          },
          facts,
        )),
      );
    } else {
      await notify(tx, {
        kind: FAILED_NOTIFICATION_KIND,
        title: FAILED_NOTIFICATION_TITLE,
        body: failedNotificationBody({ keyMatch, holderMatch }),
        linkPath,
      });
    }
    return { status: 'recorded', outcome };
  });
  for (const receipt of emails) await dispatchNotificationEmail(header.claimantOrgId, receipt.outboxId).catch(() => undefined);
  if (result.status === 'recorded' && result.outcome === 'verified' && options.onEstablished) {
    await options.onEstablished(header.claimantOrgId).catch((e: unknown) => console.error('[ownership] 物件成立後的收尾失敗', e instanceof Error ? e.message : e));
  }
  return result;
}
