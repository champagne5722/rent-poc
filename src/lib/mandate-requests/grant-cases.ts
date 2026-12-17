// 申請讓業者看得到物件的共用案例（MIL-210 後半資料段一，MIL-239 接上連結的案件）。TypeScript 的 requestGrantsProperty（grant.test.ts）與
// 資料庫的 registry.request_valid_for_unit（src/lib/pg/practice-visibility.test.ts）跑同一份，確認兩邊對每個案例的結果相同。
// 只給測試用。
//
// 時間以「接受後經過的小時」表示。接受後 720 小時（30 天）起，沒送出合約的申請失效。
// 已完成的申請看連結的案件：linkedCases 是申請連結的全部案件。資料庫側為每個案件建一列 org.cases，狀態直接寫成案例指定的值。
import type { StatutoryCaseKind } from '../cases/case-kind';
import type { MandateRequestKind, StoredStatus } from './status';

export interface GrantCaseLinked {
  caseKind: StatutoryCaseKind;
  state: string;
  /** 案件的租賃單位不是被問的那一個（申請含另一個單位）。預設是同一個。 */
  onOtherUnit?: boolean;
}

export interface GrantCase {
  name: string;
  /** 申請的種類，預設是委託管理申請。 */
  requestKind?: MandateRequestKind;
  status: StoredStatus;
  /** 讀取時距離接受的小時數。只有接受過的狀態有意義。 */
  hoursSinceAccepted?: number;
  contractSent?: boolean;
  unitInRequest?: boolean;
  established?: boolean;
  ownerHolds?: boolean;
  linkedCases?: readonly GrantCaseLinked[];
  expected: boolean;
}

export const GRANT_CASES: readonly GrantCase[] = [
  // 申請的狀態
  { name: '待屋主確認：無效', status: 'pending_owner', expected: false },
  { name: '待業者接受：無效（接受之前業者讀不到）', status: 'pending_practice', expected: false },
  { name: '已接受，剛接受：有效', status: 'accepted', hoursSinceAccepted: 1, expected: true },
  { name: '已接受，接受後 719 小時：有效', status: 'accepted', hoursSinceAccepted: 719, expected: true },
  { name: '已接受，接受後剛好 720 小時：失效', status: 'accepted', hoursSinceAccepted: 720, expected: false },
  { name: '已接受，接受後 800 小時：失效', status: 'accepted', hoursSinceAccepted: 800, expected: false },
  { name: '已接受，已送出合約，接受後 800 小時：不受 30 天限制，有效', status: 'accepted', hoursSinceAccepted: 800, contractSent: true, expected: true },
  { name: '未接受：無效', status: 'declined', expected: false },
  { name: '已收回：無效', status: 'withdrawn', expected: false },
  { name: '已結束：無效', status: 'ended', hoursSinceAccepted: 2, expected: false },
  // 已完成：看連結的主要案件
  { name: '已完成，沒有連結的案件：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, expected: false },
  { name: '已完成，委託管理案件簽署中：有效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'signing' }], expected: true },
  { name: '已完成，委託管理案件生效中：有效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'active' }], expected: true },
  { name: '已完成，委託管理案件還是草稿：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'draft' }], expected: false },
  { name: '已完成，委託管理案件已終止：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'terminated' }], expected: false },
  { name: '已完成，委託管理案件已到期：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'expired' }], expected: false },
  { name: '已完成，委託管理案件已中止：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'aborted' }], expected: false },
  { name: '已完成，包租案件簽署中：有效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'signing' }], expected: true },
  { name: '已完成，包租案件生效中：有效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'active' }], expected: true },
  { name: '已完成，包租案件退租點交中：有效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'move_out' }], expected: true },
  { name: '已完成，包租案件結算中：有效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'settling' }], expected: true },
  { name: '已完成，包租案件已結案：無效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'closed' }], expected: false },
  { name: '已完成，包租案件已中止：無效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'aborted' }], expected: false },
  { name: '已完成，包租案件還是草稿：無效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'draft' }], expected: false },
  // 已完成：多個案件，以涵蓋這個單位的主要案件為準
  { name: '已完成，一個案件已結案、另一個生效中：有效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'closed' }, { caseKind: 'master_lease', state: 'active' }], expected: true },
  { name: '已完成，生效中的案件在申請含的另一個單位：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'active', onOtherUnit: true }], expected: false },
  { name: '已完成，這個單位的案件已終止、另一個單位的案件生效中：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'terminated' }, { caseKind: 'management', state: 'active', onOtherUnit: true }], expected: false },
  { name: '已完成，委託管理案件已終止、其下的代管租賃案件生效中：無效（只看主要案件）', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'terminated' }, { caseKind: 'lease', state: 'active' }], expected: false },
  { name: '已完成，只有代管租賃案件生效中、沒有委託管理案件：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'lease', state: 'active' }], expected: false },
  { name: '已完成，包租案件已結案、其下的轉租案件生效中：無效（只看主要案件）', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'closed' }, { caseKind: 'sublease', state: 'active' }], expected: false },
  { name: '已完成，包租案件生效中、其下的轉租案件已結案：有效', requestKind: 'master_lease', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'master_lease', state: 'active' }, { caseKind: 'sublease', state: 'closed' }], expected: true },
  // 物件與屋主
  { name: '已接受，租賃單位不在申請裡：無效', status: 'accepted', hoursSinceAccepted: 1, unitInRequest: false, expected: false },
  { name: '已接受，物件還沒成立：無效', status: 'accepted', hoursSinceAccepted: 1, established: false, expected: false },
  { name: '已接受，屋主的所有權節點已失效（房子賣掉）：無效', status: 'accepted', hoursSinceAccepted: 1, ownerHolds: false, expected: false },
  { name: '已完成，屋主的所有權節點已失效：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'active' }], ownerHolds: false, expected: false },
  { name: '已完成，物件還沒成立：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'active' }], established: false, expected: false },
  { name: '已完成，租賃單位不在申請裡：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'management', state: 'active' }], unitInRequest: false, expected: false },
  { name: '委託租賃申請已完成，委託租賃案件生效中：有效', requestKind: 'letting_mandate', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'letting_mandate', state: 'active' }], expected: true },
  { name: '委託租賃申請已完成，委託租賃案件已到期：無效', requestKind: 'letting_mandate', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCases: [{ caseKind: 'letting_mandate', state: 'expired' }], expected: false },
];
