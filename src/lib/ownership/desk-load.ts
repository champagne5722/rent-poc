import { requestContext } from '../current-request-context';
import { isUlid } from '../pg/ulid';
import type { AnchorRekeyReview, OwnershipConflictView } from '../types';
import { getConflictFlow } from './conflict';
import { getOwnershipReviewDetail, type OwnershipReviewDetail } from './desk';
import { operatorRuns } from './operator';
import { getRekeyReview } from './rekey';

// 審核台出租權源項目詳情的資料載入（MIL-201 畫面段）。詳情頁在 server component 呼叫它，client component 只管畫面與操作。
// 讀的資料與 GET /api/desk/ownership/[id] 相同。

export type OwnershipReviewLoad =
  // conflict：項目的矛盾個案（MIL-225 畫面段二）。沒有個案是 null。個案只給平台營運者，所以只在這裡載入，不放進 detail
  // rekey：修正建號項目的內容（MIL-219 畫面段），與 GET /api/desk/ownership/[id] 的 rekey 相同。其他種類的項目是 null
  | { kind: 'ok'; detail: OwnershipReviewDetail; conflict: OwnershipConflictView | null; rekey: AnchorRekeyReview | null }
  // 格式錯誤的 ID 與不存在的項目，對外同一個畫面
  | { kind: 'not_found' }
  // 不是平台營運者身分
  | { kind: 'forbidden' };

/**
 * 載入一個出租權源審核項目。沒登入時丟 Unauthenticated，由頁面導向登入。
 * 只給 server component 用；route handler 走 requireOwnershipOperator，才能把拒絕轉成 401、403 的回應。
 */
export async function loadOwnershipReview(id: string): Promise<OwnershipReviewLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'operator') return { kind: 'forbidden' };
  if (!isUlid(id)) return { kind: 'not_found' };
  const detail = await getOwnershipReviewDetail(operatorRuns(rc), id, new Date());
  if (!detail) return { kind: 'not_found' };
  if (detail.item.type === 'anchor_rekey') {
    // 修正建號項目沒有節點與送件。新謄本補傳之後才有開啟原檔的路徑，與 route 相同
    const rekey = await getRekeyReview(operatorRuns(rc), id);
    if (!rekey) return { kind: 'not_found' };
    return { kind: 'ok', detail: { ...detail, fileUrl: rekey.has_transcript ? `/api/desk/ownership/${id}/file` : null }, conflict: null, rekey };
  }
  // 個案讀取先前一方的組織（寫一筆營運者存取事件到它的鏈），所以只在項目有個案時才讀
  const conflict = detail.item.conflictId ? await getConflictFlow(operatorRuns(rc), id) : null;
  return { kind: 'ok', detail, conflict: conflict?.status === 'ok' ? conflict.conflict : null, rekey: null };
}
