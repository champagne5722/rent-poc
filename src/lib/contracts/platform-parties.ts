import type { OrgTx } from '../pg/with-tx';
import { withAssignedPractitioner } from '../practice-platform-fields';
import type { Contract } from '../types';
import { ownerNameOf, resolveContractOwnerName, withOwnerName } from './owner-name';
import { withCorrectedTenantEmail } from './tenant-email';

/**
 * 草稿的當事人跟著平台的資料，只在記憶體換，不寫資料庫：
 * - 乙方在案件更正過的 email（#1268，withCorrectedTenantEmail）。
 * - 屋主那一方核對過的姓名（#1286，owner-name.ts）。姓名不可用時不換，送簽前檢查會擋下。
 * - 委託管理、包租與轉租的管理人員，與委託租賃的經紀人，換成席位上指派的人（#1665、#1670，withAssignedPractitioner）。
 * 讀草稿（讀合約的 API、草稿續編頁、建約精靈）、預覽 PDF 與記錄交付日用它，畫面與送簽的相同。
 * 不必換時回傳傳入的那一份，呼叫端得用 `===` 判斷有沒有換。不是草稿時原樣回傳。
 */
export async function withPlatformParties<C extends Contract>(tx: OrgTx, contract: C): Promise<C> {
  const corrected = await withAssignedPractitioner(tx, await withCorrectedTenantEmail(tx, contract));
  if (corrected.status !== 'draft') return corrected;
  const resolved = await resolveContractOwnerName(tx, corrected);
  if (!resolved?.ok || ownerNameOf(corrected) === resolved.name) return corrected;
  return { ...corrected, fields: withOwnerName(corrected.contract_type, corrected.fields, resolved.name) } as C;
}
