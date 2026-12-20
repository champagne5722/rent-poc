import { findActiveMemberIdentity, getOrgName } from '../case-store';
import type { OrgTx } from '../pg/with-tx';

// 屋主自營租賃（自管的租賃案件）的出租人（#1125）。
// 姓名是主辦組織登記的名稱（個人屋主是本人姓名，法人屋主是法人名稱），不是帳號的顯示名稱。
// Email 是案件 `lessor` 成員（建立案件的屋主帳號）的 Email，簽署連結寄到這裡。
// 建立草稿時帶入；出租人空白的既有草稿在存檔時補帶入（只補空白，不蓋掉使用者已填的值）。

export interface LessorParty {
  name: string;
  email: string;
}

/** 讀不到案件的出租人成員或組織名稱時回 null。 */
export async function selfManagedLessorOf(tx: OrgTx, orgId: string, caseId: string): Promise<LessorParty | null> {
  const lessor = await findActiveMemberIdentity(tx, caseId, 'lessor');
  const name = (await getOrgName(tx, orgId))?.trim();
  if (!lessor || !name) return null;
  return { name, email: lessor.email };
}
