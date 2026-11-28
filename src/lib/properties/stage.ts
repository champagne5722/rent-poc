import type { OwnershipStatus } from '../ownership/status';
import type { PropertyStage, RegistrationStep } from '../types';

// 一個組織看一筆登錄的階段（MIL-221，ADR-0031）。純函式，沒有 I/O，前端與伺服器端都能匯入。
// 物件列表、申請列表、詳情與之後的畫面都用這裡的判定，不各自推導。
//
// 輸入只有兩個事實，而且都屬於呼叫者自己：
// - established：物件是否已成立（存續錨點有成立時間）。來源是 registry.get_anchors_for_units，只回呼叫者自己的單位。
// - nodeStatus：呼叫者自己組織在這個錨點的所有權節點。有未失效的節點取它，否則取最近一個已失效的節點，都沒有是 null。
// 別的組織的申請、物件與個案不是輸入，所以結果不可能因為它們而不同。

export interface StageFacts {
  established: boolean;
  nodeStatus: OwnershipStatus | null;
}

/**
 * 階段。
 * - 物件已成立而且節點已核對：property。
 * - 物件已成立但節點已失效：ownership_changed。後來的一方成立之後，先前一方走到這裡。
 * - 其他情況：registration。包含物件已成立、但這個組織的節點還沒核對的情況（例如被個案擋住的後來一方）。
 */
export function propertyStage(facts: StageFacts): PropertyStage {
  if (!facts.established) return 'registration';
  if (facts.nodeStatus === 'verified') return 'property';
  if (facts.nodeStatus === 'lapsed') return 'ownership_changed';
  return 'registration';
}

/**
 * 登錄申請的子狀態。
 * - 沒有節點，或節點已失效：待交謄本。
 * - 節點待驗證：平台核對中。被個案擋住（held）的申請節點也是待驗證，所以與一般的核對中相同。
 * - 節點驗證失敗：未通過。
 * 節點已核對但物件未成立不會發生（核對通過與成立在同一個資料庫交易），這裡歸在平台核對中。
 */
export function registrationStep(nodeStatus: OwnershipStatus | null): RegistrationStep {
  switch (nodeStatus) {
    case 'pending_verification':
    case 'verified':
      return 'under_review';
    case 'failed':
      return 'failed';
    case 'lapsed':
    case null:
      return 'awaiting_transcript';
  }
}

/** 物件列表只列這兩種階段。 */
export function isListedAsProperty(stage: PropertyStage): boolean {
  return stage === 'property' || stage === 'ownership_changed';
}
