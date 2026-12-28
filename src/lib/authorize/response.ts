import { caseNotFound } from '../case-store/route';
import { contractNotFound } from '../contracts/route';
import { jsonError } from '../http';
import { propertyNotFound } from '../properties/not-found';
import { Unauthenticated } from '../request-context';
import { Forbidden } from './forbidden';

// Forbidden 對外的 response（ADR-0023 決議 6，P0-02 AC1）。
//
// 規則：以 ID 指到的物件，拒絕與「資料不存在」是同一個回應，不論原因。
// 本文與 route 自己的 notFound 逐位元相同（`contractNotFound()`、`propertyNotFound()`）。
// 這包含同組織 viewer 的寫入：他看到「不存在」，不會知道是權限不足。
//
// 例外：物件是組織本身（成員管理、稽核匯出、建立物件或合約）時，沒有資料可以裝成不存在，回 403 通用訊息。
// response body 不含原因碼。

export function forbiddenResponse(forbidden: Forbidden): Response {
  switch (forbidden.object.type) {
    case 'contract':
      return contractNotFound();
    case 'property':
      return propertyNotFound();
    case 'case':
      return caseNotFound();
    case 'org':
      return jsonError(403, forbidden.message);
  }
}

/**
 * 交易丟出的拒絕轉成回應；不是拒絕時回 null，由呼叫端原樣丟出。route 骨架的 catch 都用這個。
 * - Forbidden：見 forbiddenResponse。
 * - Unauthenticated：請求身分查過之後、開交易之前被移出組織（withTx 在動資料的交易裡再確認一次，議題 #1789）。和沒有登入相同，回 401。
 */
export function rejectionResponse(error: unknown): Response | null {
  if (error instanceof Forbidden) return forbiddenResponse(error);
  if (error instanceof Unauthenticated) return jsonError(401, error.message);
  return null;
}

/** 自己處理 Forbidden 的 route 用：只把「查過身分之後被移出組織」轉成 401，其他錯誤原樣丟出。 */
export function membershipLostResponse(error: unknown): Response {
  if (error instanceof Unauthenticated) return jsonError(401, error.message);
  throw error;
}
