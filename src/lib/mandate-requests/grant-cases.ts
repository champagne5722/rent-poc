// 申請讓業者看得到物件的共用案例（MIL-210 後半資料段一）。TypeScript 的 requestGrantsProperty（grant.test.ts）與
// 資料庫的 registry.request_valid_for_unit（src/lib/pg/practice-visibility.test.ts）跑同一份，確認兩邊對每個案例的結果相同。
// 只給測試用。
//
// 時間以「接受後經過的小時」表示。接受後 720 小時（30 天）起，沒送出合約的申請失效。
// linkedCaseState 不是 null 的案例只有 TypeScript 側跑：申請與案件的連結還沒有（org.cases 沒有 request_id），資料庫側不知道案件狀態。
import type { StoredStatus } from './status';

export interface GrantCase {
  name: string;
  status: StoredStatus;
  /** 讀取時距離接受的小時數。只有接受過的狀態有意義。 */
  hoursSinceAccepted?: number;
  contractSent?: boolean;
  unitInRequest?: boolean;
  established?: boolean;
  ownerHolds?: boolean;
  linkedCaseState?: string | null;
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
  // 已完成：看連結的案件
  { name: '已完成，沒有連結的案件：視為有效（連結還沒做）', status: 'completed', hoursSinceAccepted: 100, contractSent: true, expected: true },
  { name: '已完成，案件簽署中：有效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCaseState: 'signing', expected: true },
  { name: '已完成，案件生效中：有效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCaseState: 'active', expected: true },
  { name: '已完成，委託管理案件已終止：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCaseState: 'terminated', expected: false },
  { name: '已完成，委託管理案件已到期：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCaseState: 'expired', expected: false },
  { name: '已完成，案件已結案：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCaseState: 'closed', expected: false },
  { name: '已完成，案件已中止：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, linkedCaseState: 'aborted', expected: false },
  // 物件與屋主
  { name: '已接受，租賃單位不在申請裡：無效', status: 'accepted', hoursSinceAccepted: 1, unitInRequest: false, expected: false },
  { name: '已接受，物件還沒成立：無效', status: 'accepted', hoursSinceAccepted: 1, established: false, expected: false },
  { name: '已接受，屋主的所有權節點已失效（房子賣掉）：無效', status: 'accepted', hoursSinceAccepted: 1, ownerHolds: false, expected: false },
  { name: '已完成，屋主的所有權節點已失效：無效', status: 'completed', hoursSinceAccepted: 100, contractSent: true, ownerHolds: false, expected: false },
];
