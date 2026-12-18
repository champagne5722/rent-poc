import { authorize } from '@/lib/authorize';
import {
  attachContract,
  CaseCreationBlocked,
  createEntrustmentCase,
  loadPracticeEligibility,
  SOURCE_REQUEST_INVALID_CODE,
  SOURCE_REQUEST_INVALID_MESSAGE,
} from '@/lib/case-store';
import { practiceFactsFor } from '@/lib/cases';
import { initialFieldsFor } from '@/lib/contract-types';
import { createContract } from '@/lib/contracts';
import { jsonError, jsonOk } from '@/lib/http';
import { applyLettingPlatformData, loadLettingPlatformData } from '@/lib/letting-mandate/platform';
import { inOrgTxAs } from '@/lib/org-route';
import { PROPERTY_NOT_VERIFIED_CODE, PROPERTY_NOT_VERIFIED_MESSAGE } from '@/lib/ownership/gate';
import { isUlid } from '@/lib/pg/ulid';
import type { LettingMandateContractFields } from '@/lib/types';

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
    // 委託案件來自申請，主辦組織是申請的業者那一方：沒有執業主體的組織沒有業者的角色（#855 丙段）
    const hostRole = rc.hasPracticeEntity ? 'practice' : 'owner';
    const practice = hostRole === 'practice' ? practiceFactsFor('letting_mandate', await loadPracticeEligibility(tx)) : null;
    let created;
    try {
      created = await createEntrustmentCase(tx, { orgId: rc.orgId, hostRole, caseKind: 'letting_mandate', requestId, rentalUnitId, mandataryPartyId: rc.partyId, practice });
    } catch (error) {
      // createEntrustmentCase 在寫入任何資料前就丟錯，這裡回應不會留下半套資料
      if (error instanceof CaseCreationBlocked) {
        const reason = error.reasons[0];
        if (reason.code === PROPERTY_NOT_VERIFIED_CODE) return jsonError(409, PROPERTY_NOT_VERIFIED_MESSAGE, PROPERTY_NOT_VERIFIED_CODE);
        return jsonError(409, reason.message, reason.code);
      }
      throw error;
    }

    const unit = created.units[0];
    const { rows } = await tx.query<{ email: string }>('SELECT email FROM control.parties WHERE id = $1', [rc.partyId]);
    const initial = initialFieldsFor('letting_mandate', {}) as LettingMandateContractFields;
    const fields = applyLettingPlatformData(
      {
        ...initial,
        mandatorName: created.principal.displayName,
        mandatorEmail: created.principal.email,
        mandataryEmail: rows[0]?.email ?? '',
        property: { ...initial.property, owners: created.principal.displayName, address: unit.address },
      },
      await loadLettingPlatformData(tx, requestId, unit.rentalUnitId, null),
    );
    const contractId = await createContract(tx, { property_id: unit.propertyId, fields, contract_type: 'letting_mandate', case_id: created.caseId });
    await attachContract(tx, created.caseId, contractId, { actor: { partyId: rc.partyId } });
    return jsonOk({ data: { id: contractId, case_id: created.caseId, case_kind: 'letting_mandate' } }, { status: 201 });
  });
}
