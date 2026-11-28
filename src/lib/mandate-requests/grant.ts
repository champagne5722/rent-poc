// 申請讓業者看得到物件的判定（MIL-210 後半資料段一，spec「業者看得到的內容」）。純函式，沒有 I/O。
// 資料庫側的對應是 migration 0100 的 registry.request_valid_for_unit。兩邊跑同一份案例表（grant-cases.ts）。
//
// 規則（主控 2026-11-29 的決定 7）：
// - 申請是 accepted 而且沒有失效（接受後 30 天內沒送合約會失效）：有效。
// - 申請是 completed：看連結的案件。委託管理或包租案件在 signing 或 active 時有效，其餘（終止、到期、closed、aborted 等）無效。
//   申請與案件的連結還沒做（org.cases 沒有 request_id），所以資料庫側先把 completed 視為有效。
//   這裡的 linkedCaseState 是 null 時代表「連結還沒有」，與資料庫側一致，視為有效。
// - pending_owner、pending_practice、declined、withdrawn、ended、失效：一律無效。
// - 物件還沒成立，或屋主在這個租賃單位的所有權節點已失效（房子賣掉）：無效。
// 判定用的時間是讀取當下，不依賴計時器。

import { effectiveStatus, type RequestFacts } from './status';

/** 連結的案件狀態。null 是還沒有連結。字串是 CaseState（委託管理案件與租賃類案件的狀態聯集）。 */
export type LinkedCaseState = string | null;

/** 完成後仍讓業者看得到物件的案件狀態。 */
export const GRANTING_CASE_STATES: readonly string[] = ['signing', 'active'];

export interface GrantFacts {
  request: RequestFacts;
  /** 申請含這個租賃單位。 */
  unitInRequest: boolean;
  /** 物件（存續錨點）已成立。 */
  established: boolean;
  /** 屋主組織在這個租賃單位的所有權節點是活的（已核對，沒有失效）。 */
  ownerHolds: boolean;
  /** 申請連結的案件狀態。completed 才看它。 */
  linkedCaseState: LinkedCaseState;
}

/** 申請現在讓業者看得到這個租賃單位的物件嗎。 */
export function requestGrantsProperty(facts: GrantFacts, now: Date): boolean {
  if (!facts.unitInRequest || !facts.established || !facts.ownerHolds) return false;
  const status = effectiveStatus(facts.request, now);
  if (status === 'accepted') return true;
  if (status === 'completed') return facts.linkedCaseState === null || GRANTING_CASE_STATES.includes(facts.linkedCaseState);
  return false;
}
