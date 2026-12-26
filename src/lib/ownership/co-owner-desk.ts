import type { FileStore } from '../file-store';
import { listConsents, listRequestConsents, openConsentFile } from '../co-owner-consent/repository';
import { validateDecisionForm, validateEndForm, type DecisionFormError } from '../co-owner-consent/review';
import type { CaseRecordRef, OrgTx } from '../pg/with-tx';
import { deskTicket } from '../practice-entities/ticket';
import type { OperatorRuns } from './desk';
import { readTranscriptBytes, type OpenFileResult } from './flows';

// 審核台的共有人同意書核對（MIL-227 資料段二甲，migration 0100_co_owner_consents）。
//
// 兩種交易（同 desk.ts）：
// - platform：平台組織的 operator 脈絡。讀審核台項目標頭（登錄方組織 ID），資料庫函式先呼叫 assert_operator()。
// - inOrg：登錄方組織的 operator 脈絡（ADR-0026 決議 7）。預覽、判定、失效與讀原檔都在這個交易內，
//   operator.access 與稽核事件因此寫在登錄方的鏈，行為者是營運者。同意書屬於的案件換過手時，兩者都寫在現在的經手方的鏈（#1593），
//   所以這裡的 inOrg 一律帶同意書的編號（recordOf）。判定人由資料庫從交易脈絡取，這裡沒有參數可以傳入。
// 項目 ID 等於同意書 ID。只有經上傳函式登記的同意書有項目，直接 INSERT 的同意書沒有項目，這裡讀不到也判不了。
// 鎖的順序：先鎖案件的經手紀錄，再寫存取紀錄（鎖稽核鏈），之後才鎖項目列（ADR-0122，#1594）。同意書不屬於案件時沒有第一步。
// 平台脈絡與組織脈絡是兩個交易，不巢狀，沒有新增任何「組織鏈，再平台鏈」的順序。

interface RawHeader {
  id: string;
  status: 'open' | 'resolved';
  resolution: string | null;
  consent_id: string;
  created_at: string;
  resolved_at: string | null;
  claimant_org_id: string;
  claimant_org_name: string | null;
}

export interface CoOwnerReviewHeader {
  id: string;
  status: 'open' | 'resolved';
  resolution: string | null;
  consentId: string;
  createdAt: string;
  resolvedAt: string | null;
  claimantOrgId: string;
  claimantOrgName: string | null;
}

/** 審核台項目標頭。項目不存在或不是共有人同意書項目回 null。平台組織的 operator 脈絡。 */
export async function getCoOwnerReviewHeader(tx: OrgTx, itemId: string): Promise<CoOwnerReviewHeader | null> {
  const { rows } = await tx.query<{ h: RawHeader | null }>('SELECT registry.co_owner_consent_review_item($1) AS h', [itemId]);
  const h = rows[0]?.h;
  if (!h) return null;
  return {
    id: h.id,
    status: h.status,
    resolution: h.resolution,
    consentId: h.consent_id,
    createdAt: new Date(h.created_at).toISOString(),
    resolvedAt: h.resolved_at ? new Date(h.resolved_at).toISOString() : null,
    claimantOrgId: h.claimant_org_id,
    claimantOrgName: h.claimant_org_name,
  };
}

const recordOf = (header: CoOwnerReviewHeader): CaseRecordRef => ({ kind: 'co_owner_consent', id: header.consentId });

interface RawEntry {
  recorded_row_no: number;
  current_row_no: number | null;
  holder_masked: string;
  registration_seq: string | null;
  share_num: number | null;
  share_den: number | null;
}

interface RawPreview {
  status: 'ok' | 'not_found';
  consent_id?: string;
  /** 綁合約的同意書有值，綁申請的是 null。 */
  contract_id?: string | null;
  /** 綁申請的同意書有值（MIL-227 資料段二丙）。 */
  request_id?: string | null;
  rental_unit_id?: string | null;
  kind?: 'consent_letter' | 'management_agreement';
  seq?: number;
  uploaded_at?: string;
  resolution?: 'withdrawn' | 'verified' | 'rejected' | null;
  ended?: boolean;
  problem?: string | null;
  address?: string | null;
  entries?: RawEntry[];
}

export interface CoOwnerPreview {
  consentId: string;
  /** 同意書綁的目標：合約（屋主自己的租賃合約），或申請加租賃單位（業者主辦的合約，屋主補同意書）。恰好一種有值。 */
  contractId: string | null;
  requestId: string | null;
  rentalUnitId: string | null;
  kind: 'consent_letter' | 'management_agreement';
  seq: number;
  uploadedAt: string;
  /** 待核對是 null，否則是事件的結果。 */
  resolution: 'withdrawn' | 'verified' | 'rejected' | null;
  ended: boolean;
  /** 退回時的固定原因碼（REJECT_REASONS），其他狀態是 null。只有原因碼，沒有範圍備註。 */
  rejectReason: string | null;
  /** 失效時的固定原因碼（END_REASONS），其他狀態是 null。 */
  endedReason: string | null;
  /** 現在能不能通過。null 是可以通過，否則是重驗的問題碼（RECHECK_MESSAGES）。 */
  problem: string | null;
  /** 核對「房屋門牌」用的地址：合約是物件地址，申請是租賃單位的錨點地址。 */
  address: string | null;
  /** 同意書涵蓋的每一筆：上傳當時的列號、現在最新所有權部上的列號（對不上是 null）、遮罩姓名、登記次序與現在的應有部分。 */
  entries: Array<{
    recordedRowNo: number;
    currentRowNo: number | null;
    holderMasked: string;
    registrationSeq: string | null;
    share: { num: number; den: number } | null;
  }>;
  /** 開啟原檔的路徑。每次開啟寫稽核事件。 */
  fileUrl: string;
}

export type PreviewResult = { status: 'ok'; preview: CoOwnerPreview; header: CoOwnerReviewHeader } | { status: 'not_found' };

interface PreviewIn {
  raw: RawPreview;
  rejectReason: string | null;
  endedReason: string | null;
}

async function previewIn(tx: OrgTx, consentId: string): Promise<PreviewIn> {
  const { rows } = await tx.query<{ p: RawPreview }>('SELECT registry.preview_co_owner_consent($1) AS p', [consentId]);
  const raw = rows[0].p;
  if (raw.status !== 'ok') return { raw, rejectReason: null, endedReason: null };
  // 退回與失效的原因碼：列表函式在營運者脈絡內只回固定原因碼，不回範圍備註與核對文字。依同意書的綁定選合約版本或申請版本
  const listed = raw.contract_id
    ? await listConsents(tx, raw.contract_id)
    : raw.request_id && raw.rental_unit_id
      ? await listRequestConsents(tx, raw.request_id, raw.rental_unit_id)
      : [];
  const own = listed.find((c) => c.id === consentId);
  return { raw, rejectReason: own?.reject_reason ?? null, endedReason: own?.ended_reason ?? null };
}

/** 核對表單用的預覽（唯讀）。先在平台脈絡讀標頭，再進登錄方的組織讀同意書與重驗結果。 */
export async function previewCoOwnerConsentFlow(runs: OperatorRuns, itemId: string): Promise<PreviewResult> {
  const header = await runs.platform(deskTicket('co-owner', itemId), (tx) => getCoOwnerReviewHeader(tx, itemId));
  if (!header) return { status: 'not_found' };
  const { raw, rejectReason, endedReason } = await runs.inOrg(header.claimantOrgId, deskTicket('co-owner-preview', itemId), (tx) => previewIn(tx, header.consentId), recordOf(header));
  if (raw.status !== 'ok') return { status: 'not_found' };
  return {
    status: 'ok',
    header,
    preview: {
      consentId: raw.consent_id!,
      contractId: raw.contract_id ?? null,
      requestId: raw.request_id ?? null,
      rentalUnitId: raw.rental_unit_id ?? null,
      kind: raw.kind!,
      seq: raw.seq!,
      uploadedAt: new Date(raw.uploaded_at!).toISOString(),
      resolution: raw.resolution ?? null,
      ended: raw.ended === true,
      rejectReason,
      endedReason,
      problem: raw.problem ?? null,
      address: raw.address ?? null,
      entries: (raw.entries ?? []).map((e) => ({
        recordedRowNo: e.recorded_row_no,
        currentRowNo: e.current_row_no,
        holderMasked: e.holder_masked,
        registrationSeq: e.registration_seq,
        share: e.share_num !== null && e.share_den !== null ? { num: e.share_num, den: e.share_den } : null,
      })),
      fileUrl: `/api/desk/co-owner-consents/${itemId}/file`,
    },
  };
}

export type DecideResult =
  | { status: 'verified' }
  | { status: 'rejected' }
  | { status: 'invalid'; field: string; message: string }
  /** 通過的條件沒滿足（資料庫回的 detail，見 CHECK_FAILED_MESSAGES）。什麼都沒寫。 */
  | { status: 'checks_failed'; detail: string }
  /** 重驗不過（見 RECHECK_MESSAGES）。什麼都沒寫，營運者改用退回。 */
  | { status: 'recheck_failed'; problem: string }
  | { status: 'not_found' }
  | { status: 'already_resolved' };

const RECHECK_PROBLEMS = ['contract_not_draft', 'request_not_open', 'not_owner', 'no_roster', 'signer_not_on_roster', 'rows_unmapped', 'signer_row'];

/**
 * 判定同意書：通過或退回。通過的條件與重驗由資料庫函式 registry.decide_co_owner_consent 負責，這裡只驗證表單的格式。
 * 退回只收固定的原因碼。通過或退回時，同交易由資料庫寫事件、結案審核項目與寫稽核事件（payload 只放 ID、種類與原因碼）。
 */
export async function decideCoOwnerConsentFlow(runs: OperatorRuns, itemId: string, raw: Record<string, unknown>): Promise<DecideResult> {
  const form = validateDecisionForm(raw);
  if (!form.ok) return { status: 'invalid', ...(form.error satisfies DecisionFormError) };
  const f = form.value;
  const header = await runs.platform(deskTicket('co-owner', itemId), (tx) => getCoOwnerReviewHeader(tx, itemId));
  if (!header) return { status: 'not_found' };
  if (header.status !== 'open') return { status: 'already_resolved' };
  return runs.inOrg(header.claimantOrgId, deskTicket('co-owner-decide', itemId), async (tx): Promise<DecideResult> => {
    const { rows } = await tx.query<{ outcome: string; detail: string | null }>(
      'SELECT outcome, detail FROM registry.decide_co_owner_consent($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date, $11::date, $12)',
      [
        header.consentId,
        f.verdict,
        f.rejectReason,
        f.isTemplate,
        f.signLease,
        f.signPii,
        f.noIdNumber,
        f.grantsLease,
        f.templateVersion,
        f.periodStart,
        f.periodEnd,
        f.scopeNote,
      ],
    );
    const { outcome, detail } = rows[0];
    if (outcome === 'verified' || outcome === 'rejected') return { status: outcome };
    if (outcome === 'not_found') return { status: 'not_found' };
    if (outcome === 'already_resolved') return { status: 'already_resolved' };
    if (outcome === 'checks_failed') return { status: 'checks_failed', detail: detail ?? '' };
    if (RECHECK_PROBLEMS.includes(outcome)) return { status: 'recheck_failed', problem: outcome };
    throw new Error(`registry.decide_co_owner_consent 回了沒有預期的結果：${outcome}`);
  }, recordOf(header));
}

export type EndResult =
  | { status: 'ended'; afterSigning: boolean }
  | { status: 'invalid'; field: string; message: string }
  | { status: 'not_found' }
  /** 同意書沒有通過事件：待核對、已撤下或已退回。 */
  | { status: 'not_verified' }
  | { status: 'already_ended' };

/** 今天的日期（臺北時間，YYYY-MM-DD）。資料庫也檢查請求日期不得晚於今天。 */
export function taipeiToday(now: Date): string {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * 營運者依當事人通知，記錄共有人撤回同意（通過之後失效）。
 * 簽約前：這份同意書不再計入門檻。簽約後：已簽的合約不受影響，只記錄（afterSigning 為 true）。
 * 原因是固定的碼，請求日期是當事人通知平台的日期。
 */
export async function endCoOwnerConsentFlow(runs: OperatorRuns, itemId: string, raw: Record<string, unknown>, now: Date = new Date()): Promise<EndResult> {
  const form = validateEndForm(raw, taipeiToday(now));
  if (!form.ok) return { status: 'invalid', ...form.error };
  const header = await runs.platform(deskTicket('co-owner', itemId), (tx) => getCoOwnerReviewHeader(tx, itemId));
  if (!header) return { status: 'not_found' };
  return runs.inOrg(header.claimantOrgId, deskTicket('co-owner-end', itemId), async (tx): Promise<EndResult> => {
    const { rows } = await tx.query<{ outcome: string; after_signing: boolean | null }>(
      'SELECT outcome, after_signing FROM registry.end_co_owner_consent($1, $2, $3::date)',
      [header.consentId, form.value.reason, form.value.requestedOn],
    );
    const { outcome, after_signing } = rows[0];
    if (outcome === 'ended') return { status: 'ended', afterSigning: after_signing === true };
    if (outcome === 'not_found' || outcome === 'not_verified' || outcome === 'already_ended') return { status: outcome };
    throw new Error(`registry.end_co_owner_consent 回了沒有預期的結果：${outcome}`);
  }, recordOf(header));
}

/**
 * 營運者開啟同意書原檔。資料庫函式 org.read_co_owner_consent_file 在登錄方的鏈寫 vault.read（行為者是營運者，案件換過手時寫在現在的經手方的鏈），
 * 事件寫入後才拿得到檔案 key，提交後才讀 FileStore 並核對 SHA-256。已撤下的同意書讀不到（與 org 成員相同）。
 */
export async function openCoOwnerConsentFileFlow(runs: OperatorRuns, itemId: string, store: FileStore): Promise<OpenFileResult> {
  const header = await runs.platform(deskTicket('co-owner', itemId), (tx) => getCoOwnerReviewHeader(tx, itemId));
  if (!header) return { status: 'not_found' };
  const opened = await runs.inOrg(header.claimantOrgId, deskTicket('co-owner-file', itemId), (tx) => openConsentFile(tx, header.consentId), recordOf(header));
  if (!opened) return { status: 'not_found' };
  return readTranscriptBytes(store, opened);
}
