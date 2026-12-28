import type { NextRequest } from 'next/server';
import { Forbidden } from '../authorize';
import { withCaseMemberTx, writeAsHostOrMember, type CaseMemberTx } from '../case-store';
import { caseNotFound } from '../case-store/route';
import { termOverlapRefusalOf } from '../case-term-overlap';
import { requestContext } from '../current-request-context';
import { buildObjectKey, EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, getFileStore, safeEvidenceName, sha256Hex, sniffEvidenceType, type EvidenceContentType, type ObjectKey } from '../file-store';
import { jsonError, jsonOk } from '../http';
import { readJson } from '../org-route';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { Unauthenticated, type RequestContext } from '../request-context';
import type { SubleaseNoticeReminder } from '../inspection-records/move-out';
import type { NoticeAdvance } from './advance';
import type { EvidenceRef } from './read';
import { checkNotice, recordNotice, type NoticeFailure, type NoticeRequest, type RecordNoticeResult } from './record';
import { hasNoPriorNoticeException, NO_PRIOR_NOTICE_NOT_COVERED, type NoticeGiver, type TerminationBasis } from './rules';
import { hostNotice } from './views';

// 終止通知 route 共用的骨架（#1603）。登記與更正只差請求的檢查，其他相同：
// 授權與檢查 → 交易外寫證明檔 → 開交易再檢查一次並寫入 → 沒寫進去時刪掉剛寫的檔案。

export type MemberContext = Extract<RequestContext, { kind: 'org' | 'party' }>;

/** 目前的身分。沒有登入回 401；平台營運者不是案件成員，回案件不存在。 */
export async function memberContext(): Promise<MemberContext | Response> {
  try {
    const rc = await requestContext();
    return rc.kind === 'operator' ? caseNotFound() : rc;
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
}

const PERIOD_TEXT: Readonly<Record<TerminationBasis, (givenBy: NoticeGiver) => string>> = {
  agreed_any_time: (givenBy) => (givenBy === 'lessor' ? '滿一個月，並算到當月月底' : '滿一個月'),
  lessor_statutory: () => '滿 30 日',
  lessor_rebuild: () => '滿三個月',
  lessee_statutory: () => '滿 30 日',
  lessee_death: () => '滿 30 日',
};

/** 終止日太早時的說明：寫出最早的一天，不另外賠償，要更早結束走雙方同意（應記載事項第 14 點的上限是一個月租金）。法定事由另外說明「得不先期通知」的情形沒有涵蓋。 */
export function beforeEarliestText(basis: TerminationBasis, givenBy: NoticeGiver, earliestDate: string): string {
  const text = `最早的終止日是 ${earliestDate}：這種依據要在送達後${PERIOD_TEXT[basis](givenBy)}，終止日不能更早。照這個期間終止，不用另外賠償。要更早結束時，請和對方談妥，走雙方同意終止，補償最多一個月租金`;
  return hasNoPriorNoticeException(basis) ? `${text}。${NO_PRIOR_NOTICE_NOT_COVERED}` : text;
}

/**
 * 最早的終止日已經晚於租期迄日：通知期滿之前租約就到期了。和終止日太早是同一類情形，說明要一樣完整：
 * 最早的一天、不另外賠償、要更早結束走雙方同意（補償最多一個月租金）。
 */
export function termEndsFirstText(earliestDate: string, termEnd: string | null): string {
  return `最早的終止日是 ${earliestDate}，已經晚於租期迄日${termEnd ? ` ${termEnd}` : ''}。租約到期就結束，不用登記終止通知，也不用另外賠償。要比租期迄日更早結束時，請和對方談妥，走雙方同意終止，補償最多一個月租金`;
}

/** 這三種原因一定有最早的一天，回應多帶日期給畫面用。 */
const withEarliest = (code: string, earliestDate: string | null) => ({ extra: { code, ...(earliestDate ? { earliestDate } : {}) } });

function failureResponse(failure: NoticeFailure, request: NoticeRequest): Response {
  const refuse = (status: number, message: string) => jsonError(status, message, failure.reason);
  switch (failure.reason) {
    case 'not_found':
      return caseNotFound();
    case 'not_applicable':
      return refuse(409, '只有租賃、包租與轉租案件能登記終止通知');
    case 'wrong_state':
      return refuse(409, request.correction ? '案件必須在生效中或退租中，才能更正終止通知' : '案件必須在生效中，才能登記終止通知');
    case 'move_out_inspection_confirmed':
      return refuse(409, '退租點交已經確認，終止通知不能再更正');
    case 'handler_records':
      return refuse(409, '業者的委託範圍含點交，終止通知由業者登記');
    case 'notice_exists':
      return refuse(409, '這件案件已經有終止通知。記錯時請更正那一筆');
    case 'notice_not_effective':
      return refuse(409, '這筆終止通知已經更正過，或不存在。請重新整理後再更正');
    case 'evidence_required':
      return refuse(422, '這筆通知的證明檔是業者附的，不能沿用。請附上你自己的證明檔');
    case 'before_term_start':
      return refuse(422, '案件已在退租中，終止日不得早於租期起日');
    case 'basis_not_applicable':
      return refuse(422, '包租案件的承租人是業者，沒有繼承人終止');
    case 'wrong_party':
      return refuse(422, '這種依據不是由這一方通知');
    case 'any_time_not_agreed':
      return refuse(422, '契約沒有約定得任意終止，不能用這種依據。有法定事由時，請改選法定事由');
    case 'cause_required':
      return refuse(422, '請選法定事由是哪一種');
    case 'cause_mismatch':
      return refuse(422, '這種依據沒有這個事由');
    case 'demand_required':
      return refuse(422, '欠租的事由必須填催告日與催告的期限');
    case 'demand_not_applicable':
      return refuse(422, '只有欠租的事由要填催告日與期限');
    case 'demand_dates_reversed':
      return refuse(422, '催告的期限不得早於催告日，催告日不得晚於通知日');
    case 'email_not_agreed':
      return refuse(422, '契約沒有約定得用電子郵件通知，不能記 Email 送達。請用郵寄，或當面交付並由對方簽收');
    case 'served_in_future':
      return refuse(422, '送達日不得晚於今天。送達之後再登記');
    case 'served_before_noticed':
      return refuse(422, '送達日不得早於通知日');
    case 'term_ends_first':
      return jsonError(422, termEndsFirstText(failure.earliestDate!, failure.termEnd), withEarliest(failure.reason, failure.earliestDate));
    case 'after_term_end':
      return refuse(422, '終止日不得晚於租期迄日');
    case 'not_month_end':
      return jsonError(422, `出租人依約定任意終止時，終止日必須是月底。最早是 ${failure.earliestDate}`, withEarliest(failure.reason, failure.earliestDate));
    case 'before_earliest':
      return jsonError(422, beforeEarliestText(request.notice.basis, request.notice.givenBy, failure.earliestDate!), withEarliest(failure.reason, failure.earliestDate));
  }
}

/** 案件接下來怎麼走，給回應用。hold 是還留在生效中的原因。 */
const advanceView = (advance: NoticeAdvance, subleaseNotice: SubleaseNoticeReminder | null) => ({
  state: advance.advanced ? ('move_out' as const) : null,
  hold: advance.advanced ? null : advance.hold,
  subleaseNotice,
});

interface Upload {
  bytes: Uint8Array;
  contentType: EvidenceContentType;
  name: string;
}

/** 讀請求：multipart（附證明檔，欄位名 evidence）或 JSON（沒有檔案，只有更正能用）。 */
export async function readNoticeBody(request: NextRequest): Promise<{ fields: unknown; upload: Upload | null } | { error: Response }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) return { fields: await readJson(request), upload: null };
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { error: jsonError(400, '無法讀取上傳的表單') };
  }
  const fields: Record<string, unknown> = {};
  let file: File | null = null;
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') fields[key] = value;
    else if (key === 'evidence' && value.size > 0) file = value;
  }
  if (!file) return { fields, upload: null };
  if (file.size > EVIDENCE_MAX_BYTES) return { error: jsonError(413, '證明檔不得超過 5 MB') };
  const bytes = new Uint8Array(await file.arrayBuffer());
  // File.size 是瀏覽器回報的，讀進來再檢查一次
  if (bytes.byteLength > EVIDENCE_MAX_BYTES) return { error: jsonError(413, '證明檔不得超過 5 MB') };
  const contentType = sniffEvidenceType(bytes);
  if (!contentType) return { error: jsonError(400, '證明檔只收 PDF、JPEG 與 PNG') };
  return { fields, upload: { bytes, contentType, name: safeEvidenceName(file.name, `終止通知證明.${EVIDENCE_TYPES[contentType]}`) } };
}

export async function writeNotice(rc: MemberContext, input: Omit<NoticeRequest, 'actorPartyId' | 'path'>, upload: Upload | null): Promise<Response> {
  const requestOf = (path: NoticeRequest['path']): NoticeRequest => ({ ...input, actorPartyId: rc.partyId, path });
  const plan = { action: 'termination_notice.record' as const, caseId: input.caseId };
  const wrongState = async () => ({ failure: { reason: 'wrong_state' } as NoticeFailure });

  // 寫檔在交易外，所以先過一次權限與檢查，不能記的時候不寫檔。key 用案件所在的組織（資料庫的 CHECK 要求一致）
  const check = async (tx: OrgTx, path: NoticeRequest['path'], orgId: string) => {
    const failure = await checkNotice(tx, { ...requestOf(path), hasEvidence: upload !== null });
    return failure ? { failure } : { orgId };
  };
  const pre = await writeAsHostOrMember<{ failure: NoticeFailure } | { orgId: string }>(rc, {
    ...plan,
    host: (tx) => check(tx, 'host_org', (rc as Extract<MemberContext, { kind: 'org' }>).orgId),
    member: (tx) => check(tx, 'case_member', tx.orgId),
    stateBlocked: wrongState,
  });
  if (pre.kind === 'denied') return caseNotFound();
  if ('failure' in pre.value) return failureResponse(pre.value.failure, requestOf('host_org'));

  let evidence: EvidenceRef | null = null;
  let key: ObjectKey | null = null;
  if (upload) {
    key = buildObjectKey(pre.value.orgId, 'termination-notice', `${newUlid()}.${EVIDENCE_TYPES[upload.contentType]}`);
    await getFileStore('general').write(key, upload.bytes, { contentType: upload.contentType });
    evidence = { objectKey: key, sha256: sha256Hex(upload.bytes), fileName: upload.name, contentType: upload.contentType };
  }

  const record = (path: NoticeRequest['path']) => (tx: OrgTx): Promise<RecordNoticeResult> => recordNotice(tx, { ...requestOf(path), evidence });
  let saved = false;
  try {
    const written = await writeAsHostOrMember<RecordNoticeResult>(rc, {
      ...plan,
      host: record('host_org'),
      member: record('case_member'),
      stateBlocked: async () => ({ ok: false, ...(await wrongState()) }),
    });
    if (written.kind === 'denied') return caseNotFound();
    if (!written.value.ok) return failureResponse(written.value.failure, requestOf('host_org'));
    saved = true;
    return jsonOk({ data: { notice: hostNotice(written.value.notice), case: advanceView(written.value.advance, written.value.subleaseNotice) } }, { status: 201 });
  } catch (error) {
    // 更正讓終止日延後，延後的那一段已有別的契約：資料庫擋下整個交易
    const overlap = termOverlapRefusalOf(error);
    if (overlap) return jsonError(409, overlap.message, { extra: overlap.extra });
    throw error;
  } finally {
    // 沒寫進去的檔案不會被任何紀錄引用
    if (key && !saved) await getFileStore('general').delete(key).catch((error) => console.error('[termination-notice] 刪除未使用的證明檔失敗', error));
  }
}

/** 案件成員（別的組織的屋主、承租人）的讀取。不是成員、被動作表拒絕與案件不存在是同一個回應。 */
export async function readAsMember(rc: MemberContext, caseId: string, read: (tx: CaseMemberTx) => Promise<Response>): Promise<Response> {
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'termination_notice.read' }, read);
  } catch (error) {
    if (error instanceof Forbidden) return caseNotFound();
    throw error;
  }
}
