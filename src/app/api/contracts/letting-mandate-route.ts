import { authorize } from '@/lib/authorize';
import { SOURCE_REQUEST_INVALID_CODE, SOURCE_REQUEST_INVALID_MESSAGE } from '@/lib/case-store';
import { createLettingMandateCaseDraft } from '@/lib/contracts/create-draft';
import { jsonError } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { draftCreateResponse } from './draft-response';

// 經紀業者從已接受的委託租賃申請建立委託租賃案件與契約草稿（#855，ADR-0106 決議 1、ADR-0112 決議 10）。
// `POST /api/contracts` 帶 `case_kind: 'letting_mandate'`、`request_id`，申請含多個租賃單位時另帶 `rental_unit_id`。
//
// 規則和委託管理相同（management-route.ts）：
// - 只有經紀業別已驗證、有可簽章經紀人的執業主體組織能建。
// - 申請由資料庫決定。格式錯誤、不存在、別的組織的、已結束、種類不符，或單位不在申請裡，回應逐位元相同（409 `source_request_invalid`）。
// - 委託人由申請帶入，受託人與經紀人由登錄資料帶入，呼叫端不能指定。

const sourceRequestInvalid = () => jsonError(409, SOURCE_REQUEST_INVALID_MESSAGE, SOURCE_REQUEST_INVALID_CODE);

export async function createLettingMandateFromRequest(input: { contract_type?: unknown; request_id?: unknown; rental_unit_id?: unknown }): Promise<Response> {
  if (input.contract_type !== undefined && input.contract_type !== 'letting_mandate') return jsonError(400, '合約類型與案件種類不符');
  if (!isUlid(input.request_id) || (input.rental_unit_id !== undefined && !isUlid(input.rental_unit_id))) return sourceRequestInvalid();
  const requestId = input.request_id;
  const rentalUnitId = input.rental_unit_id ?? null;

  return inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'contract.draft_send', { type: 'org' });
    // 核心在 lib/contracts/create-draft.ts（種子共用）。時間取處理當下的系統時間，不讀請求內容
    const result = await createLettingMandateCaseDraft(tx, { orgId: rc.orgId, partyId: rc.partyId, hasPracticeEntity: rc.hasPracticeEntity }, { requestId, rentalUnitId }, new Date());
    return draftCreateResponse(result, sourceRequestInvalid);
  });
}
