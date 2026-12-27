import { getCaseSourceRequestId } from '../case-store/repository';
import { getContractCaseId } from '../contracts';
import { contractTypeDefinition } from '../contract-types';
import type { LeasingAuthoritySendFacts, LeasingAuthoritySendFactsInput } from '../leasing-authority/preconditions';
import { getMandateItems } from '../mandate-schedule/repository';
import { inOwnOrg } from '../pg/acting-org';
import type { OrgTx } from '../pg/with-tx';
import type { Contract } from '../types';
import { leasingAuthorityFactsOf } from './gate';
import { getOwnershipGate } from './repository';

// 送簽前提的權源事實（MIL-205，ADR-0028 決議 5）。送簽與送簽預覽（/practitioners）共用，原因因此一致。

/**
 * 讀合約的物件，查這個組織對它有沒有已驗證的所有權節點，組成 `checkSendPreconditions` 的 `leasingAuthority`。
 * 委託管理合約（不綁單一物件）逐個受託單位各產生一份事實，回陣列（MIL-212，見 `loadManagementAuthorityFacts`）。
 * 合約沒有物件時，視為沒有通過核對（fail closed），不放行。
 * 一律由伺服器端的合約與物件決定，呼叫端不能傳入結果。
 */
export async function loadLeasingAuthorityFacts(
  tx: OrgTx,
  contract: { contract_type: Exclude<Contract['contract_type'], 'management'>; property_id: string | null },
): Promise<LeasingAuthoritySendFacts | undefined>;
export async function loadLeasingAuthorityFacts(
  tx: OrgTx,
  contract: Pick<Contract, 'id' | 'contract_type' | 'property_id'>,
): Promise<LeasingAuthoritySendFactsInput | undefined>;
export async function loadLeasingAuthorityFacts(
  tx: OrgTx,
  contract: { id?: string; contract_type: Contract['contract_type']; property_id: string | null },
): Promise<LeasingAuthoritySendFactsInput | undefined> {
  if (contract.contract_type === 'management') return contract.id ? loadManagementAuthorityFacts(tx, contract.id) : [failClosedFacts('')];
  // 委託租賃契約不從物件建立，但受託的單位就是合約的物件：來源申請必須仍然有效（#855）
  if (contract.contract_type !== 'letting_mandate' && !contractTypeDefinition(contract.contract_type).requiresProperty) return undefined;
  const rentalUnitId = contract.property_id ? await rentalUnitOf(tx, contract.property_id) : null;
  // 屋主接手的案件：出租權源是屋主自己的節點，回屋主的組織讀（#1594）
  const gate = rentalUnitId ? await inOwnOrg(tx, () => getOwnershipGate(tx, rentalUnitId)) : { established: false, nodeStatus: null, node: null };
  return leasingAuthorityFactsOf(rentalUnitId ?? '', gate);
}

/** 物件所在的租賃單位。物件不存在或不是呼叫者組織的（RLS 看不到）時回 null。 */
export async function rentalUnitOf(tx: OrgTx, propertyId: string): Promise<string | null> {
  const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.properties WHERE id = $1', [propertyId]);
  return rows[0]?.rental_unit_id ?? null;
}

/** 沒有通過核對的事實：沒有權源，原因只列「物件尚未通過平台的文件核對」。與沒有申請、申請無效的結果相同。 */
function failClosedFacts(rentalUnitId: string, unitLabel?: string): LeasingAuthoritySendFacts {
  return { rentalUnitId, primaryAuthority: null, propertyNotVerified: true, hasPendingSuspectedDuplicate: false, ...(unitLabel ? { unitLabel } : {}) };
}

/**
 * 委託管理合約逐個受託單位產生出租權源事實（MIL-212，決定 6）。清單的每個單位都必須：
 * 1. 業者因為「這個案件的來源申請」而持有，權源種類是 `mandate_request`。申請現在有效（沒結束、沒失效、屋主還持有）。
 *    業者因為別的申請（例如住宅包租申請）持有同一個單位，或有自己的節點，都不算：委託管理的權源只認這份申請。
 * 2. 物件已成立並通過核對（由申請決定，`getOwnershipGate`）。
 * 單位的名稱取業者自己清單的快照，不用屋主的資料。清單是空的、案件沒有來源申請（舊資料）、清單的列沒有租賃單位（舊資料），
 * 一律 fail closed。任何一個單位不過，送簽就被擋下，原因指出是哪一個單位。
 * 來源申請與清單都由伺服器端依合約讀取，呼叫端不能傳入。
 */
export async function loadManagementAuthorityFacts(tx: OrgTx, contractId: string): Promise<LeasingAuthoritySendFacts[]> {
  const caseId = await getContractCaseId(tx, contractId);
  const sourceRequestId = caseId ? await getCaseSourceRequestId(tx, caseId) : null;
  const items = await getMandateItems(tx, contractId);
  if (!sourceRequestId || items.length === 0) return [failClosedFacts('')];
  const facts: LeasingAuthoritySendFacts[] = [];
  for (const item of items) {
    if (!item.rentalUnitId) {
      facts.push(failClosedFacts('', item.propertyName));
      continue;
    }
    const gate = await getOwnershipGate(tx, item.rentalUnitId);
    const grant = gate.requestGrants?.find((g) => g.requestId === sourceRequestId && g.kind === 'management');
    if (!gate.viaRequest || !grant) {
      facts.push(failClosedFacts(item.rentalUnitId, item.propertyName));
      continue;
    }
    // 只留這個案件的來源申請當權源：同一個單位的別份申請不影響結果
    facts.push({ ...leasingAuthorityFactsOf(item.rentalUnitId, { ...gate, requestGrants: [grant] }), unitLabel: item.propertyName });
  }
  return facts;
}
