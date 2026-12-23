// 草稿合約中，業者不能改的當事人（MIL-212 畫面段甲，補丁二）。純函式，沒有 I/O。
//
// 下列三種合約的出租人或委託人（甲方）由伺服器依申請或案件成員帶入，業者在草稿裡改不了：
// - 委託管理合約：委託人由申請帶入。
// - 來自申請的包租合約：出租人是申請的委託人（屋主）。簽署連結寄給這個 email，案件成員也是這個人，兩者必須一致。
// - 租賃代管合約：出租人是案件的 lessor 成員，取自委託管理案件的委託人。
// - 租賃自管合約：出租人的姓名是屋主核對過的姓名，Email 是屋主帳號的 Email（#1125、#1286）。
// 伺服器端（PUT /api/contracts/[id]）與畫面端（建約精靈停用欄位）共用這個判斷，兩邊不會各寫一套。
// 這是縮緊：只多鎖欄位，不放寬任何權限。

import type { ContractType } from './labels';
import type { RoutingFacts } from './signature-routing/types';
import type { ContractPartyRole } from './types';

export interface LockedPartyInput {
  contractType: ContractType;
  /** 案件的分流事實（取自案件列，不取合約欄位快照，業者改不了）。分流條件無效時是 null。 */
  routing: RoutingFacts | null;
  /** 合約所屬的案件是否來自申請（`cases.source_request_id` 不是空值）。 */
  hasSourceRequest: boolean;
}

/** 伺服器鎖住、畫面要停用的當事人角色。沒有鎖的合約回空陣列。 */
export function lockedPartyRolesOf({ contractType, routing, hasSourceRequest }: LockedPartyInput): ContractPartyRole[] {
  if (contractType === 'management' || contractType === 'letting_mandate') return ['party_a'];
  if (contractType === 'master_lease') return hasSourceRequest ? ['party_a'] : [];
  // 租賃的出租人是屋主：代管與自管都鎖（#1286：屋主的姓名在畫面上不能改，要改就重新送件核對）
  if (contractType === 'lease' && routing?.documentType === 'lease' && routing.caseKind === 'lease') return ['party_a'];
  return [];
}
