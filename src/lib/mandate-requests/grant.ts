// 申請讓業者看得到物件的判定（MIL-210 後半資料段一，MIL-239 接上連結的案件）。純函式，沒有 I/O。
// 資料庫側的對應是 migration 0085_request_grants_and_cases 的 registry.request_valid_for_unit。兩邊跑同一份案例表（grant-cases.ts）。
//
// 規則：
// - 申請是 accepted 而且沒有失效（接受後 30 天內沒送合約會失效）：有效。
// - 申請是 completed：看連結的案件。連結的案件必須涵蓋這個租賃單位，而且是申請的主要案件（委託管理申請看委託管理案件，
//   住宅包租申請看包租案件）。主要案件的狀態是 signing、active、move_out、settling 時有效，
//   draft、closed、aborted、terminated、expired 時無效。多個案件涵蓋同一個單位時，只要有一個有效就有效。
//   找不到連結的案件時無效。其下的租賃案件與轉租案件不影響申請的有效，所以委託終止後，即使還有租賃案件在進行，業者也看不到物件。
// - pending_owner、pending_practice、declined、withdrawn、ended、失效：一律無效。
// - 物件還沒成立，或屋主在這個租賃單位的所有權節點已失效（房子賣掉）：無效。
// 判定用的時間是讀取當下，不依賴計時器。

import type { StatutoryCaseKind } from '../cases/case-kind';
import { isPrimaryCase } from './link';
import { effectiveStatus, type MandateRequestKind, type RequestFacts } from './status';

/** 申請連結的案件，只含判定需要的事實。 */
export interface LinkedCase {
  /** 案件種類（org.cases.case_kind）。 */
  caseKind: StatutoryCaseKind;
  /** 案件狀態（org.cases.state）。 */
  state: string;
  /** 案件涵蓋的租賃單位就是這個租賃單位。 */
  coversUnit: boolean;
}

/** 完成後仍讓業者看得到物件的案件狀態。 */
export const GRANTING_CASE_STATES: readonly string[] = ['signing', 'active', 'move_out', 'settling'];

export interface GrantFacts {
  request: RequestFacts;
  /** 申請的種類，決定哪一種案件是主要案件。 */
  requestKind: MandateRequestKind;
  /** 申請含這個租賃單位。 */
  unitInRequest: boolean;
  /** 物件（存續錨點）已成立。 */
  established: boolean;
  /** 屋主組織在這個租賃單位的所有權節點是活的（已核對，沒有失效）。 */
  ownerHolds: boolean;
  /** 申請連結的全部案件。completed 才看它。 */
  linkedCases: readonly LinkedCase[];
}

/** 申請現在讓業者看得到這個租賃單位的物件嗎。 */
export function requestGrantsProperty(facts: GrantFacts, now: Date): boolean {
  if (!facts.unitInRequest || !facts.established || !facts.ownerHolds) return false;
  const status = effectiveStatus(facts.request, now);
  if (status === 'accepted') return true;
  if (status === 'completed') {
    return facts.linkedCases.some((c) => c.coversUnit && isPrimaryCase(facts.requestKind, c.caseKind) && GRANTING_CASE_STATES.includes(c.state));
  }
  return false;
}
