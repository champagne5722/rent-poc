import { contractTypeDefinition } from '../contract-types';
import type { OrgTx } from '../pg/with-tx';
import type { Contract, ContractFields } from '../types';
import { coOwnerConsentFactsOf, consentCheckApplies, rightsScopeOf, type CoOwnerConsentFacts, type RawCoOwnerConsent } from './consent-threshold';
import { rentalUnitOf } from './send-facts';

// 送簽前提的共有人同意事實（MIL-226 資料段，民法第 820 條第 1 項）。送簽、送簽預覽（/practitioners）與精靈共用，原因因此一致。

/**
 * 呼叫者組織是出面簽約的共有人：租賃合約由屋主組織自己送簽，registry.check_co_owner_consent 取 app.org_id 當簽約人。
 * 回 undefined（不檢查）的情況：
 *   1. 轉租：決定 7，明確排除。
 *   2. 合約類型不綁物件（委託管理）：它現在不能送簽。業者主辦的包租與委託管理，接線留給 MIL-211、MIL-212，
 *      要改呼叫 registry.practice_co_owner_consent_met(申請 ID, 租賃單位)，只得到布林。
 *   3. 合約沒有物件，或物件不是呼叫者組織的：前面的出租權源核對（loadLeasingAuthorityFacts）已經 fail closed，這裡不重複。
 * 一律由伺服器端的合約與物件決定，呼叫端不能傳入結果，也不能傳同意書涵蓋的列（MIL-227 由自己的函式傳）。
 * 同樣的所有權部，其他共有人在不在平台上，回應逐位元相同。
 */
export async function loadCoOwnerConsentFacts(
  tx: OrgTx,
  contract: Pick<Contract, 'contract_type' | 'property_id'>,
): Promise<CoOwnerConsentFacts | undefined> {
  if (!consentCheckApplies(contract.contract_type) || !contractTypeDefinition(contract.contract_type).requiresProperty) return undefined;
  if (!contract.property_id) return undefined;
  const rentalUnitId = await rentalUnitOf(tx, contract.property_id);
  if (!rentalUnitId) return undefined;
  return loadCoOwnerConsentFactsForUnit(tx, rentalUnitId);
}

/** 以租賃單位讀共有人的同意事實。出面簽約的組織取自 app.org_id。建立合約時算權利範圍也用它。 */
export async function loadCoOwnerConsentFactsForUnit(tx: OrgTx, rentalUnitId: string): Promise<CoOwnerConsentFacts> {
  const { rows } = await tx.query<{ r: RawCoOwnerConsent }>('SELECT registry.check_co_owner_consent($1) AS r', [rentalUnitId]);
  return coOwnerConsentFactsOf(rows[0].r);
}

/**
 * 建立租賃合約時，把出面簽約人的權利範圍帶進欄位快照（MIL-226 決定 14）。
 * 出面簽約的組織取自呼叫者，值由伺服器端從最新核對的所有權部算出，不接受使用者傳入。
 * 單獨所有是「全部」。沒有所有權部（舊物件）、呼叫者不是已核對的所有權人或簽約人不在所有權部時不帶，契約不印權利範圍。
 * 只有租賃合約帶：包租與轉租合約的權利範圍是自由文字 titleNote，委託管理合約沒有這一欄。
 */
export async function withRightsScope<F extends ContractFields>(tx: OrgTx, contractType: string, rentalUnitId: string, fields: F): Promise<F> {
  if (contractType !== 'lease') return fields;
  const scope = rightsScopeOf(await loadCoOwnerConsentFactsForUnit(tx, rentalUnitId));
  return scope ? ({ ...fields, rightsScope: scope } as F) : fields;
}
