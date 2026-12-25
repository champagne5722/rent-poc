import { contractTypeDefinition } from '../contract-types';
import type { OrgTx } from '../pg/with-tx';
import type { Contract, ContractFields, RightsScope } from '../types';
import { getCaseSourceRequestId } from '../case-store/repository';
import { getContractCaseId } from '../contracts';
import { getMandateItems } from '../mandate-schedule/repository';
import {
  coOwnerConsentFactsOf,
  consentCheckApplies,
  rightsScopeOf,
  type CoOwnerConsentFacts,
  type CoOwnerConsentFactsInput,
  type RawCoOwnerConsent,
  type UnitCoOwnerConsentFacts,
} from './consent-threshold';
import { listRequestGrants } from './repository';
import { rightsScopeOf as marksRightsScopeOf, type UnitMarkRow } from '../management-platform';
import { rentalUnitOf } from './send-facts';

// 送簽前提的共有人同意事實（MIL-226 資料段，民法第 820 條第 1 項）。送簽、送簽預覽（/practitioners）與精靈共用，原因因此一致。

/**
 * 呼叫者組織是出面簽約的共有人：租賃合約由屋主組織自己送簽，registry.check_co_owner_consent 取 app.org_id 當簽約人。
 * 回 undefined（不檢查）的情況：
 *   1. 轉租：決定 7，明確排除。
 *   2. 委託管理合約（不綁單一物件）：逐個受託單位各問一次 registry.practice_co_owner_consent_met(來源申請, 租賃單位)，回陣列（MIL-212）。
 *      業者主辦的租賃代管與包租合約（物件在有效的申請裡）：呼叫 registry.practice_co_owner_consent_met(申請 ID, 租賃單位)，只得到布林（MIL-210 後半資料段二）。
 *   3. 合約沒有物件，或物件不是呼叫者組織的：前面的出租權源核對（loadLeasingAuthorityFacts）已經 fail closed，這裡不重複。
 * 一律由伺服器端的合約與物件決定，呼叫端不能傳入結果，也不能傳同意書涵蓋的列（由 check_co_owner_consent_for_contract 從營運者核對的紀錄算出）。
 * 同樣的所有權部，其他共有人在不在平台上，回應逐位元相同。
 */
export async function loadCoOwnerConsentFacts(
  tx: OrgTx,
  contract: { contract_type: Exclude<Contract['contract_type'], 'management'>; property_id: string | null },
): Promise<CoOwnerConsentFacts | undefined>;
export async function loadCoOwnerConsentFacts(
  tx: OrgTx,
  contract: Pick<Contract, 'id' | 'contract_type' | 'property_id'>,
): Promise<CoOwnerConsentFactsInput | undefined>;
export async function loadCoOwnerConsentFacts(
  tx: OrgTx,
  contract: { id?: string; contract_type: Contract['contract_type']; property_id: string | null },
): Promise<CoOwnerConsentFactsInput | undefined> {
  if (contract.contract_type === 'management') return contract.id ? loadManagementConsentFacts(tx, contract.id) : [{ status: 'practice', met: false }];
  if (!consentCheckApplies(contract.contract_type) || (contract.contract_type !== 'letting_mandate' && !contractTypeDefinition(contract.contract_type).requiresProperty)) return undefined;
  if (!contract.property_id) return undefined;
  const rentalUnitId = await rentalUnitOf(tx, contract.property_id);
  if (!rentalUnitId) return undefined;
  // 有合約 ID 時用 registry.check_co_owner_consent_for_contract：營運者核對通過、仍計入的同意書涵蓋的列會算進門檻（MIL-227 資料段二甲）。
  // 沒有合約 ID 的呼叫（測試與舊呼叫端）退回只算簽約人自己的舊函式
  const facts = contract.id ? await loadCoOwnerConsentFactsForContract(tx, contract.id) : await loadCoOwnerConsentFactsForUnit(tx, rentalUnitId);
  // 呼叫者在這個物件上沒有已核對的節點：業者因為有效的申請持有單位時，改用屋主的同意狀態（只有布林）
  if (facts.status !== 'not_applicable') return facts;
  return (await practiceConsentFacts(tx, rentalUnitId)) ?? facts;
}

/**
 * 委託管理合約逐個受託單位的同意事實（MIL-212，民法第 820 條第 1 項，主控依條文定案）。
 * 對清單的每個單位問 registry.practice_co_owner_consent_met(案件的來源申請, 租賃單位)，只得到布林：
 * 單獨所有、沒有所有權部的舊物件與已達門檻是 true。名單、人數、應有部分與差距業者一概讀不到。
 * 申請無效、清單是空的、案件沒有來源申請、清單的列沒有租賃單位，一律是 false（fail closed）。
 * 單位的名稱取業者自己清單的快照。
 */
async function loadManagementConsentFacts(tx: OrgTx, contractId: string): Promise<UnitCoOwnerConsentFacts[]> {
  const caseId = await getContractCaseId(tx, contractId);
  const sourceRequestId = caseId ? await getCaseSourceRequestId(tx, caseId) : null;
  const items = await getMandateItems(tx, contractId);
  if (!sourceRequestId || items.length === 0) return [{ status: 'practice', met: false }];
  const facts: UnitCoOwnerConsentFacts[] = [];
  for (const item of items) {
    let met = false;
    if (item.rentalUnitId) {
      const { rows } = await tx.query<{ ok: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [sourceRequestId, item.rentalUnitId]);
      met = rows[0]?.ok === true;
    }
    facts.push({ status: 'practice', met, unitLabel: item.propertyName });
  }
  return facts;
}

/**
 * 業者因為有效的申請持有這個租賃單位時的同意事實。沒有有效的申請回 undefined（前面的出租權源核對已經 fail closed）。
 * 對每一份有效的申請問 registry.practice_co_owner_consent_met，只得到布林：任何一份達標就算達標。
 * 屋主與共有人的名單、人數、應有部分與差距，業者一概讀不到（MIL-210 後半資料段二）。
 * 租賃代管案件（屋主出租、業者代管）用屋主的同意狀態，包租案件同樣，因為出租的是共有物。
 */
async function practiceConsentFacts(tx: OrgTx, rentalUnitId: string): Promise<CoOwnerConsentFacts | undefined> {
  const grants = await listRequestGrants(tx, rentalUnitId);
  if (grants.length === 0) return undefined;
  for (const grant of grants) {
    const { rows } = await tx.query<{ ok: boolean }>('SELECT registry.practice_co_owner_consent_met($1, $2) AS ok', [grant.requestId, rentalUnitId]);
    if (rows[0]?.ok === true) return { status: 'practice', met: true };
  }
  return { status: 'practice', met: false };
}

/**
 * 以合約讀共有人的同意事實（MIL-227 資料段二甲）。出面簽約的組織取自 app.org_id，涵蓋的列由資料庫從營運者核對的紀錄算出，呼叫端不能傳。
 * 回傳形狀與 loadCoOwnerConsentFactsForUnit 相同。合約不是呼叫者組織的，或不是租賃合約時回 not_applicable。
 */
export async function loadCoOwnerConsentFactsForContract(tx: OrgTx, contractId: string): Promise<CoOwnerConsentFacts> {
  const { rows } = await tx.query<{ r: RawCoOwnerConsent }>('SELECT registry.check_co_owner_consent_for_contract($1) AS r', [contractId]);
  return coOwnerConsentFactsOf(rows[0].r);
}

/** 以租賃單位讀共有人的同意事實。出面簽約的組織取自 app.org_id。建立合約時算權利範圍用它：這時還沒有同意書，涵蓋的列是空的。 */
export async function loadCoOwnerConsentFactsForUnit(tx: OrgTx, rentalUnitId: string): Promise<CoOwnerConsentFacts> {
  const { rows } = await tx.query<{ r: RawCoOwnerConsent }>('SELECT registry.check_co_owner_consent($1) AS r', [rentalUnitId]);
  return coOwnerConsentFactsOf(rows[0].r);
}

/**
 * 業者讀不到屋主的所有權部時，從有效的委託管理申請取委託人的權利範圍（#1337 第二段）：
 * 呼叫 registry.request_unit_marks，和委託管理契約的 units 是同一個來源、同一個換算（management-platform.ts 的 rightsScopeOf）。
 * 這個函式只回委託人自己的應有部分，其他共有人的資料業者讀不到、這裡也不會回。
 * 只看委託管理申請：包租與委託租賃的申請不是出租人本人的權利。每一份有效的申請依序問，第一個算得出來的為準；都沒有（沒有所有權部的舊物件、委託人不在最新的所有權部）回 undefined。
 */
export async function practiceRightsScopeOf(tx: OrgTx, rentalUnitId: string): Promise<RightsScope | undefined> {
  for (const grant of await listRequestGrants(tx, rentalUnitId)) {
    if (grant.kind !== 'management') continue;
    const scope = await requestRightsScopeOf(tx, grant.requestId, rentalUnitId);
    if (scope) return scope;
  }
  return undefined;
}

/**
 * 一份申請上，屋主對這個租賃單位的權利範圍。只回屋主自己的應有部分。
 * 包租契約書 v6 的草稿用它讀這個案件的來源申請（#1317）：包租契約的出租人就是送出申請的屋主。
 * 申請不是呼叫者組織的、已經無效、不含這個單位，或沒有所有權部時回 undefined。
 */
export async function requestRightsScopeOf(tx: OrgTx, requestId: string, rentalUnitId: string): Promise<RightsScope | undefined> {
  const { rows } = await tx.query<UnitMarkRow>(
    'SELECT rental_unit_id, building_no, rights_kind, share_num::text AS share_num, share_den::text AS share_den FROM registry.request_unit_marks($1)',
    [requestId],
  );
  const mark = rows.find((m) => m.rental_unit_id === rentalUnitId);
  return mark ? marksRightsScopeOf(mark) : undefined;
}

/**
 * 建立租賃合約時，把出面簽約人的權利範圍帶進欄位快照（MIL-226 決定 14）。
 * 出面簽約的組織取自呼叫者，值由伺服器端從最新核對的所有權部算出，不接受使用者傳入。
 * 單獨所有是「全部」。呼叫者不是已核對的所有權人（業者代管：讀不到屋主的所有權部）時，改用委託管理申請的值（practiceRightsScopeOf）。
 * 兩個來源都沒有（舊物件沒有所有權部、簽約人不在所有權部）時不帶，契約不印權利範圍。
 * 只有住宅租賃合約在這裡帶。包租 v6 取來源申請（requestRightsScopeOf），轉租 v5 取涵蓋的包租契約，都在 contracts/create-draft.ts（#1317）；
 * 更早的包租與轉租合約是自由文字 titleNote，委託管理合約沒有這一欄。
 */
export async function withRightsScope<F extends ContractFields>(tx: OrgTx, contractType: string, rentalUnitId: string, fields: F): Promise<F> {
  if (contractType !== 'lease') return fields;
  const facts = await loadCoOwnerConsentFactsForUnit(tx, rentalUnitId);
  // 呼叫者在這個物件上沒有已核對的節點時才改用申請的值：自己是所有權人時，所有權部是最新的來源
  const scope = rightsScopeOf(facts) ?? (facts.status === 'not_applicable' ? await practiceRightsScopeOf(tx, rentalUnitId) : undefined);
  return scope ? ({ ...fields, rightsScope: scope } as F) : fields;
}
