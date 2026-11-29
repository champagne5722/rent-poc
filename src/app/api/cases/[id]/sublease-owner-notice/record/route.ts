import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { buildObjectKey, getFileStore, safeEvidenceName, sha256Hex, sniffEvidenceType } from '@/lib/file-store';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { inOrgTxAs, readInOrgTx } from '@/lib/org-route';
import { newUlid } from '@/lib/pg/ulid';
import { OrgContextRequired, Unauthenticated } from '@/lib/request-context';
import { externalNoticeBlocker, recordExternalNotice } from '@/lib/sublease-owner-notice/external-record';
import { parseExternalNoticeRequest } from '@/lib/sublease-owner-notice/external-record-request';
import {
  NOTICE_RECORD_EVIDENCE_MAX_BYTES,
  type ExternalNoticeFailure,
  type NoticeEvidenceInput,
  type RecordExternalNoticeResult,
} from '@/lib/sublease-owner-notice/external-record-types';

// 記錄系統外的書面通知（MIL-259，條例第 29 條第 3 項）。通知屋主的節點有兩種完成方式：系統寄 email，與這一條。
// 業者在系統外以書面通知屋主，回平台記錄日期與方式，可附憑證。平台只記錄業者說的事實，不判斷通知是否送達。
// 記錄之後，這份轉租合約的 20 日與 30 日提醒停止。
//
// 權限是 sublease_owner_notice.record：轉租案件的主辦組織 admin、staff，案件在簽完之後、結案之前。
// viewer、屋主、承租人與別的組織的回應都與案件不存在相同。記錄只增不改，一份轉租合約最多一筆。
//
// POST：請求可以是 JSON，也可以是 multipart/form-data（附憑證，欄位名 evidence）。
//   欄位：notifiedOn（YYYY-MM-DD，不得晚於台北日期的今天）、method（registered_mail、certified_letter、hand_delivery_signed、other）、
//         note（選填，200 字以內）。憑證選填，只收 PDF（檢查檔頭），10 MB 以內。記錄的人與時間由伺服端寫。
//   回應：201 { data: ExternalNoticeRecord }。
//   錯誤：400 請求不合法或憑證不是 PDF（evidence_not_pdf）、413 憑證太大、
//         409 not_applicable（轉租合約還沒有簽完）、already_recorded、422 notified_on_in_future。
//   憑證寫進 FileStore 在交易外，所以先過一次權限與事實檢查，再寫檔，再開交易。失敗時剛寫的檔案刪掉，不留孤兒檔。

function failureResponse(failure: ExternalNoticeFailure): Response {
  switch (failure.reason) {
    case 'case_not_found':
      return caseNotFound();
    case 'not_applicable':
      return jsonError(409, '轉租合約還沒有簽完，沒有需要通知屋主的事項', 'not_applicable');
    case 'already_recorded':
      return jsonError(409, '這份轉租合約已經記錄過書面通知', 'already_recorded');
    case 'notified_on_in_future':
      return jsonError(422, '通知日期不得晚於今天', 'notified_on_in_future');
  }
}

async function readBody(request: NextRequest): Promise<{ fields: unknown; file: File | null } | { error: Response }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    return { fields: await readJson(request), file: null };
  }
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
  return { fields, file };
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();

  const body = await readBody(request);
  if ('error' in body) return body.error;
  const parsed = parseExternalNoticeRequest(body.fields);
  if (!parsed.ok) return jsonError(400, parsed.error);

  let bytes: Uint8Array | null = null;
  if (body.file) {
    if (body.file.size > NOTICE_RECORD_EVIDENCE_MAX_BYTES) return jsonError(413, '憑證不得超過 10 MB');
    bytes = new Uint8Array(await body.file.arrayBuffer());
    // 位元組數再檢查一次：File.size 是瀏覽器回報的
    if (bytes.byteLength > NOTICE_RECORD_EVIDENCE_MAX_BYTES) return jsonError(413, '憑證不得超過 10 MB');
    // 看檔頭，不信任瀏覽器回報的類型。只收 PDF
    if (sniffEvidenceType(bytes) !== 'application/pdf') return jsonError(400, '憑證只收 PDF', 'evidence_not_pdf');
  }

  // 寫檔在交易外（交易內不得有檔案 I/O，ADR-0012 決議 10），所以先取得組織，過一次權限與事實檢查，再寫檔，再開交易
  let orgId: string;
  try {
    const rc = await requestContext();
    if (rc.kind !== 'org') return jsonError(403, new OrgContextRequired().message);
    orgId = rc.orgId;
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 沒有權限，或不能記錄時就不寫檔
  const pre = await readInOrgTx(async (tx) => {
    await authorize(tx, 'sublease_owner_notice.record', { type: 'case', id });
    return externalNoticeBlocker(tx, id, { notifiedOn: parsed.value.notifiedOn });
  });
  if (!pre.ok) return pre.response;
  if (pre.value) return failureResponse(pre.value);

  let evidence: NoticeEvidenceInput | null = null;
  let storedKey: ReturnType<typeof buildObjectKey> | null = null;
  if (bytes && body.file) {
    storedKey = buildObjectKey(orgId, 'sublease-notice', `${newUlid()}.pdf`);
    await getFileStore('general').write(storedKey, bytes, { contentType: 'application/pdf' });
    evidence = { objectKey: storedKey, sha256: sha256Hex(bytes), fileName: safeEvidenceName(body.file.name, '書面通知憑證.pdf'), contentType: 'application/pdf' };
  }

  // 閉包內賦值，用物件承接，TypeScript 才不會把外層變數窄化成 null
  const outcome: { result: RecordExternalNoticeResult | null } = { result: null };
  let response: Response;
  try {
    response = await inOrgTxAs(async (tx, rc) => {
      // 授權與寫入在同一個交易：交易開頭再檢查一次權限與事實
      await authorize(tx, 'sublease_owner_notice.record', { type: 'case', id });
      const result = (outcome.result = await recordExternalNotice(tx, {
        caseId: id,
        notifiedOn: parsed.value.notifiedOn,
        method: parsed.value.method,
        note: parsed.value.note,
        evidence,
        actorPartyId: rc.partyId,
      }));
      return result.ok ? jsonOk({ data: result.record }, { status: 201 }) : failureResponse(result.failure);
    });
  } catch (error) {
    await discardEvidence(storedKey);
    throw error;
  }

  // 沒有寫入紀錄（失敗，或交易被回滾）時，剛寫的檔案不會被任何紀錄引用，刪掉
  if (storedKey && !outcome.result?.ok) await discardEvidence(storedKey);
  return response;
}

async function discardEvidence(key: ReturnType<typeof buildObjectKey> | null): Promise<void> {
  if (!key) return;
  try {
    await getFileStore('general').delete(key);
  } catch (error) {
    console.error('[sublease-owner-notice] 刪除未使用的憑證失敗', error);
  }
}
