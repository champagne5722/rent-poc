import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import {
  getSettlementRecord,
  parseSettlementRequest,
  recordSettlement,
  type RecordSettlementResult,
  type SettlementEvidenceInput,
} from '@/lib/case-settlement';
import { checkCloseAccess, readSettlementBody, settlementFailureResponse } from '@/lib/case-settlement/route-support';
import { requestContext } from '@/lib/current-request-context';
import { buildObjectKey, EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, getFileStore, safeEvidenceName, sha256Hex, sniffEvidenceType } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs, readInOrgTx } from '@/lib/org-route';
import { newUlid } from '@/lib/pg/ulid';

// 記錄系統外結算並結案（MIL-243）。業者在系統外結算與返還押金，回系統記一筆紀錄，案件從結算中進已結案。
// 權限是 case.close：自管、代管、包租與轉租案件的主辦組織 admin、staff。viewer、承租人、屋主與別的組織的回應都與案件不存在相同。
// 委託管理案件沒有結算，回 409 not_applicable。
// 同步完成：結算紀錄、結案事件與稽核事件在一個交易內提交。
//
// 請求可以是 JSON，也可以是 multipart/form-data（附證明檔，欄位名 evidence）。證明檔選填，大小上限 5 MB，只收 PDF、JPEG、PNG。
// 欄位：settledOn（YYYY-MM-DD，不得晚於今天）、note（1 到 500 字）、method（目前只有 external，可省略）。
// 檔案寫進 FileStore 在交易外，所以先過一次權限，再寫檔，再開交易。失敗時剛寫的檔案刪掉，不留孤兒檔。
//
// 回應：201 { data: { state: 'closed', record, unsettledDeposit } }。
// 錯誤：400 請求不合法、413 證明檔太大、409 wrong_state（不在結算中，含已結案）、409 not_applicable（委託管理案件）、
//       409 open_subleases（包租案件底下有未結束的轉租案件，帶 subleaseCaseIds 與 total）、422 settled_on_in_future。
// 押金餘額不是 0 時仍然結案，unsettledDeposit 是 true，並寫未結稽核（ADR-0016 決議 6）。

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();

  const body = await readSettlementBody(request);
  if ('error' in body) return body.error;
  const parsed = parseSettlementRequest(body.fields);
  if (!parsed.ok) return jsonError(400, parsed.error);

  let bytes: Uint8Array | null = null;
  let contentType: keyof typeof EVIDENCE_TYPES | null = null;
  if (body.file) {
    if (body.file.size > EVIDENCE_MAX_BYTES) return jsonError(413, '證明檔不得超過 5 MB');
    bytes = new Uint8Array(await body.file.arrayBuffer());
    // 位元組數再檢查一次：File.size 是瀏覽器回報的
    if (bytes.byteLength > EVIDENCE_MAX_BYTES) return jsonError(413, '證明檔不得超過 5 MB');
    contentType = sniffEvidenceType(bytes);
    if (!contentType) return jsonError(400, '證明檔只收 PDF、JPEG 與 PNG');
  }

  // 寫檔在交易外，所以先過一次權限。沒有權限，或案件不能記錄時就不寫檔
  const pre = await readInOrgTx((tx) => checkCloseAccess(tx, id));
  if (!pre.ok) return pre.response;
  if (pre.value.kind === 'denied') return caseNotFound();
  if (pre.value.kind === 'blocked') return settlementFailureResponse(pre.value.failure);

  let evidence: SettlementEvidenceInput | null = null;
  let storedKey: ReturnType<typeof buildObjectKey> | null = null;
  if (bytes && contentType && body.file) {
    const rc = await requestContext();
    if (rc.kind !== 'org') return jsonError(403, '請以組織身分操作');
    storedKey = buildObjectKey(rc.orgId, 'settlement', `${newUlid()}.${EVIDENCE_TYPES[contentType]}`);
    await getFileStore('general').write(storedKey, bytes, { contentType });
    evidence = {
      objectKey: storedKey,
      sha256: sha256Hex(bytes),
      fileName: safeEvidenceName(body.file.name, `結算證明.${EVIDENCE_TYPES[contentType]}`),
      contentType,
    };
  }

  // 閉包內賦值，用物件承接，TypeScript 才不會把外層變數窄化成 null
  const outcome: { result: RecordSettlementResult | null } = { result: null };
  let response: Response;
  try {
    response = await inOrgTxAs(async (tx, rc) => {
      // 交易開頭的權限檢查（case.close，等同 authorize() 但狀態不符時回 409）：授權與寫入在同一個交易，只放行主辦組織的路徑
      const access = await checkCloseAccess(tx, id);
      if (access.kind === 'denied') return caseNotFound();
      if (access.kind === 'blocked') return settlementFailureResponse(access.failure);
      const result = await recordSettlement(tx, {
        caseId: id,
        method: parsed.value.method,
        settledOn: parsed.value.settledOn,
        note: parsed.value.note,
        evidence,
        actorPartyId: rc.partyId,
      });
      outcome.result = result;
      if (!result.ok) return settlementFailureResponse(result.failure);
      return jsonOk({ data: { state: 'closed' as const, record: result.record, unsettledDeposit: result.unsettledDeposit } }, { status: 201 });
    });
  } catch (error) {
    await discardEvidence(storedKey);
    throw error;
  }

  // 沒有寫入紀錄（失敗，或交易被回滾）時，剛寫的檔案不會被任何紀錄引用，刪掉
  if (storedKey && !outcome.result?.ok) await discardEvidence(storedKey);
  return response;
}

// 讀這個案件的系統外結算紀錄（MIL-243）。權限是 case.read_settlement：只有主辦組織的成員，含 viewer。
// 回應：200 { data: SettlementRecord | null, meta: { canClose } }。案件還沒結案時 data 是 null。
// canClose 是呼叫者現在能不能記錄（case.close，含案件狀態），給畫面決定要不要顯示表單。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx) => {
    const grant = await authorize(tx, 'case.read_settlement', { type: 'case', id });
    if (grant.via !== 'host_org') return caseNotFound();
    const record = await getSettlementRecord(tx, id);
    const canClose = (await checkCloseAccess(tx, id)).kind === 'allowed';
    return jsonOk({ data: record, meta: { canClose } });
  });
}

async function discardEvidence(key: ReturnType<typeof buildObjectKey> | null): Promise<void> {
  if (!key) return;
  try {
    await getFileStore('general').delete(key);
  } catch (error) {
    console.error('[settlement] 刪除未使用的證明檔失敗', error);
  }
}
