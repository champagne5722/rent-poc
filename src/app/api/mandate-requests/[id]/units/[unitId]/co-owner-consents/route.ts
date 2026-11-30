import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { CONSENT_FILE_MAX_BYTES, getRequestConsentList, uploadConsentFlow } from '@/lib/co-owner-consent';
import {
  guardRequestConsent,
  requestConsentNotFound,
  requestConsentTargetExists,
  validRequestConsentIds,
  type RequestConsentCtx,
} from '@/lib/co-owner-consent/request-route';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';

// 屋主為業者主辦的申請補共有人同意書：列表與上傳（MIL-227 資料段二丙）。
// 業者主辦委託管理、包租與代管的租賃時，屋主持分不足民法第 820 條第 1 項的門檻，送簽會被擋。屋主在這裡上傳同意書，
// 平台營運者核對通過後，業者的送簽檢查才計入。業者只得到「同意已達門檻」，讀不到這裡的任何內容。
// 同意書含其他共有人的姓名與簽名，只有申請的屋主組織的 admin 與 staff 看得到。別人的申請、不存在的申請、
// 不含這個單位的申請、業者與其他組織，回應必須逐位元相同（404），統一用 requestConsentNotFound()。

/**
 * 列出這份申請、這個租賃單位的同意書與狀態（新的在前）、個資告知與同意狀態、上傳說明。
 * 形狀見 src/lib/types.ts 的 RequestCoOwnerConsentList：request_id、rental_unit_id、consents、has_pending、summary、notice、requirements、max_bytes。
 * 狀態與 summary 的意義同 GET /api/contracts/[id]/co-owner-consents。summary 是這個單位目前同意的人數與應有部分合計，沒有姓名與列號。
 * 申請已不是已接受時仍然回列表（只讀），但不能再上傳。
 */
export async function GET(_request: NextRequest, { params }: RequestConsentCtx) {
  const ids = await params;
  if (!validRequestConsentIds(ids)) return requestConsentNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'co_owner_consent.read', { type: 'org' });
    if (!(await requestConsentTargetExists(tx, rc.orgKind, { requestId: ids.id, unitId: ids.unitId }))) return requestConsentNotFound();
    return jsonOk({ data: await getRequestConsentList(tx, ids.id, ids.unitId, rc.partyId) });
  });
}

/**
 * 上傳一份同意書。multipart：file（PDF、PNG 或 JPEG，10 MB 內）、kind（consent_letter 或 management_agreement）、
 * covered_rows（JSON：[{"row_no":2,"holder_masked":"王○華"}]，這份同意書涵蓋所有權部的哪幾列）。
 * 前提：申請是自己組織的、含這個租賃單位、已接受而且合約尚未送出，組織是這個物件已核對的所有權人，已同意個資告知（POST .../notice）。
 * 同一個申請與租賃單位同一時間只有一份待核對的同意書，要先撤下才能再傳。請勿上傳身分證影本。
 * 成功回 201 與這份同意書（狀態 pending_review）。
 * 錯誤：409 not_open（申請不是已接受，或合約已送出）、409 pending_exists、409 not_owner、409 no_roster、409 signer_not_on_roster、
 * 403 consent_required、400（格式與涵蓋的列的問題，extra.code 是問題碼）。
 */
export async function POST(request: NextRequest, { params }: RequestConsentCtx) {
  const ids = await params;
  if (!validRequestConsentIds(ids)) return requestConsentNotFound();
  // 先過權限與目標檢查，再把檔案讀進記憶體
  const guard = await guardRequestConsent('co_owner_consent.upload', { requestId: ids.id, unitId: ids.unitId });
  if (!guard.ok) return guard.response;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, '請求本文必須是表單資料');
  }
  const uploaded = form.get('file');
  if (uploaded !== null && typeof uploaded !== 'string' && uploaded.size > CONSENT_FILE_MAX_BYTES) {
    return jsonError(400, `檔案不得超過 ${CONSENT_FILE_MAX_BYTES / 1024 / 1024} MB。`, { extra: { field: 'file', code: 'file_too_large' } });
  }
  const result = await uploadConsentFlow(
    guard.actor,
    { kind: 'request', requestId: ids.id, unitId: ids.unitId },
    {
      kind: form.get('kind'),
      coveredRows: form.get('covered_rows'),
      upload:
        uploaded !== null && typeof uploaded !== 'string'
          ? { fileName: uploaded.name, contentType: uploaded.type, bytes: new Uint8Array(await uploaded.arrayBuffer()) }
          : null,
    },
    { store: getFileStore('general') },
  );
  switch (result.status) {
    case 'registered':
      return jsonOk({ data: result.consent }, { status: 201 });
    case 'invalid':
      return jsonError(400, result.message, { extra: result.code ? { field: result.field, code: result.code } : { field: result.field } });
    case 'not_found':
      return requestConsentNotFound();
    case 'not_open':
    case 'not_draft':
      return jsonError(409, '申請已不是已接受，或合約已送出，不能再上傳同意書', 'not_open');
    case 'consent_required':
      return jsonError(403, '請先閱讀並同意共有人同意書個資告知', 'consent_required');
    case 'pending_exists':
      return jsonError(409, '這個租賃單位已有一份待核對的同意書，請先撤下再重新上傳', 'pending_exists');
    case 'not_owner':
      return jsonError(409, '這個物件的所有權尚未通過核對，不能上傳同意書', 'not_owner');
    case 'no_roster':
      return jsonError(409, '這個物件沒有所有權部，沒有可選的共有人', 'no_roster');
    case 'signer_not_on_roster':
      return jsonError(409, '最新的所有權部上找不到你的那一列，請聯絡平台', 'signer_not_on_roster');
  }
}
