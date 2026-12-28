import { appendAudit } from '../audit';
import { latestConsent } from '../consent';
import { buildObjectKey, sha256Hex, type FileStore } from '../file-store';
import { notify } from '../notifications';
import { withTx } from '../pg/database';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { deskTicket } from '../practice-entities/ticket';
import { EVIDENCE_EXTENSIONS } from '../practice-entities/rules';
import type { AnchorRekeyBlocker, AnchorRekeyKey, AnchorRekeyReview, PropertyAnchorRekey } from '../types';
import { getReviewHeader, openOwnershipReviewFile, type OperatorRuns } from './desk';
import { checkTranscriptFile, readTranscriptBytes, type OpenFileResult, type OwnershipActor, type OwnershipFlowDeps, type TranscriptUpload } from './flows';
import {
  REKEY_APPROVED_NOTIFICATION,
  REKEY_BLOCKER_MESSAGES,
  REKEY_NEEDS_TRANSCRIPT_MESSAGE,
  REKEY_REJECTED_NOTIFICATION_KIND,
  REKEY_REJECTED_NOTIFICATION_TITLE,
  rekeyRejectedBody,
} from './messages';
import { lookupAnchor, TRANSCRIPT_NOTICE, type OpenedTranscript } from './repository';
import { keepVaultReadAudit } from '../audit/vault-read';

// 已成立物件的修正建號：申請人補傳新謄本與讀結果，營運者核准或駁回（MIL-219，ADR-0031）。
// 資料庫函式在 migration 0030_properties。這裡只接線：route 負責認證與授權，這裡負責檔案、交易與通知。
// 規則：
// - 申請人的函式只讀自己組織的資料。新建號有沒有人持有，申請人的回應看不出來（ADR-0028 決議 1）。
// - 核准是否被擋下，由資料庫在鎖內決定，這裡不重算。
// - 交易內不做外部 I/O：先寫檔，再開交易登記，登記沒成功就刪檔（與 flows.ts 的送件相同）。

// ---------------------------------------------------------------------------
// 申請人

interface RawState {
  state: PropertyAnchorRekey['status'];
  claimed_key: AnchorRekeyKey | null;
  has_transcript: boolean;
  transcript_file_name: string | null;
  reject_reason: string | null;
  decided_at: Date | string | null;
}

/**
 * 申請人讀最新一筆修正建號。物件不存在（含別的組織的、業者因為申請而看得到的）回 null，與找不到物件相同。
 * 資料庫函式只回呼叫者自己組織的項目。
 */
export async function getRekeyState(tx: OrgTx, propertyId: string): Promise<PropertyAnchorRekey | null> {
  const anchor = await lookupAnchor(tx, propertyId);
  if (!anchor || anchor.viaRequest) return null;
  let rows: RawState[];
  try {
    ({ rows } = await tx.query<RawState>('SELECT * FROM registry.anchor_rekey_state($1)', [anchor.anchorId]));
  } catch (error) {
    if ((error as { code?: string }).code === 'P0002') return null;
    throw error;
  }
  const row = rows[0];
  if (!row) return null;
  return {
    status: row.state,
    claimed_key: row.claimed_key,
    has_transcript: row.has_transcript,
    transcript_file_name: row.transcript_file_name,
    reject_reason: row.reject_reason,
    decided_at: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    message: row.state === 'pending' && !row.has_transcript ? REKEY_NEEDS_TRANSCRIPT_MESSAGE : null,
  };
}

export type RekeyTranscriptResult =
  | { status: 'attached'; transcriptId: string }
  | { status: 'invalid'; field: 'file'; message: string }
  | { status: 'not_found' }
  | { status: 'archived' }
  | { status: 'consent_required' }
  /** 這個物件沒有開著的修正建號。先送出修正，再補傳謄本。 */
  | { status: 'no_open_request' }
  /** 申請組織在這個物件沒有已核對的節點。 */
  | { status: 'not_verified' };

/**
 * 申請人為開著的修正建號補傳新謄本。檔案只收 PDF、PNG、JPEG（以內容判斷），10 MB 內。
 * 必須先同意謄本個資告知（與第一次送謄本相同）。已有補傳的檔案時換成新的。
 * 不查新建號有沒有人持有：回應只取決於自己組織的資料。
 */
export async function attachRekeyTranscriptFlow(
  actor: OwnershipActor,
  propertyId: string,
  upload: TranscriptUpload | null,
  deps: Pick<OwnershipFlowDeps, 'store'>,
): Promise<RekeyTranscriptResult> {
  const file = checkTranscriptFile(upload);
  if (!file.ok) return { status: 'invalid', field: 'file', message: file.message };

  const ctx = { kind: 'org', orgId: actor.orgId, partyId: actor.partyId } as const;
  const pre = await withTx(ctx, async (tx) => {
    const anchor = await lookupAnchor(tx, propertyId);
    if (!anchor || anchor.viaRequest) return { ok: false as const, status: 'not_found' as const };
    if (anchor.archived) return { ok: false as const, status: 'archived' as const };
    const consent = await latestConsent(tx, { notice: TRANSCRIPT_NOTICE, subject: { partyId: actor.partyId } });
    if (!(consent?.decision === 'agree' && consent.isCurrentVersion)) return { ok: false as const, status: 'consent_required' as const };
    return { ok: true as const, anchorId: anchor.anchorId };
  });
  if (!pre.ok) return { status: pre.status };

  const id = newUlid();
  const key = buildObjectKey(actor.orgId, 'rekey-transcripts', `${id}.${EVIDENCE_EXTENSIONS[file.value.contentType]}`);
  await deps.store.write(key, file.value.bytes, { contentType: file.value.contentType });
  try {
    const result = await withTx(ctx, async (tx): Promise<RekeyTranscriptResult> => {
      const { rows } = await tx.query<{ outcome: string; transcript_id: string | null }>(
        'SELECT * FROM registry.attach_rekey_transcript($1, $2, $3, $4, $5, $6, $7)',
        [pre.anchorId, id, key, sha256Hex(file.value.bytes), file.value.bytes.length, file.value.contentType, file.value.fileName],
      );
      const row = rows[0];
      if (row?.outcome === 'no_open_request') return { status: 'no_open_request' };
      if (row?.outcome === 'not_verified') return { status: 'not_verified' };
      await appendAudit(tx, {
        action: 'anchor.rekey.transcript',
        object: { type: 'anchor_rekey_item', id },
        payload: { transcript_id: id, byte_size: file.value.bytes.length },
      });
      return { status: 'attached', transcriptId: id };
    });
    if (result.status !== 'attached') await discard(deps.store, key, id);
    return result;
  } catch (error) {
    await discard(deps.store, key, id);
    // 物件不存在或檔案資訊有誤：與找不到物件相同。交易已中止，由 withTx 回滾
    const code = (error as { code?: string }).code;
    if (code === 'P0002') return { status: 'not_found' };
    throw error;
  }
}

/** 最佳努力刪除。登記沒成功時用，刪不掉只留 log，孤兒檔沒有中繼資料指到它。 */
async function discard(store: FileStore, key: ReturnType<typeof buildObjectKey>, id: string): Promise<void> {
  try {
    await store.delete(key);
  } catch (error) {
    console.error('[ownership] 孤兒修正建號謄本檔刪除失敗', id, error);
  }
}

// ---------------------------------------------------------------------------
// 營運者

interface RawDetail {
  item_id: string;
  status: 'open' | 'resolved';
  current_key: AnchorRekeyKey;
  claimed_key: AnchorRekeyKey;
  holder_masked: string | null;
  has_transcript: boolean;
  transcript_file_name: string | null;
  reject_reason: string | null;
  blocker: AnchorRekeyBlocker | null;
}

/** 營運者讀修正建號項目的內容。必須在申請組織的 operator 脈絡內。項目不存在或不是這個組織的回 null。 */
export async function getRekeyDetail(tx: OrgTx, itemId: string): Promise<AnchorRekeyReview | null> {
  const { rows } = await tx.query<{ d: RawDetail | null }>('SELECT registry.anchor_rekey_detail($1) AS d', [itemId]);
  const d = rows[0]?.d;
  if (!d) return null;
  return {
    current_key: d.current_key,
    claimed_key: d.claimed_key,
    holder_masked: d.holder_masked,
    has_transcript: d.has_transcript,
    transcript_file_name: d.transcript_file_name,
    reject_reason: d.reject_reason,
    blocker: d.blocker,
    blocker_message: d.blocker ? (REKEY_BLOCKER_MESSAGES[d.blocker as keyof typeof REKEY_BLOCKER_MESSAGES] ?? null) : null,
  };
}

/**
 * 審核台項目詳情裡修正建號的部分。項目不是修正建號、不存在回 null。
 * 在申請組織的 operator 脈絡內讀，工單號與出租權源項目的詳情相同（申請組織的鏈多一筆營運者存取事件）。
 */
export async function getRekeyReview(runs: OperatorRuns, itemId: string): Promise<AnchorRekeyReview | null> {
  const header = await runs.platform(deskTicket('ownership', itemId), (tx) => getReviewHeader(tx, itemId));
  if (!header || header.type !== 'anchor_rekey') return null;
  return runs.inOrg(header.claimantOrgId, deskTicket('ownership', itemId), (tx) => getRekeyDetail(tx, itemId));
}

/** 營運者開啟新謄本原檔。資料庫函式同交易在申請組織的鏈寫 vault.read，之後才回 key。沒有謄本回 null，且不寫事件。 */
export async function openRekeyTranscript(tx: OrgTx, itemId: string): Promise<OpenedTranscript | null> {
  const { rows } = await tx.query<{ object_key: string; sha256: string; content_type: string; file_name: string }>(
    'SELECT object_key, sha256, content_type, file_name FROM registry.read_rekey_transcript($1)',
    [itemId],
  );
  if (!rows[0]) return null;
  keepVaultReadAudit();
  return { key: rows[0].object_key, sha256: rows[0].sha256, contentType: rows[0].content_type, fileName: rows[0].file_name };
}

/** 營運者開啟修正建號項目的新謄本。項目不是修正建號、還沒補傳謄本都回 not_found。 */
export async function openRekeyReviewFile(runs: OperatorRuns, itemId: string, store: FileStore): Promise<OpenFileResult> {
  const header = await runs.platform(deskTicket('ownership', itemId), (tx) => getReviewHeader(tx, itemId));
  if (!header || header.type !== 'anchor_rekey') return { status: 'not_found' };
  const opened = await runs.inOrg(header.claimantOrgId, deskTicket('file', itemId), (tx) => openRekeyTranscript(tx, itemId));
  if (!opened) return { status: 'not_found' };
  return readTranscriptBytes(store, opened);
}

export type RekeyDecisionInput = { verdict: unknown; keyMatch: unknown; holderMatch: unknown; reason: unknown };

export type DecideRekeyResult =
  | { status: 'approved' }
  /** 申請的新建號與現在的建號相同，什麼都沒改。 */
  | { status: 'unchanged' }
  | { status: 'rejected' }
  /** 核准被擋下，項目不動。營運者只能駁回。 */
  | { status: 'blocked'; reason: AnchorRekeyBlocker; message: string }
  | { status: 'checks_failed'; field: 'key_match' | 'holder_match' }
  | { status: 'invalid'; field: 'verdict' | 'key_match' | 'holder_match' | 'reason'; message: string }
  | { status: 'not_found' }
  | { status: 'already_resolved' };

/** 駁回原因：1 到 200 字，單行，不含證號或 6 位以上連續數字。規則與資料庫函式相同，這裡先擋是為了回清楚的錯誤。 */
export function validateRekeyReason(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof raw !== 'string' || raw.trim() === '') return { ok: false, message: '駁回必須寫原因' };
  const value = raw.trim();
  if (Array.from(value).length > 200) return { ok: false, message: '原因不得超過 200 字' };
  // 擋控制字元（含換行），與資料庫函式相同
  if (/[\x01-\x1f\x7f]/.test(value)) return { ok: false, message: '原因必須是單行文字' };
  if (/[A-Za-z][12][0-9]{8}|[0-9]{6,}/.test(value)) return { ok: false, message: '原因不得含證號或 6 位以上的連續數字' };
  return { ok: true, value };
}

/**
 * 營運者核准或駁回修正建號。判定人由資料庫從交易脈絡取。
 * 核准：body 帶 key_match 與 holder_match，都必須是 true。建號與驗證列由資料庫在同一個交易改。
 * 駁回：必須寫原因（給申請人看）。建號與節點不變。
 * 結果寫稽核事件（資料庫函式在申請組織的鏈）。核准與駁回時申請組織收到站內通知，同一個交易。
 */
export async function decideRekeyFlow(runs: OperatorRuns, itemId: string, raw: RekeyDecisionInput): Promise<DecideRekeyResult> {
  if (raw.verdict !== 'approve' && raw.verdict !== 'reject') return { status: 'invalid', field: 'verdict', message: '決定必須是 approve 或 reject' };
  const verdict = raw.verdict;
  let reason: string | null = null;
  let keyMatch: boolean | null = null;
  let holderMatch: boolean | null = null;
  if (verdict === 'reject') {
    const parsed = validateRekeyReason(raw.reason);
    if (!parsed.ok) return { status: 'invalid', field: 'reason', message: parsed.message };
    reason = parsed.value;
  } else {
    if (typeof raw.keyMatch !== 'boolean') return { status: 'invalid', field: 'key_match', message: 'key_match 必須是布林值' };
    if (typeof raw.holderMatch !== 'boolean') return { status: 'invalid', field: 'holder_match', message: 'holder_match 必須是布林值' };
    keyMatch = raw.keyMatch;
    holderMatch = raw.holderMatch;
  }

  const header = await runs.platform(deskTicket('ownership', itemId), (tx) => getReviewHeader(tx, itemId));
  if (!header || header.type !== 'anchor_rekey') return { status: 'not_found' };
  if (header.status !== 'open') return { status: 'already_resolved' };

  return runs.inOrg(header.claimantOrgId, deskTicket('decide', itemId), async (tx): Promise<DecideRekeyResult> => {
    const { rows } = await tx.query<{ outcome: string; detail: string | null; property_id: string | null }>(
      'SELECT outcome, detail, property_id FROM registry.decide_anchor_rekey($1, $2, $3, $4, $5)',
      [itemId, verdict, keyMatch, holderMatch, reason],
    );
    const row = rows[0];
    const linkPath = row?.property_id ? `/properties/${row.property_id}` : undefined;
    switch (row?.outcome) {
      case 'approved':
        await notify(tx, { ...REKEY_APPROVED_NOTIFICATION, linkPath });
        return { status: 'approved' };
      case 'rejected':
        await notify(tx, { kind: REKEY_REJECTED_NOTIFICATION_KIND, title: REKEY_REJECTED_NOTIFICATION_TITLE, body: rekeyRejectedBody(row.detail ?? reason!), linkPath });
        return { status: 'rejected' };
      case 'unchanged':
        return { status: 'unchanged' };
      case 'blocked': {
        const blocker = (row.detail ?? 'not_established') as AnchorRekeyBlocker;
        return { status: 'blocked', reason: blocker, message: REKEY_BLOCKER_MESSAGES[blocker as keyof typeof REKEY_BLOCKER_MESSAGES] ?? '核准被擋下，只能駁回' };
      }
      case 'checks_failed':
        return { status: 'checks_failed', field: row.detail === 'holder_match' ? 'holder_match' : 'key_match' };
      case 'already_resolved':
        return { status: 'already_resolved' };
      default:
        return { status: 'not_found' };
    }
  });
}

/**
 * 營運者開啟審核項目的原檔：出租權源項目開最新送件，修正建號項目開新謄本。
 * 兩種項目共用同一個 route（GET /api/desk/ownership/[id]/file）。
 */
export async function openAnyOwnershipReviewFile(runs: OperatorRuns, itemId: string, store: FileStore): Promise<OpenFileResult> {
  const result = await openOwnershipReviewFile(runs, itemId, store);
  if (result.status !== 'not_found') return result;
  return openRekeyReviewFile(runs, itemId, store);
}
