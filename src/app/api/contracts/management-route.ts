import { authorize } from '@/lib/authorize';
import { attachContract, CaseCreationBlocked, createEntrustmentCase, loadPracticeEligibility, notifyMandatorToFillContact } from '@/lib/case-store';
import { practiceFactsFor } from '@/lib/cases';
import { createContract } from '@/lib/contracts';
import { loadManagementPlatformData } from '@/lib/management-platform';
import { applyPlatformManagementData } from '@/lib/management-notice-fields';
import { initialFieldsFor } from '@/lib/contract-types';
import { jsonError, jsonOk } from '@/lib/http';
import { mandateItemFromProperty } from '@/lib/mandate-schedule';
import { replaceMandateItems } from '@/lib/mandate-schedule/repository';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '@/lib/ownership/gate';
import { SOURCE_REQUEST_INVALID_CODE, SOURCE_REQUEST_INVALID_MESSAGE } from '@/lib/case-store';
import type { ManagementContractFields } from '@/lib/types';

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
    // 委託案件來自申請，主辦組織是申請的業者那一方：沒有執業主體的組織沒有業者的角色（#855 丙段）
    const hostRole = rc.hasPracticeEntity ? 'practice' : 'owner';
    const practice = hostRole === 'practice' ? practiceFactsFor('management', await loadPracticeEligibility(tx)) : null;
    let created;
    try {
      created = await createEntrustmentCase(tx, {
        orgId: rc.orgId,
        hostRole,
        caseKind: 'management',
        requestId,
        mandataryPartyId: rc.partyId,
        practice,
      });
    } catch (error) {
      // createEntrustmentCase 在寫入任何資料前就丟錯，這裡回應不會留下半套資料
      if (error instanceof CaseCreationBlocked) {
        const reason = error.reasons[0];
        if (reason.code === PROPERTY_NOT_VERIFIED_CODE) return jsonError(409, PROPERTY_NOT_VERIFIED_MESSAGE, PROPERTY_NOT_VERIFIED_CODE);
        return jsonError(409, reason.message, reason.code);
      }
      throw error;
    }

    // 受託人（乙方）預設是建約的使用者，擬約時可以改成別的簽約代表
    const { rows } = await tx.query<{ display_name: string; email: string }>('SELECT display_name, email FROM control.parties WHERE id = $1', [rc.partyId]);
    const items = created.units.map((unit) => mandateItemFromProperty({ id: unit.propertyId, name: unit.name, address: unit.address, rentalUnitId: unit.rentalUnitId }));
    // 平台帶入的欄位（受託人、管理人員、每個單位的建號與權利範圍）一開始就寫進草稿，之後每次存檔與送簽前都重新帶入
    const fields = applyPlatformManagementData(
      {
        ...(initialFieldsFor('management', {}) as ManagementContractFields),
        mandatorName: created.principal.displayName,
        mandatorEmail: created.principal.email,
        mandataryName: rows[0]?.display_name ?? '',
        mandataryEmail: rows[0]?.email ?? '',
      },
      await loadManagementPlatformData(tx, requestId, items),
    );
    const contractId = await createContract(tx, { property_id: null, fields, contract_type: 'management', case_id: created.caseId });
    await attachContract(tx, created.caseId, contractId, { actor: { partyId: rc.partyId } });
    await replaceMandateItems(tx, contractId, items);
    // 委託人的戶籍地址、通訊地址與聯絡電話只由委託人自己填：通知屋主去填（#252）。代辦申請的屋主沒有能登入的帳號，函式不通知
    await notifyMandatorToFillContact(tx, created.caseId);
    return jsonOk({ data: { id: contractId, case_id: created.caseId, case_kind: 'management' } }, { status: 201 });
  });
}
