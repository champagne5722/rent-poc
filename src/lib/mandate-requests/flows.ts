import { appendAudit } from '../audit';
import { parseObjectKey, sha256Hex, type FileStore } from '../file-store';
import { getOwnershipGate, recordTranscriptConsent } from '../ownership/repository';
import { submitTranscriptFlow } from '../ownership';
import { withTx } from '../pg/database';
import { settledWork, type OrgTx } from '../pg/with-tx';
import { AnchorKeyRejectedError, registerProperty } from '../properties';
import { draftToPropertyInput } from './draft';
import { getOwnerRow, getOwnerTranscript, recordDraftConfirmed } from './owner-repository';
import { effectiveStatus } from './status';
import { factsOf } from './repository';
import { memberContext, type OrgRole } from '../request-context';

// 屋主確認業者代填資料的流程（MIL-206 驗收 9、10）。route 只負責認證、授權與解析請求。
// 順序的原則：交易內不做外部 I/O（ADR-0012 決議 10）。
// 1. 屋主組織的交易：重新驗證代填資料，走既有的 registerProperty 登錄在屋主的組織（回應與一般登錄相同，
//    撞到別的組織的建號時也一樣，ADR-0028 決議 1、2），記錄確認，記錄個資告知的同意或反對，寫稽核事件。
// 2. 交易提交後，屋主同意個資告知而且業者有代傳謄本時，讀出檔案，呼叫既有的送件路徑 submitTranscriptFlow，
//    轉成屋主組織自己的謄本送核對。這一步不改 registry.submit_ownership_transcript。屋主不同意時，謄本不轉。
//    確認提交時就已成立，所以轉送是已成立的工作：確認的人這時被移出組織也照樣送完。沒轉成時回 not_forwarded，再確認一次就補送。
// 業者代傳的原檔留在原處，直到屋主送出、收回或連結失效才刪（migration 0080_mandate_requests 的函式負責清資料，route 負責刪檔）。

export type TranscriptOutcome =
  /** 已轉成屋主組織的謄本，送平台核對。 */
  | 'forwarded'
  /** 屋主同意，但這次沒有轉成：檔案讀不到、物件已在核對中或已核對、謄本表單不合格等。 */
  | 'not_forwarded'
  /** 屋主不同意個資告知，謄本不轉。申請仍能送出，核對時要屋主自己補件。 */
  | 'declined'
  /** 業者沒有代傳謄本。 */
  | 'none';

export type ConfirmFlowResult =
  | { status: 'confirmed'; propertyId: string; rentalUnitId: string; existing: boolean; transcript: TranscriptOutcome }
  /** transcript 只有這次補送了謄本才有。 */
  | { status: 'already_confirmed'; rentalUnitId: string | null; transcript?: TranscriptOutcome }
  | { status: 'not_found' | 'expired' | 'not_pending' | 'no_draft' }
  | { status: 'draft_invalid'; message: string };

export interface OwnerFlowDeps {
  store: FileStore;
  now: Date;
}

export interface OwnerActor {
  orgId: string;
  partyId: string;
  /** 請求當下的角色。動資料的交易會確認它沒有變（withTx）。 */
  role: OrgRole;
}

/** 資料庫在確認的當下已不是待確認（並發的請求）：讓交易回滾，回傳對應結果。 */
export class Rollback extends Error {
  constructor(readonly result: ConfirmFlowResult) {
    super('rollback');
  }
}

/** 在屋主組織的交易內登錄物件的結果。交易提交之後，呼叫端才轉謄本（forwardTranscript）。 */
export interface RegisteredDraft {
  propertyId: string;
  rentalUnitId: string;
  existing: boolean;
  transcript: Awaited<ReturnType<typeof getOwnerTranscript>>;
}

/**
 * 確認流程的資料庫部分，用呼叫端自己的屋主組織交易。屋主登入確認（confirmDraftFlow）與代辦申請確認（MIL-258）共用同一份。
 * 回傳 { done } 代表已登錄並記錄確認，呼叫端提交交易後再轉謄本。其他結果代表沒有寫入（交易可以直接結束）。
 * 登錄物件的回應與一般登錄相同，不透露物件是否已在平台。資料庫在確認的當下已不是待確認時，丟 Rollback，呼叫端必須讓交易回滾。
 * consentSource：同意個資告知的來源。屋主登入是 in_app，代辦申請的確認頁是 email_link（免登入的回應頁）。
 * transcriptNoticeVersion：使用者讀到的謄本個資告知版本，呼叫端已核對是現行版（MIL-262）。同意紀錄記這個版本，不補預設值。
 */
export async function confirmDraftInTx(
  tx: OrgTx,
  actor: OwnerActor,
  requestId: string,
  consent: 'agree' | 'decline',
  deps: OwnerFlowDeps,
  consentSource: 'in_app' | 'email_link',
  transcriptNoticeVersion: number,
): Promise<ConfirmFlowResult | { done: RegisteredDraft }> {
  const row = await getOwnerRow(tx, requestId, deps.now);
  if (!row) return { status: 'not_found' };
  if (effectiveStatus(factsOf(row), deps.now) === 'expired') return { status: 'expired' };
  if (row.status !== 'pending_owner') return { status: 'not_pending' };
  if (row.draft === null) return { status: 'no_draft' };
  if (row.confirmed_unit_id !== null) return { status: 'already_confirmed', rentalUnitId: row.confirmed_unit_id };

  // 存放的值不信任，重新驗證。格式不合格是業者端的問題，屋主看到固定訊息
  const parsed = draftToPropertyInput(row.draft);
  if (!parsed.ok) return { status: 'draft_invalid', message: parsed.error };

  const property = await registerProperty(tx, parsed.input);
  const unit = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [property.id]);
  const rentalUnitId = unit.rows[0].rental_unit_id;
  const recorded = await recordDraftConfirmed(tx, requestId, rentalUnitId, deps.now);
  if (recorded.outcome !== 'confirmed') {
    const result: ConfirmFlowResult =
      recorded.outcome === 'already_confirmed'
        ? { status: 'already_confirmed', rentalUnitId: recorded.unitId }
        : { status: recorded.outcome === 'unit_not_found' ? 'not_found' : recorded.outcome };
    throw new Rollback(result);
  }
  await recordTranscriptConsent(
    tx,
    property.id,
    actor.partyId,
    consent === 'agree' ? 'agree' : 'object',
    consentSource,
    transcriptNoticeVersion,
  );
  const transcript = consent === 'agree' ? await getOwnerTranscript(tx, requestId, deps.now) : null;
  await appendAudit(tx, {
    action: 'request.confirm_draft',
    object: { type: 'mandate_request', id: requestId },
    payload: { rental_unit_id: rentalUnitId, existing: property.kind === 'existing', consent },
  });
  return { done: { propertyId: property.id, rentalUnitId, existing: property.kind === 'existing', transcript } };
}

export async function confirmDraftFlow(
  actor: OwnerActor,
  requestId: string,
  consent: 'agree' | 'decline',
  deps: OwnerFlowDeps,
  transcriptNoticeVersion: number,
): Promise<ConfirmFlowResult> {
  const forward = async (toSend: UnsentTranscript): Promise<TranscriptOutcome> => {
    try {
      return await forwardTranscript(actor, toSend, consent, deps);
    } catch (error) {
      console.error(`[mandate-requests] 確認已成立，轉謄本時發生錯誤：申請 ${requestId}`, error);
      return 'not_forwarded';
    }
  };

  let registered: RegisteredDraft;
  try {
    const { result, unsent } = await withTx(memberContext(actor), async (tx) => {
      const result = await confirmDraftInTx(tx, actor, requestId, consent, deps, 'in_app', transcriptNoticeVersion);
      const retry = !('done' in result) && result.status === 'already_confirmed' && consent === 'agree';
      return { result, unsent: retry ? await agreeToUnsentTranscript(tx, actor, requestId, result.rentalUnitId, deps, transcriptNoticeVersion) : null };
    });
    if (!('done' in result)) return result.status === 'already_confirmed' && unsent ? { ...result, transcript: await forward(unsent) } : result;
    registered = result.done;
  } catch (error) {
    if (error instanceof Rollback) return error.result;
    if (error instanceof AnchorKeyRejectedError) return { status: 'draft_invalid', message: error.message };
    throw error;
  }

  return {
    status: 'confirmed',
    propertyId: registered.propertyId,
    rentalUnitId: registered.rentalUnitId,
    existing: registered.existing,
    transcript: await forward(registered),
  };
}

type UnsentTranscript = Pick<RegisteredDraft, 'propertyId' | 'transcript'>;

/** 已確認、但代傳的謄本從沒送過核對（上一次沒轉成）：記下這次的同意，回要補送的物件與謄本。送過的或沒有謄本的回 null。 */
async function agreeToUnsentTranscript(
  tx: OrgTx,
  actor: OwnerActor,
  requestId: string,
  rentalUnitId: string | null,
  deps: OwnerFlowDeps,
  transcriptNoticeVersion: number,
): Promise<UnsentTranscript | null> {
  if (rentalUnitId === null || (await getOwnershipGate(tx, rentalUnitId)).nodeStatus !== null) return null;
  const transcript = await getOwnerTranscript(tx, requestId, deps.now);
  const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND archived_at IS NULL', [rentalUnitId]);
  if (!transcript || !rows[0]) return null;
  await recordTranscriptConsent(tx, rows[0].id, actor.partyId, 'agree', 'in_app', transcriptNoticeVersion);
  return { propertyId: rows[0].id, transcript };
}

/** 確認的交易提交之後才呼叫：轉送是那次確認的收尾，用已成立的工作的脈絡。 */
export async function forwardTranscript(
  actor: OwnerActor,
  registered: UnsentTranscript,
  consent: 'agree' | 'decline',
  deps: OwnerFlowDeps,
  /** 呼叫端已經讀好的檔案內容（代辦申請在開交易之前讀好，MIL-258）。有給時不再讀 FileStore，雜湊仍然核對。 */
  preloaded?: Uint8Array,
): Promise<TranscriptOutcome> {
  if (consent === 'decline') return 'declined';
  const stored = registered.transcript;
  if (!stored) return 'none';
  const bytes = preloaded ?? (await deps.store.read(parseObjectKey(stored.objectKey)));
  if (!bytes || sha256Hex(bytes) !== stored.sha256) return 'not_forwarded';
  const form = stored.form;
  const result = await submitTranscriptFlow(
    actor,
    registered.propertyId,
    {
      claimedOwner: form.claimed_owner,
      acquiredAt: form.acquired_at,
      hasTrust: form.has_trust,
      trustRegisteredOwner: form.trust_registered_owner,
      trustRelatedParties: form.trust_related_parties,
      trustRegistrationStatus: form.trust_registration_status,
      trustLeaseClause: form.trust_lease_clause,
    },
    { fileName: stored.fileName, contentType: stored.contentType, bytes },
    { store: deps.store, now: () => deps.now },
    settledWork(actor),
  );
  return result.status === 'submitted' ? 'forwarded' : 'not_forwarded';
}
