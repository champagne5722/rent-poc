import { findActiveMemberIdentity, getCase } from '../case-store/repository';
import { practiceRoleOf } from '../contract-types/signatory';
import { signerRoleTitle } from '../labels';
import type { OrgTx } from '../pg/with-tx';
import { registryInTx } from '../practice-registry';
import { getAssignments } from '../practitioner-assignment/repository';
import type { Contract } from '../types';

// 列為簽署人的組織成員，現在還在不在組織（#1783）。簽署人離開之後，不得把有承租人姓名的契約送給他簽。
// 誰是組織派的簽署人，依合約而定：
// - 自營租賃：案件的出租人成員（建立案件的人），第一次出租與續約相同。
// - 包租、轉租、委託管理、委託租賃：業者那一方指派的當事人簽署人。建立案件的人不一定是簽署人，不看他。
// - 代管租賃的出租人、包租的出租人與委託人是屋主本人，不靠主辦組織的成員資格，不在這裡判斷。
// 看的是成員資格，不是草稿上的 Email，所以換信箱、由同事代送都不受影響。只問不握成員資格的鎖，理由見 findActiveMemberIdentity。

export const LESSOR_LEFT_CODE = 'lessor_left';
/** 在放棄前提示原租約的歸還限制，與同組織、同承租人的續租例外一致（#1705）。 */
export const LESSOR_LEFT_MESSAGE = '出租人已離開組織，重新加入後可沿用這份草稿。若要放棄案件再從物件重建，先確認上一份租約的房子是否已歸還，租約到期未歸還時，換承租人請先完成退租點交，同一組織與原承租人續租免做退租點交。';

/** 自營租賃案件的出租人已經離開組織。其他案件回 false。 */
export async function selfManagedLessorLeft(tx: OrgTx, caseId: string): Promise<boolean> {
  const record = await getCase(tx, caseId);
  if (record?.caseKind !== 'lease' || record.businessType !== 'self_managed') return false;
  return (await findActiveMemberIdentity(tx, caseId, 'lessor')) === null;
}

/**
 * 業者那一方指派的當事人簽署人已經不是所選執業主體的成員時，回他的稱謂；還在、沒有指派、或合約沒有業者那一方時回 null。
 * 送簽前檢查（practitioner-assignment/service.ts）用同一份登錄判斷同一件事，也擋沒有指派的。這裡是檢查之後才離開的最後防線。
 */
export async function practiceSignerLeft(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type'>): Promise<string | null> {
  const role = practiceRoleOf(contract.contract_type);
  if (role === null) return null;
  const assigned = (await getAssignments(tx, contract.id)).find((a) => a.partySignerId);
  if (!assigned?.partySignerId) return null;
  const signer = await registryInTx(tx).getPartySigner(assigned.partySignerId);
  return signer?.entityId === assigned.entityId ? null : signerRoleTitle(role, contract.contract_type);
}
