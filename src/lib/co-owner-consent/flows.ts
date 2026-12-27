import { buildObjectKey, discardPhoto, parseObjectKey, safeUploadName, sha256Hex, type FileStore } from '../file-store';
import { withTx } from '../pg/database';
import type { OrgContext } from '../pg/with-tx';
import type { CoOwnerConsentView } from '../types';
import {
  listConsents,
  listRequestConsents,
  newConsentId,
  openConsentFile,
  precheckRequestUpload,
  precheckUpload,
  registerConsent,
  registerRequestConsent,
  withdrawConsent,
  type PrecheckProblem,
  type RegisterOutcome,
  type RequestPrecheckProblem,
  type StoredConsentFile,
} from './repository';
import {
  CONSENT_EXTENSIONS,
  CONSENT_FILE_AREA,
  CONSENT_FILE_MESSAGES,
  COVERED_ROWS_MESSAGES,
  checkConsentFile,
  isConsentKind,
  parseCoveredSelection,
  type ConsentUpload,
  type CoveredRowsProblem,
} from './rules';

// 把「資料庫交易」和「交易外的事」（寫檔、讀檔、刪檔）接起來的流程（MIL-227 資料段一）。route 只負責認證、授權與解析請求。
// 順序的原則：交易內不做外部 I/O（ADR-0012 決議 10），做法同 src/lib/practice-entities/evidence.ts 與謄本送件：
// - 上傳：先在交易內檢查（合約、草稿、告知同意、沒有待核對的同意書），再寫 FileStore，再開交易登記。登記沒成功就刪檔。
// - 撤下：交易內寫事件並回檔案 key，提交後才刪 FileStore 的檔（個資不再有用途）。刪檔失敗只留 log，原檔已經讀不到（函式不回已撤下的同意書）。
// - 讀檔：交易內由資料庫函式寫稽核事件並回 key，提交後才讀 FileStore，並核對 SHA-256。先有紀錄才讀得到檔案。
// 檔案在 file-store/photo-upload.ts 的 helper（discardPhoto、safeUploadName）之外，pdf 的判斷用謄本送件的 detectEvidenceType：
// photo-upload.ts 只收 JPEG 與 PNG，不支援 pdf，所以類型檢查與存檔另做。

export interface ConsentFlowDeps {
  store: FileStore;
}

export interface ConsentActor {
  orgId: string;
  partyId: string;
}

/**
 * 上傳的目標（MIL-227 資料段二丙）：屋主自己的租賃合約，或業者主辦的申請加租賃單位。
 * 撤下與讀原檔以同意書 ID 為鍵，不分目標。
 */
export type ConsentTarget = { kind: 'contract'; contractId: string } | { kind: 'request'; requestId: string; unitId: string };

export interface UploadInput {
  kind: unknown;
  /** 表單欄位 covered_rows 的原始字串：[{"row_no":2,"holder_masked":"王○華"}]。 */
  coveredRows: unknown;
  upload: ConsentUpload | null;
}

export type UploadFlowResult =
  | { status: 'registered'; consent: CoOwnerConsentView }
  | { status: 'invalid'; field: 'kind' | 'covered_rows' | 'file'; message: string; code?: CoveredRowsProblem | 'file_empty' | 'file_too_large' | 'file_bad_type' }
  | { status: 'not_found' }
  | { status: 'not_draft' }
  /** 申請目標：申請不是已接受，或合約已送出。 */
  | { status: 'not_open' }
  | { status: 'consent_required' }
  | { status: 'pending_exists' }
  | { status: 'not_owner' }
  | { status: 'no_roster' }
  | { status: 'signer_not_on_roster' };

const FILE_CODES = { empty: 'file_empty', too_large: 'file_too_large', bad_type: 'file_bad_type' } as const;

export async function uploadConsentFlow(actor: ConsentActor, target: string | ConsentTarget, input: UploadInput, deps: ConsentFlowDeps): Promise<UploadFlowResult> {
  // 字串是合約 ID（資料段一的呼叫方式）
  const to: ConsentTarget = typeof target === 'string' ? { kind: 'contract', contractId: target } : target;
  if (!isConsentKind(input.kind)) return { status: 'invalid', field: 'kind', message: 'kind 必須是 consent_letter 或 management_agreement' };
  const covered = parseCoveredSelection(input.coveredRows);
  if (covered === null) return { status: 'invalid', field: 'covered_rows', message: COVERED_ROWS_MESSAGES.malformed, code: 'malformed' };
  if (covered.length === 0) return { status: 'invalid', field: 'covered_rows', message: COVERED_ROWS_MESSAGES.none_selected, code: 'none_selected' };
  const file = checkConsentFile(input.upload);
  if (!file.ok) return { status: 'invalid', field: 'file', message: CONSENT_FILE_MESSAGES[file.problem], code: FILE_CODES[file.problem] };

  // 合約的案件由這個組織經手、資料放在別的組織時，交易與檔案都在那個組織（#1594）
  const ctx: OrgContext = { kind: 'org', orgId: actor.orgId, partyId: actor.partyId, ...(to.kind === 'contract' ? { record: { kind: 'contract', id: to.contractId } } : {}) };
  let dataOrg = actor.orgId;
  const pre = await withTx(ctx, async (tx): Promise<{ ok: true } | { ok: false; problem: PrecheckProblem | RequestPrecheckProblem }> => {
    dataOrg = (await tx.query<{ id: string }>(`SELECT current_setting('app.org_id') AS id`)).rows[0].id;
    return to.kind === 'contract' ? precheckUpload(tx, to.contractId, actor.partyId) : precheckRequestUpload(tx, to.requestId, to.unitId, actor.partyId);
  });
  if (!pre.ok) return { status: pre.problem };

  const id = newConsentId();
  const key = buildObjectKey(dataOrg, CONSENT_FILE_AREA, `${id}.${CONSENT_EXTENSIONS[file.value.contentType]}`);
  await deps.store.write(key, file.value.bytes, { contentType: file.value.contentType });
  const stored: StoredConsentFile = {
    id,
    objectKey: key,
    sha256: sha256Hex(file.value.bytes),
    byteSize: file.value.bytes.length,
    contentType: file.value.contentType,
    fileName: safeUploadName(file.value.fileName, `同意書.${CONSENT_EXTENSIONS[file.value.contentType]}`),
  };

  try {
    const result = await withTx(ctx, async (tx) => {
      const kind = input.kind as 'consent_letter' | 'management_agreement';
      const registered =
        to.kind === 'contract'
          ? await registerConsent(tx, to.contractId, kind, covered, stored)
          : await registerRequestConsent(tx, to.requestId, to.unitId, kind, covered, stored);
      if (registered.outcome !== 'registered') return { registered, consent: null };
      const listed = to.kind === 'contract' ? await listConsents(tx, to.contractId) : await listRequestConsents(tx, to.requestId, to.unitId);
      const consent = listed.find((c) => c.id === id) ?? null;
      return { registered, consent };
    });
    if (result.registered.outcome === 'registered' && result.consent) return { status: 'registered', consent: result.consent };
    await discardPhoto(deps.store, key);
    return outcomeToResult(result.registered.outcome, result.registered.detail);
  } catch (error) {
    await discardPhoto(deps.store, key);
    throw error;
  }
}

function outcomeToResult(outcome: RegisterOutcome, detail: string | null): UploadFlowResult {
  switch (outcome) {
    case 'rows_invalid': {
      const code = (detail ?? 'malformed') as CoveredRowsProblem;
      return { status: 'invalid', field: 'covered_rows', message: COVERED_ROWS_MESSAGES[code] ?? COVERED_ROWS_MESSAGES.malformed, code };
    }
    case 'registered':
      throw new Error('registered 不該走到這裡');
    default:
      return { status: outcome };
  }
}

const forConsent = (actor: ConsentActor, consentId: string): OrgContext => ({
  kind: 'org',
  orgId: actor.orgId,
  partyId: actor.partyId,
  record: { kind: 'co_owner_consent', id: consentId },
});

export type WithdrawFlowResult = { status: 'withdrawn' } | { status: 'not_found' } | { status: 'not_pending' };

/** 撤下待核對的同意書。提交後刪 FileStore 的檔。 */
export async function withdrawConsentFlow(actor: ConsentActor, consentId: string, deps: ConsentFlowDeps): Promise<WithdrawFlowResult> {
  const result = await withTx(forConsent(actor, consentId), (tx) => withdrawConsent(tx, consentId));
  if (result.outcome !== 'withdrawn') return { status: result.outcome };
  await discardPhoto(deps.store, result.objectKey);
  return { status: 'withdrawn' };
}

export type OpenFileFlowResult =
  | { status: 'ok'; bytes: Uint8Array; contentType: string; fileName: string }
  | { status: 'not_found' }
  | { status: 'file_missing' }
  | { status: 'file_corrupted' };

/** 組織成員開啟原檔。資料庫函式同交易寫稽核事件，提交後讀檔並核對 SHA-256。 */
export async function openConsentFileFlow(actor: ConsentActor, consentId: string, deps: ConsentFlowDeps): Promise<OpenFileFlowResult> {
  const opened = await withTx(forConsent(actor, consentId), (tx) => openConsentFile(tx, consentId));
  if (!opened) return { status: 'not_found' };
  const bytes = await deps.store.read(parseObjectKey(opened.key));
  if (!bytes) return { status: 'file_missing' };
  if (sha256Hex(bytes) !== opened.sha256) return { status: 'file_corrupted' };
  return { status: 'ok', bytes, contentType: opened.contentType, fileName: opened.fileName };
}
