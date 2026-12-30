import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { CONSENT_FILE_MAX_BYTES, getConsentList, uploadConsentFlow } from '@/lib/co-owner-consent';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { requestContext } from '@/lib/current-request-context';
import { getFileStore } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { authorizeOnly, inOrgTxAs } from '@/lib/org-route';
import { Unauthenticated } from '@/lib/request-context';

// 共有人同意書的上傳與列表（MIL-227 資料段一）。
// 同意書含其他共有人的姓名與簽名，只有上傳者組織的 admin 與 staff 看得到。別的組織、同物件的其他共有人、承租人、業者、
// 不存在的合約與格式錯誤的 ID，回應必須逐位元相同（P0-02 AC1），統一用 contractNotFound()。
// 回應不因為涵蓋的列有沒有人在平台上而不同。這個 route 不回任何給承租人或業者的內容。

/**
 * 列出這份合約的同意書與狀態（新的在前）、個資告知與同意狀態、上傳說明。形狀見 src/lib/types.ts 的 CoOwnerConsentList。
 * 狀態：pending_review 待核對、withdrawn 已撤下、verified 營運者核對通過、rejected 退回（reject_reason 是固定原因碼）、
 * ended 通過後失效（共有人撤回同意，ended_reason 是固定原因碼）。resolved_at 是事件時間，period_start 與 period_end 是通過時記下的文件期間。
 * summary 是目前同意的人數與應有部分合計：只有人數與分數，沒有姓名與列號。所有權部換新後對不上的列不計入，所以 verified 不代表現在仍計入。
 */
export async function GET(_request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'co_owner_consent.read', { type: 'contract', id });
    return jsonOk({ data: await getConsentList(tx, id, rc.partyId) });
  });
}

/**
 * 上傳一份同意書。multipart：file（PDF、PNG 或 JPEG，10 MB 內）、kind（consent_letter 或 management_agreement）、
 * covered_rows（JSON：[{"row_no":2,"holder_masked":"王○華"}]，這份同意書涵蓋所有權部的哪幾列，列號加畫面上看到的遮罩姓名）。
 * 前提：合約是自己組織的租賃草稿，組織是這個物件已核對的所有權人，已同意個資告知（POST .../notice）。
 * 同一份合約同一時間只有一份待核對的同意書，要先撤下才能再傳。請勿上傳身分證影本，平台不蒐集其他共有人的聯絡方式。
 * 成功回 201 與這份同意書（狀態 pending_review）。
 */
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind !== 'org') return jsonError(403, '此操作需要組織身分');
  // 先過權限，再把檔案讀進記憶體
  const denied = await authorizeOnly('co_owner_consent.upload', { type: 'contract', id });
  if (denied) return denied;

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
    { orgId: rc.orgId, partyId: rc.partyId, role: rc.role },
    id,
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
      return contractNotFound();
    case 'not_draft':
      return jsonError(409, '合約已送簽，不能再上傳同意書', 'not_draft');
    case 'not_open':
      // 只有申請版本會回 not_open（合約版本沒有這個結果），這裡為了窮盡所有結果而處理
      return jsonError(409, '申請已不是已接受，或合約已送出，不能再上傳同意書', 'not_open');
    case 'consent_required':
      return jsonError(403, '請先閱讀並同意共有人同意書個資告知', 'consent_required');
    case 'pending_exists':
      return jsonError(409, '這份合約已有一份待核對的同意書，請先撤下再重新上傳', 'pending_exists');
    case 'not_owner':
      return jsonError(409, '這個物件的所有權尚未通過核對，不能上傳同意書', 'not_owner');
    case 'no_roster':
      return jsonError(409, '這個物件沒有所有權部，沒有可選的共有人', 'no_roster');
    case 'signer_not_on_roster':
      return jsonError(409, '最新的所有權部上找不到你的那一列，請聯絡平台', 'signer_not_on_roster');
  }
}
