import { findActiveMemberIdentity } from '../case-store';
import type { OrgTx } from '../pg/with-tx';

// 屋主自營租賃（自管的租賃案件）的出租人 Email（#1125）。
// Email 是案件 `lessor` 成員（建立案件的屋主帳號）的 Email，簽署連結寄到這裡。
// 出租人的姓名不在這裡：它是核對過的姓名（#1286，owner-name.ts），取代 #1125 的組織名稱。

/** 讀不到案件的出租人成員，或他已經離開組織時回 null：簽署連結不得寄給離開的人（#1783）。 */
export async function selfManagedLessorEmailOf(tx: OrgTx, caseId: string): Promise<string | null> {
  return (await findActiveMemberIdentity(tx, caseId, 'lessor'))?.email ?? null;
}
