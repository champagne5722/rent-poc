import { authorize } from '@/lib/authorize';
import { createManagementCaseDraft } from '@/lib/contracts/create-draft';
import { jsonError } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { SOURCE_REQUEST_INVALID_CODE, SOURCE_REQUEST_INVALID_MESSAGE } from '@/lib/case-store';
import { draftCreateResponse } from './draft-response';

// 業者從已接受的申請建立委託管理案件與合約草稿（MIL-212 資料段一，ADR-0029、ADR-0030 決議 1）。
// `POST /api/contracts` 帶 `case_kind: 'management'` 與 `request_id` 時走這裡。
//
// 規則：
// - 只有執業主體組織能建。屋主組織與平台營運者被 `decideCaseCreation` 擋下（409 `host_org_not_allowed`）。
// - 申請由資料庫決定：必須是呼叫者組織的、現在有效、種類是委託管理、屋主送出時已同意告知。
//   `request_id` 格式錯誤、不存在、別的組織的、已結束、已失效，回應逐位元相同（409 `source_request_invalid`）。
// - 委託人（甲方）由申請帶入，呼叫端不能指定。只支援自然人的委託人（主控決定）。
// - 委託標的清單由申請涵蓋的租賃單位帶入，範圍先留空，由業者在擬約時勾選。
// - 案件、成員、合約、清單、稽核事件與給屋主的「請填資料」通知同一個交易。被擋下時什麼都沒寫。

/** 舊的建立方式（`contract_type: 'management'`，沒有申請）已關閉。 */
export const MANAGEMENT_LEGACY_PATH_CLOSED_CODE = 'management_requires_request';
export const MANAGEMENT_LEGACY_PATH_CLOSED_MESSAGE = '委託管理合約由受託的業者從已接受的申請建立，屋主端不能建立';

export function legacyManagementPathClosed(): Response {
  return jsonError(400, MANAGEMENT_LEGACY_PATH_CLOSED_MESSAGE, MANAGEMENT_LEGACY_PATH_CLOSED_CODE);
}

function sourceRequestInvalid(): Response {
  return jsonError(409, SOURCE_REQUEST_INVALID_MESSAGE, SOURCE_REQUEST_INVALID_CODE);
}

export async function createManagementFromRequest(input: { contract_type?: unknown; request_id?: unknown }): Promise<Response> {
  if (input.contract_type !== undefined && input.contract_type !== 'management') return jsonError(400, '合約類型與案件種類不符');
  // 格式錯誤與不存在的申請同一個回應
  if (!isUlid(input.request_id)) return sourceRequestInvalid();
  const requestId = input.request_id;

  return inOrgTxAs(async (tx, rc) => {
    // 沒有案件的合約授權（admin、staff）。viewer 被拒
    await authorize(tx, 'contract.draft_send', { type: 'org' });
    // 核心在 lib/contracts/create-draft.ts（種子共用）。時間取處理當下的系統時間，不讀請求內容
    const result = await createManagementCaseDraft(tx, { orgId: rc.orgId, partyId: rc.partyId, hasPracticeEntity: rc.hasPracticeEntity }, { requestId }, new Date());
    return draftCreateResponse(result, sourceRequestInvalid);
  });
}
