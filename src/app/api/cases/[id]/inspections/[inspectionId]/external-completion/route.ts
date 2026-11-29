import { NextRequest } from 'next/server';
import { bindAccessContext, checkAccess } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { buildObjectKey, getFileStore, safeEvidenceName, sha256Hex, sniffEvidenceType } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { idsOf, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';
import {
  EXTERNAL_COMPLETION_SCAN_MAX_BYTES,
  getExternalCompletion,
  parseExternalCompletionRequest,
  recordExternalCompletion,
  type ExternalCompletionScanInput,
  type RecordExternalCompletionResult,
} from '@/lib/inspection-external-completion';
import {
  checkRecordAccess,
  externalCompletionFailureResponse,
  readExternalCompletionBody,
} from '@/lib/inspection-external-completion/route-support';
import { withTx } from '@/lib/pg/database';
import { newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';
import { toDbContext, Unauthenticated, type RequestContext } from '@/lib/request-context';

// 記錄點交證明在系統外完成（MIL-254）。承租人確認了退租點交卻拒簽證明，或一直不簽時，案件卡在退租中，這是出口：
// 業者在系統外完成證明，回平台記一筆，案件進入結算中，與證明線上簽完的效果相同。
// 平台只記錄業者說的事實，不判斷證明的效力（承租人拒簽時，專任管理人員單方簽章是否足夠，待法務確認）。
//
// 權限是 inspection_certificate.record_external：租賃代管、包租與轉租案件的主辦組織 admin、staff。viewer、承租人、屋主與別的組織的回應都與案件不存在相同。
// 租賃自管案件回 409 not_applicable。同交易完成：紀錄、還沒送簽的證明作廢、案件進入結算中與稽核事件。記錄之後不能改也不能刪，這筆點交紀錄不能再產出或送簽證明。
//
// GET：主辦組織的成員讀這筆點交紀錄的記錄全文（含備註）。權限是 inspection_certificate.read_external，含 viewer。
//   承租人與出租人不走這條：他們在點交資料（GET /api/tenant/cases/[id]/inspections、GET /api/cases/[id]/inspections）的
//   certificateExternalCompletion 看得到完成日期與記錄時間，沒有備註與掃描檔。
//   回應：200 { data: ExternalCompletionRecord | null, meta: { canRecord, blocker } }。
//   blocker 是現在不能記錄的原因碼（身分與角色通過才有值），沒有擋下是 null。畫面靠它顯示「請先撤回證明」之類的說明。
//
// POST：請求可以是 JSON，也可以是 multipart/form-data（附掃描檔，欄位名 scan）。掃描檔選填，大小上限 10 MB，只收 PDF（檢查檔頭）。
//   欄位：completedOn（YYYY-MM-DD，不得晚於台北日期的今天）、note（1 到 200 字）。記錄的人與時間由伺服端寫。
//   回應：201 { data: { state: 'settling', record } }。
//   錯誤：400 請求不合法或掃描檔不是 PDF（scan_not_pdf）、413 掃描檔太大、
//         409 not_applicable、wrong_state、not_move_out、inspection_not_confirmed、
//         certificate_signing（線上的證明簽署中，先撤回）、certificate_completed、already_recorded、422 completed_on_in_future。
//   掃描檔寫進 FileStore 在交易外，所以先過一次權限與事實檢查，再寫檔，再開交易。失敗時剛寫的檔案刪掉，不留孤兒檔。

async function inHostTx<T>(rc: Extract<RequestContext, { kind: 'org' }>, run: (tx: OrgTx) => Promise<T>): Promise<T> {
  return withTx(toDbContext(rc), async (tx) => {
    bindAccessContext(tx, rc);
    return run(tx);
  });
}

async function orgContext(): Promise<{ rc: Extract<RequestContext, { kind: 'org' }> } | { response: Response }> {
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return { response: jsonError(401, error.message) };
    throw error;
  }
  // 沒有組織身分的人（承租人、屋主的個人身分、營運者）不可能是主辦組織的成員，與案件不存在相同
  if (rc.kind !== 'org') return { response: caseNotFound() };
  return { rc };
}

export async function GET(_request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  const ctx = await orgContext();
  if ('response' in ctx) return ctx.response;

  return inHostTx(ctx.rc, async (tx) => {
    const read = await checkAccess(tx, 'inspection_certificate.read_external', { type: 'case', id: ids.caseId });
    if (!read.allowed || read.grant.via !== 'host_org') return caseNotFound();
    const record = await getExternalCompletion(tx, ids.caseId, ids.inspectionId);
    const access = await checkRecordAccess(tx, ids.caseId, ids.inspectionId);
    return jsonOk({
      data: record,
      meta: { canRecord: access.kind === 'allowed', blocker: access.kind === 'blocked' ? access.failure.reason : null },
    });
  });
}

export async function POST(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();

  const body = await readExternalCompletionBody(request);
  if ('error' in body) return body.error;
  const parsed = parseExternalCompletionRequest(body.fields);
  if (!parsed.ok) return jsonError(400, parsed.error);

  let bytes: Uint8Array | null = null;
  if (body.file) {
    if (body.file.size > EXTERNAL_COMPLETION_SCAN_MAX_BYTES) return jsonError(413, '掃描檔不得超過 10 MB');
    bytes = new Uint8Array(await body.file.arrayBuffer());
    // 位元組數再檢查一次：File.size 是瀏覽器回報的
    if (bytes.byteLength > EXTERNAL_COMPLETION_SCAN_MAX_BYTES) return jsonError(413, '掃描檔不得超過 10 MB');
    // 看檔頭，不信任瀏覽器回報的類型。只收 PDF
    if (sniffEvidenceType(bytes) !== 'application/pdf') return jsonError(400, '掃描檔只收 PDF', 'scan_not_pdf');
  }

  const ctx = await orgContext();
  if ('response' in ctx) return ctx.response;
  const rc = ctx.rc;

  // 寫檔在交易外，所以先過一次權限與事實檢查。沒有權限，或不能記錄時就不寫檔
  const pre = await inHostTx(rc, (tx) => checkRecordAccess(tx, ids.caseId, ids.inspectionId, { completedOn: parsed.value.completedOn }));
  if (pre.kind === 'denied') return caseNotFound();
  if (pre.kind === 'blocked') return externalCompletionFailureResponse(pre.failure);

  let scan: ExternalCompletionScanInput | null = null;
  let storedKey: ReturnType<typeof buildObjectKey> | null = null;
  if (bytes && body.file) {
    storedKey = buildObjectKey(rc.orgId, 'inspection-completion', `${newUlid()}.pdf`);
    await getFileStore('general').write(storedKey, bytes, { contentType: 'application/pdf' });
    scan = { objectKey: storedKey, sha256: sha256Hex(bytes), fileName: safeEvidenceName(body.file.name, '點交證明掃描檔.pdf'), contentType: 'application/pdf' };
  }

  // 閉包內賦值，用物件承接，TypeScript 才不會把外層變數窄化成 null
  const outcome: { result: RecordExternalCompletionResult | null } = { result: null };
  let response: Response;
  try {
    // 授權與寫入在同一個交易：交易開頭再檢查一次權限（狀態不符時回 409）
    response = await inHostTx(rc, async (tx) => {
      const access = await checkRecordAccess(tx, ids.caseId, ids.inspectionId);
      if (access.kind === 'denied') return caseNotFound();
      if (access.kind === 'blocked') return externalCompletionFailureResponse(access.failure);
      const result = (outcome.result = await recordExternalCompletion(tx, {
        caseId: ids.caseId,
        inspectionId: ids.inspectionId,
        completedOn: parsed.value.completedOn,
        note: parsed.value.note,
        scan,
        actorPartyId: rc.partyId,
      }));
      return result.ok ? jsonOk({ data: { state: 'settling' as const, record: result.record } }, { status: 201 }) : externalCompletionFailureResponse(result.failure);
    });
  } catch (error) {
    await discardScan(storedKey);
    throw error;
  }

  // 沒有寫入紀錄（失敗，或交易被回滾）時，剛寫的檔案不會被任何紀錄引用，刪掉
  if (storedKey && !outcome.result?.ok) await discardScan(storedKey);
  return response;
}

async function discardScan(key: ReturnType<typeof buildObjectKey> | null): Promise<void> {
  if (!key) return;
  try {
    await getFileStore('general').delete(key);
  } catch (error) {
    console.error('[inspection-external-completion] 刪除未使用的掃描檔失敗', error);
  }
}
